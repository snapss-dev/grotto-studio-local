// Opens the real Studio window in a throwaway profile and uses it the way a person would.
// It never starts a build: Antigravity keeps its sign-in outside of the profile, so on a computer where someone is
// signed in a build would use their account.
//   node windows-smoke.mjs <path to grotto-studio-local.exe>
// GROTTO_STUDIO_TEST_PLAYWRIGHT names a playwright-core to use, GROTTO_STUDIO_QA_ROOT a folder for the profile.
import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";

const { chromium } = createRequire(import.meta.url)(process.env.GROTTO_STUDIO_TEST_PLAYWRIGHT || "playwright-core");
const executable = path.resolve(process.argv[2]);
const scratch = fs.mkdtempSync(path.join(process.env.GROTTO_STUDIO_QA_ROOT || os.tmpdir(), "studio-smoke-"));
const projects = path.join(scratch, "projects");
const env = {
  ...process.env,
  APPDATA: path.join(scratch, "roaming"),
  CODEX_HOME: path.join(scratch, "codex"),
  GROTTO_CLIENT_DATA: path.join(scratch, "client"),
  GROTTO_STUDIO_HOME: projects,
};
for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "NODE_OPTIONS", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE"])
  delete env[key];
fs.mkdirSync(env.CODEX_HOME, { recursive: true });

const listener = net.createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
listener.close();
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`;

const problems = [];
let child, browser, page;

async function open() {
  child = spawn(executable, [], { env, stdio: "ignore" });
  for (const until = Date.now() + 60_000; !page && Date.now() < until; await sleep(150)) {
    browser ||= await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 1500 }).catch(() => null);
    page = browser
      ?.contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => /^http:\/\/127\.0\.0\.1:\d+\/studio\//.test(candidate.url()));
  }
  assert.ok(page, "The Studio window did not open.");
  page.setDefaultTimeout(25_000);
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Closes the window by its own button and waits until Studio has quit. */
async function quit() {
  const gone = once(child, "exit").then(() => true);
  spawn("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${child.pid}).CloseMainWindow()`], { stdio: "ignore" });
  assert.ok(await Promise.race([gone, sleep(12_000)]), "Studio did not close.");
  await browser.close().catch(() => {});
  child = browser = page = null;
}

const worldReady = () =>
  page.waitForFunction(
    () =>
      document.querySelector('[data-world-engine="v2-wgpu"]')?.getAttribute("aria-busy") === "false" &&
      document.querySelector("[data-world-viewport] canvas")?.width > 10,
    {},
    { timeout: 60_000 },
  );
const saved = (count) => page.waitForFunction((wanted) => window.saves >= wanted, count);
/** Whether ground shaped by hand is in the saved World. */
const shaped = () =>
  page.evaluate(async () => {
    const read = async (url, headers) => (await fetch(url, { headers })).json();
    const { origin, token, preferences } = await read("session", { "X-Studio-Client": "1" });
    const world = origin + "/local/v1/projects/" + preferences.active + "/world-editor";
    return JSON.stringify(await read(world, { Authorization: "Bearer " + token })).includes('"brush-');
  });

