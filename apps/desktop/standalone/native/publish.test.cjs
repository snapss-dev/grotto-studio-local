"use strict";
// Publishing without the window: node --test apps/desktop/standalone/native/publish.test.cjs
// The real host program runs on a stand-in for Grotto's runtime, so no account, browser or website is needed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { test } = require("node:test");
const { start } = require("./host.cjs");

const PROJECT = "lp" + "a".repeat(32);
const LISTING = { title: "Harbor Town", description: "A quiet harbor you can walk around.", genre: "adventure" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const COVER = "data:image/png;base64," + PNG.toString("base64");
const SECRET = "gsla_secret";
const GAME = "https://www.enterthegrotto.xyz/games/edit/local-1";

/** The runtime's modules the host asks for. `publishing` is what a test wants to happen; it is reached through global. */
const RUNTIME = {
  "gateway/index.js": `exports.startGateway = async () => ({ origin: "http://127.0.0.1:1", token: "t", root: "", playPort: 1, warm() {}, async close() {},
    manager: { activeForProject: (id) => global.publishing.building === id },
    store: { getProject: (id) => ({ id, name: "Harbor", directory: "" }), listProjects: () => [] } })`,
  "gateway/world-editor.js": "exports.hasCustomWorldCode = () => false",
  "agents/index.js": "",
  "workspace/tree.js": "",
  "mcp/server.js": "exports.createMcpServer = () => ({ async listen() {}, async close() {} })",
  "tools/player-export.js": `const fs = require("node:fs"), path = require("node:path");
    exports.exportForWeb = async ({ project, directory }) => fs.writeFileSync(path.join(directory, "index.html"), project.name);
    exports.zipFolder = async (directory, file) => fs.writeFileSync(file, fs.readFileSync(path.join(directory, "index.html")))`,
  "publish/index.js": "exports.publishProject = (options) => global.publishing.publish(options)",
};

async function studio(t, publish) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "studio-publish-"));
  const resources = path.join(folder, "resources");
  for (const [name, source] of Object.entries(RUNTIME)) {
    const file = path.join(resources, "runtime/services/studio-local/src", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  fs.writeFileSync(path.join(resources, "version.json"), '{"version":"0.0.0"}');
  process.env.APPDATA = process.env.XDG_CONFIG_HOME = folder;
  const data = path.join(folder, "data");
  global.publishing = { publish, building: null };
  const opened = [];
  const open = () => start({ resources, data, drivers: {}, openPage: async (url) => opened.push(url) > 0 });
  let running = await open();
  t.after(async () => {
    await running.close();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  });
  const headers = () => ({ "X-Studio-Client": "1", "Content-Type": "application/json", Origin: new URL(running.url).origin });
  const post = (name, body, more = {}) =>
    fetch(running.url + name, { method: "POST", headers: headers(), body: JSON.stringify(body), ...more });
  return {
    opened,
    post,
    packed: () => fs.existsSync(path.join(data, "publishing")),
    async lines(body) {
      const text = await (await post("publish", { project: PROJECT, ...LISTING, cover: COVER, ...body })).text();
      assert.equal(text.includes(SECRET), false);
      return text.trim().split("\n").map((line) => JSON.parse(line));
    },
    async restart() {
      await running.close();
      running = await open();
    },
  };
}

test("the page hears how far an upload is and how it ended, and the draft's page opens once", async (t) => {
  const seen = [];
  const app = await studio(t, async ({ project, zipPath, listing, onProgress }) => {
    seen.push({ project, listing, packed: fs.readFileSync(zipPath, "utf8") });
    onProgress({ phase: "approval", again: false });
    for (let sent = 0; sent <= 1000; sent += 1) onProgress({ phase: "uploading", file: "game", sent, total: 1000 });
    onProgress({ phase: "saving" });
    return { id: "local-1", url: GAME, created: seen.length === 1, title: "Harbor Town", draft: true, accessToken: SECRET };
  });
  assert.deepEqual(await (await app.post("listing", { project: PROJECT })).json(), { listing: null });
  assert.equal((await app.post("open-listing", { project: PROJECT })).status, 400);

  const lines = await app.lines();
  assert.deepEqual(lines.at(-1), { result: { created: true, draft: true, title: "Harbor Town" } });
  assert.deepEqual([...new Set(lines.slice(0, -1).map(({ progress }) => progress.phase))], ["preparing", "approval", "uploading", "saving"]);
  assert.ok(lines.length < 100, "a thousand pieces are not a thousand lines");
  assert.ok(lines.some(({ progress }) => progress?.sent === 1000), "the last piece is always told");
  assert.deepEqual(seen, [{ project: { id: PROJECT }, listing: { ...LISTING, cover: PNG }, packed: "Harbor Town" }]);
  assert.deepEqual(app.opened, [GAME]);
  assert.equal(app.packed(), false);

  await app.restart();
  assert.deepEqual(await (await app.post("listing", { project: PROJECT })).json(), { listing: LISTING });
  await app.lines({ cover: null });
  assert.equal(seen[1].listing.cover, null);
  assert.equal(app.opened.length, 1, "a new version opens nothing by itself");
  assert.equal((await app.post("open-listing", { project: PROJECT, url: "https://example.com" })).status, 200);
  assert.deepEqual(app.opened, [GAME, GAME]);
});

test("a refusal says what the account misses, and other trouble says nothing about this computer", async (t) => {
  let trouble;
  const app = await studio(t, async () => { throw trouble; });
  const stopped = async (body) => (await app.lines(body)).at(-1).error;
  const refusal = (more) => Object.assign(new Error("In words."), { name: "PublishError", ...more });

  trouble = refusal({ code: "NOT_ELIGIBLE", missing: ["Pick a username"] });
  assert.deepEqual(await stopped(), { code: "NOT_ELIGIBLE", message: "In words.", missing: ["Pick a username"], hasListing: false });
  trouble = new Error("EPERM: C:\\Users\\someone\\secret");
  assert.deepEqual(await stopped(), { code: "FAILED", message: "Studio could not upload this project. Try again.", missing: [], hasListing: false });
  trouble = Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  assert.match((await stopped()).message, /disk is full/);
  assert.match((await stopped({ cover: "data:image/svg+xml;base64,AAAA" })).message, /PNG, JPG or WebP/);
  assert.match((await stopped({ project: "../x" })).message, /does not know that project/);
  global.publishing.building = PROJECT;
  assert.match((await stopped()).message, /build is finished/);
  global.publishing.building = null;
  assert.deepEqual(await (await app.post("listing", { project: PROJECT })).json(), { listing: null });

  // The listing was made, and its page says what is wrong with the game.
  trouble = refusal({ code: "BUILD_FAILED", url: GAME });
  assert.equal((await stopped()).hasListing, true);
  assert.equal((await app.post("open-listing", { project: PROJECT })).status, 200);
  assert.deepEqual(app.opened, [GAME]);
  assert.equal(app.packed(), false);
});

test("a page that stops listening cancels its upload, and a second one waits its turn", async (t) => {
  const uploads = [];
  const app = await studio(t, ({ signal, onProgress }) => new Promise((resolve, reject) => {
    uploads.push({ signal, finish: () => resolve({ url: GAME, created: false, title: "Harbor Town", draft: true }) });
    signal.addEventListener("abort", () => reject(signal.reason));
    onProgress({ phase: "approval" });
  }));
  const page = new AbortController();
  const first = await app.post("publish", { project: PROJECT, ...LISTING, cover: null }, { signal: page.signal });
  const reader = first.body.getReader();
  while (!uploads.length) await reader.read();
  assert.equal((await app.lines()).at(-1).error.code, "BUSY");
  assert.equal(app.packed(), true);

  const canceled = once(uploads[0].signal, "abort");
  page.abort();
  await canceled;
  const second = app.lines();
  while (uploads.length < 2) await new Promise((done) => setTimeout(done, 5));
  uploads[1].finish();
  assert.ok((await second).at(-1).result);

  // Closing Studio cancels as well, and leaves nothing behind.
  const third = app.lines().catch((error) => error);
  while (uploads.length < 3) await new Promise((done) => setTimeout(done, 5));
  await app.restart();
  assert.ok((await third) instanceof Error);
  assert.equal(uploads[2].signal.aborted, true);
  assert.equal(app.packed(), false);
});

test("only Studio's own page can publish", async (t) => {
  const app = await studio(t, async () => assert.fail("nothing may be uploaded"));
  const body = { project: PROJECT, ...LISTING, cover: null };
  for (const headers of [
    { "X-Studio-Client": "1" },
    { "X-Studio-Client": "1", Origin: "http://127.0.0.1:9" },
    { "Content-Type": "text/plain" },
  ]) assert.equal((await app.post("publish", body, { headers })).status, 403);
  assert.equal((await app.post("publish", { ...body, cover: "x".repeat(15_000_000) })).status, 400);
});
