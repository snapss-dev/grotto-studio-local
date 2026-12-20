import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeTimersPromises from "node:timers/promises";

const { chromium } = NodeModule.createRequire(import.meta.url)(
  process.env.GROTTO_STUDIO_TEST_PLAYWRIGHT || "playwright-core",
);
const executable = NodePath.resolve(process.argv[2]);
const scratch = NodeFS.mkdtempSync(
  NodePath.join(process.env.GROTTO_STUDIO_QA_ROOT || NodeOS.tmpdir(), "worlds-native-"),
);
const profile = NodePath.join(scratch, "client"),
  workspace = NodePath.join(scratch, "projects");
const env = {
  ...process.env,
  APPDATA: NodePath.join(scratch, "roaming"),
  CODEX_HOME: NodePath.join(scratch, "codex"),
  GROTTO_CLIENT_DATA: profile,
  GROTTO_STUDIO_HOME: workspace,
};
for (const key of [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "NODE_OPTIONS",
  "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
])
  delete env[key];
NodeFS.mkdirSync(env.CODEX_HOME, { recursive: true });
const listener = NodeNet.createServer();
listener.listen(0, "127.0.0.1");
await NodeEvents.once(listener, "listening");
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
  "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1";
let child, browser, page;
async function open() {
  child = NodeChildProcess.spawn(executable, [], { env, stdio: "ignore", windowsHide: true });
  for (let i = 0; i < 160; i++) {
    try {
      if (!browser)
        browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 800 });
      page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => /^http:\/\/127\.0\.0\.1:\d+\/studio\//.test(p.url()));
      if (page) break;
    } catch {
      /* wait for WebView2 */
    }
    await NodeTimersPromises.setTimeout(150);
  }
  NodeAssert.ok(
    page,
    "Packaged Rust window did not start. " +
      (NodeFS.existsSync(NodePath.join(profile, "startup.log"))
        ? NodeFS.readFileSync(NodePath.join(profile, "startup.log"), "utf8").slice(-350)
        : ""),
  );
  page.setDefaultTimeout(25000);
  page.on("pageerror", (e) =>
    console.error("Window error:", e.message.replace(/\/studio\/[a-f0-9]+/g, "/studio/[local]")),
  );
  await page.waitForFunction(
    () => !document.querySelector("#create")?.disabled && document.readyState === "complete",
  );
}
async function close() {
  if (!child) return;
  const closed = NodeEvents.once(child, "exit");
  const request = NodeChildProcess.spawn(
    "powershell.exe",
    ["-NoProfile", "-Command", "(Get-Process -Id " + child.pid + ").CloseMainWindow() | Out-Null"],
    { windowsHide: true },
  );
  await NodeEvents.once(request, "exit");
  await Promise.race([
    closed,
    NodeTimersPromises.setTimeout(10000).then(() => {
      if (child?.exitCode === null) child.kill();
    }),
  ]);
  await browser?.close().catch(() => {});
  child = null;
  browser = null;
  page = null;
}
try {
  await open();
  await page.getByRole("textbox", { name: "Project name" }).fill("Pine Valley");
  await page.getByRole("button", { name: "Create world", exact: true }).click();
  await page.getByRole("button", { name: "World tools", exact: true }).waitFor();
  const info = page.locator("#sceneInfo");
  await page
    .waitForFunction(
      () =>
        document.querySelector('[data-world-engine="v2-wgpu"]')?.getAttribute("aria-busy") ===
          "false" && document.querySelector("[data-world-viewport] canvas")?.width > 10,
      {},
      { timeout: 45000 },
    )
    .catch(async () => {
      throw Error(
        "World viewport: " +
          (await info.textContent()) +
          " " +
          (await page.locator("#browserWorld [role=alert]").allTextContents()),
      );
    });
  // Worlds fill the app window without locking the user in borderless fullscreen by default.
  await page.waitForFunction(() => {
    const bounds = document.querySelector("[data-world-viewport] canvas").getBoundingClientRect();
    return (
      bounds.x === 0 &&
      bounds.y === 0 &&
      bounds.width === innerWidth &&
      bounds.height === innerHeight &&
      !document.body.classList.contains("fullscreen")
    );
  });
  NodeAssert.equal(await page.getByRole("region", { name: "Project chat" }).isVisible(), false);
  NodeAssert.equal(
    await page.getByRole("navigation", { name: "Your projects" }).isVisible(),
    false,
  );

  // Fullscreen toggle and explicit Exit fullscreen pill work in both directions.
  await page.locator("#worldFullscreen").click();
  await page.waitForFunction(() => document.body.classList.contains("fullscreen"));
  await page.locator('[data-studio-exit-fullscreen="true"]').first().waitFor({ state: "visible" });
  await page.locator('[data-studio-exit-fullscreen="true"]').first().click();
  await page.waitForFunction(() => !document.body.classList.contains("fullscreen"));

  // General Settings modal opens, switches tabs, and closes cleanly with Escape (single-engine, no renderer dropdown).
  await page.locator("#worldSettings").click();
  await page.getByRole("dialog", { name: "Settings" }).waitFor({ state: "visible" });
  await page.getByRole("tab", { name: "AI Providers" }).click();
  await page.locator("#settingsProviderCards").waitFor({ state: "visible" });
  await page.getByRole("tab", { name: "World & Graphics" }).click();
  await page.locator("#settingsSky").waitFor({ state: "visible" });
  NodeAssert.equal(await page.locator("#settingsWorldRenderer").count(), 0);
  await page.keyboard.press("Escape");
  NodeAssert.equal(await page.getByRole("dialog", { name: "Settings" }).isVisible(), false);

  // World authoring quick edits save to world/engine-v2.json.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Quick actions" }).click();
  await page.getByRole("button", { name: /Place beacon/ }).click();
  await page.getByText("Saved · v1", { exact: true }).waitFor();
  const overlay = NodePath.join(workspace, "Pine Valley", "world", "engine-v2.json");
  NodeAssert.equal(JSON.parse(NodeFS.readFileSync(overlay)).entities[0].name, "Trail beacon");
  await page.getByRole("button", { name: "Quick actions" }).click();
  await page.getByRole("button", { name: /Grade terrain/ }).click();
  await page.getByText("Saved · v2", { exact: true }).waitFor();
  NodeAssert.equal(JSON.parse(NodeFS.readFileSync(overlay)).terrainEdits.length, 1);

  // B.O.B. chat and provider selection persist across relaunch.
  await page.getByRole("button", { name: "Open chat with B.O.B.", exact: true }).click();
  await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("antigravity");
  await page.waitForFunction(() =>
    /Antigravity/.test(document.querySelector("#account").textContent),
  );
  await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("claude-code");
  await page.getByRole("button", { name: "Connect project tools" }).waitFor();
  await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("codex");
  await page
    .getByRole("textbox", { name: "Message B.O.B.", exact: true })
    .fill("Continue shaping this valley");
  await page.waitForTimeout(200);

  // Clean quit via the native Exit button.
  const exited = NodeEvents.once(child, "exit");
  await page.locator("#worldQuit").click();
  await Promise.race([
    exited,
    NodeTimersPromises.setTimeout(10000).then(() => {
      throw Error("Exit button did not close the native window.");
    }),
  ]);
  await browser?.close().catch(() => {});
  child = null;
  browser = null;
  page = null;

  // Relaunch restores the saved world, version, and draft, and runs custom src/ worlds automatically.
  await open();
  await page.getByText("Saved · v2", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Open chat with B.O.B.", exact: true }).click();
  NodeAssert.equal(
    await page.getByRole("textbox", { name: "Message B.O.B.", exact: true }).inputValue(),
    "Continue shaping this valley",
  );
  await page.keyboard.press("Escape");
  NodeAssert.equal(await page.getByRole("dialog", { name: "Chat with B.O.B." }).isVisible(), false);

  // Adding custom procedural src/ code executes natively inside Engine v2 (single WebGPU viewport, no #game iframe).
  const customDir = NodePath.join(workspace, "Pine Valley", "src", "city");
  NodeFS.mkdirSync(customDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(customDir, "marker.ts"),
    [
      "export function installMarker(app: GrottoThreeApp): void {",
      "  const THREE = app.THREE as {",
      "    Mesh: new (g: unknown, m: unknown) => GrottoMesh;",
      "    BoxGeometry: new (w: number, h: number, d: number) => unknown;",
      "    MeshStandardMaterial: new (o: { color: number }) => unknown;",
      "  };",
      "  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 6, 2), new THREE.MeshStandardMaterial({ color: 0xff8833 }));",
      "  box.position.set(0, 3, -6);",
      "  app.scene.add(box);",
      "}",
    ].join("\n") + "\n",
  );
  const gameEntryPath = NodePath.join(workspace, "Pine Valley", "src", "game.ts");
  NodeFS.writeFileSync(
    gameEntryPath,
    [
      'import { installMarker } from "./city/marker";',
      "void window.Grotto3D.boot(({ THREE, kit }) => {",
      "  const app = kit.createApp(THREE, { mode: '3d' });",
      "  installMarker(app);",
      "  return app;",
      "});",
    ].join("\n") + "\n",
  );
  const scriptResponsePromise = page.waitForResponse(
    (res) => res.url().includes("/world-script/"),
    { timeout: 25000 },
  );
  await page.reload();
  const scriptRes = await scriptResponsePromise;
  NodeAssert.equal(
    scriptRes.status(),
    200,
    "world-script failed: " + scriptRes.status() + " " + (await scriptRes.text()),
  );
  await page.waitForFunction(
    () =>
      document.querySelector('[data-world-engine="v2-wgpu"]')?.getAttribute("aria-busy") === "false" &&
      document.querySelector("[data-world-viewport] canvas")?.width > 10 &&
      document.querySelector("#game")?.hidden === true,
    {},
    { timeout: 45000 },
  );

  // Creating a 2D Studio project still works from the World tools menu.
  const toolsBtn = page.getByRole("button", { name: "World tools", exact: true });
  if ((await toolsBtn.getAttribute("aria-expanded")) !== "true") await toolsBtn.click();
  await page.getByRole("button", { name: "New world", exact: true }).click();
  await page.getByRole("radio", { name: /Studio/ }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Orbit");
  await page.getByRole("combobox", { name: "Game format" }).selectOption("html5");
  await page.getByRole("button", { name: "Create game", exact: true }).click();
  await page.getByText("Studio · 2D", { exact: true }).waitFor();
  console.log(
    "Rust WebView2: windowed default, fullscreen enter/exit, General Settings, Exit button, native Engine v2 world-script execution, beacon/terrain edits, draft restore, and 2D Studio all verified.",
  );
} finally {
  await close();
}