try {
  // The first start: something to type an idea into, and both kinds of project.
  await open();
  await page.locator("#welcome").waitFor();
  await page.getByRole("radio", { name: /Studio/ }).first().waitFor();

  // A World needs no account. It fills the window, which stays a window.
  await page.locator("#startEmpty").click();
  await worldReady();
  const world = path.join(projects, fs.readdirSync(projects).find((name) => !name.startsWith(".")));
  const [canvas, size] = [
    await page.locator("[data-world-viewport] canvas").boundingBox(),
    await page.evaluate(() => [innerWidth, innerHeight]),
  ];
  assert.deepEqual([canvas.x, canvas.y, canvas.width, canvas.height], [0, 0, ...size]);
  for (const next of ["Exit fullscreen", "Fullscreen"]) {
    await page.keyboard.press("F11");
    await page.waitForFunction((label) => document.querySelector("#headerFullscreen").ariaLabel === label, next);
  }

  // Settings open with the keyboard, show every page, and close with Escape.
  await page.keyboard.press("Control+,");
  for (const tab of ["ai", "world", "shortcuts", "general"]) {
    await page.locator("#tab-" + tab).click();
    await page.locator("#pane-" + tab).waitFor();
  }
  await page.keyboard.press("Escape");
  await page.locator("#settingsModal").waitFor({ state: "hidden" });

  // What is changed by hand is saved, and so is taking it back.
  await page.evaluate(() => {
    window.saves = 0;
    const fetching = window.fetch;
    window.fetch = async (...words) => {
      const answer = await fetching(...words);
      if (/\/world-editor$/.test(String(words[0]?.url || words[0])) && words[1]?.method === "POST" && answer.ok)
        window.saves += 1;
      return answer;
    };
  });
  await page.getByRole("button", { name: "Edit world" }).first().click();
  await page.getByRole("button", { name: "Terrain brush tool" }).click();
  const shape = async () => {
    await page.mouse.move(size[0] / 2, size[1] / 2);
    await page.mouse.down();
    await sleep(500);
    await page.mouse.up();
  };
  await shape();
  await saved(1);
  assert.equal(await shaped(), true);
  await page.getByRole("button", { name: "Undo edit" }).click();
  await saved(2);
  assert.equal(await shaped(), false);
  await page.getByRole("button", { name: "Return to walk mode" }).click();

  // Half a message is still there after Studio was closed, in the same World.
  await page.locator("[data-world-viewport] canvas").focus();
  await page.keyboard.press("Tab");
  await page.locator("#prompt").fill("Continue shaping this valley");
  await sleep(700);
  await page.keyboard.press("Escape");
  // So is what was shaped in the very last moment.
  await page.getByRole("button", { name: "Edit world" }).first().click();
  await page.getByRole("button", { name: "Terrain brush tool" }).click();
  await shape();
  await quit();
  await open();
  await worldReady();
  assert.equal(await page.locator("#prompt").inputValue(), "Continue shaping this valley");
  assert.equal(await shaped(), true);

  // A World's own script runs in the same engine.
  fs.mkdirSync(path.join(world, "src", "city"), { recursive: true });
  fs.writeFileSync(
    path.join(world, "src", "city", "marker.ts"),
    `export function installMarker(app: GrottoThreeApp): void {
  const THREE = app.THREE as {
    Mesh: new (g: unknown, m: unknown) => GrottoMesh;
    BoxGeometry: new (w: number, h: number, d: number) => unknown;
    MeshStandardMaterial: new (o: { color: number }) => unknown;
  };
  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 6, 2), new THREE.MeshStandardMaterial({ color: 0xff8833 }));
  box.position.set(0, 3, -6);
  app.scene.add(box);
}
`,
  );
  fs.writeFileSync(
    path.join(world, "src", "game.ts"),
    `import { installMarker } from "./city/marker";
void window.Grotto3D.boot(({ THREE, kit }) => {
  const app = kit.createApp(THREE, { mode: '3d' });
  installMarker(app);
  return app;
});
`,
  );
  const answer = page.waitForResponse((response) => response.url().includes("/world-script/"));
  await page.reload();
  const script = await answer;
  assert.equal(script.status(), 200, await script.text());
  await worldReady();

  // The start page is a key away, and an idea typed there stays while someone looks around.
  await page.keyboard.press("Control+n");
  await page.locator("#welcome").waitFor();
  await page.getByRole("radio", { name: /Studio/ }).first().click();
  await page.locator("#idea").fill("A calm garden of comets");
  await page.waitForFunction(() => !document.querySelector("#start").disabled);
  await page.locator("#libraryToggle").click();
  await page.locator("#library").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#library").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#idea").inputValue(), "A calm garden of comets");

  // A World from someone else is opened only by someone who trusts its code.
  const theirs = path.join(scratch, "From a friend");
  fs.cpSync(world, theirs, { recursive: true });
  const choose = () =>
    page.evaluate((folder) => dispatchEvent(new CustomEvent("studio-folder", { detail: folder })), theirs);
  await choose();
  await page.locator("#trust").getByText("“From a friend” has code of its own.").waitFor();
  await page.locator("#trustCancel").click();
  await page.locator("#trust").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#welcome").isVisible(), true);
  await choose();
  await page.locator("#trustOpen").click();
  await worldReady();

  // One that does not read any more leads back to the start page, with a word about why.
  fs.writeFileSync(path.join(theirs, "world", "world.json"), "{");
  await page.reload();
  await page.locator("#notice").getByText("“From a friend” could not be opened.").waitFor();
  assert.equal(await page.locator("#welcome").isVisible(), true);

  // An address that is none does not end Studio.
  const { hostname, port: own } = new URL(page.url());
  const [refused] = await once(http.get({ hostname, port: own, path: "//" }), "response");
  refused.resume();
  assert.equal(refused.statusCode, 400);
  await page.locator("#libraryToggle").click();
  await page.locator("#library").getByText("From a friend").waitFor();
  await quit();
  assert.deepEqual(problems, []);
  console.log("The Studio window works: first start, Worlds, saving by hand, settings, reopening, scripts, trust and quitting.");
} finally {
  if (child?.exitCode === null) child.kill();
  await browser?.close().catch(() => {});
}
