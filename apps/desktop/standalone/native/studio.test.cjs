"use strict";
// The parts of Studio that work without its window: node --test apps/desktop/standalone/native/studio.test.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { test } = require("node:test");
const { newer, releaseCheck } = require("./release.cjs");
const { openLibrary } = require("./library.cjs");

function folder(t) {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
  t.after(() => fs.rmSync(made, { recursive: true, force: true }));
  return made;
}

test("a finished version follows its previews, and numbers are compared as numbers", () => {
  const order = ["0.3.1-preview.1", "0.4.0-preview.2", "0.4.0-preview.10", "0.4.0", "0.4.1", "0.10.0", "1.0.0"];
  for (const [at, version] of order.entries()) {
    assert.equal(newer(version, version), false);
    for (const later of order.slice(at + 1)) {
      assert.equal(newer(later, version), true, `${later} after ${version}`);
      assert.equal(newer(version, later), false);
    }
  }
});

test("the newest version is asked for once a day, or when someone wants to know", async (t) => {
  let answer = { version: "0.4.1" };
  let asked = 0;
  const site = http.createServer((req, res) => {
    asked += 1;
    assert.equal(req.headers.cookie, undefined);
    res.writeHead(answer ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify(answer));
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => site.close());
  const kept = new Map();
  let time = 1_000_000_000_000;
  const check = releaseCheck({
    version: "0.4.0",
    memory: { get: (key) => kept.get(key), put: (key, value) => kept.set(key, value) },
    url: "http://127.0.0.1:" + site.address().port,
    clock: () => time,
  });
  assert.deepEqual(await check(), { latest: "0.4.1", available: true });
  answer = { version: "0.4.0" };
  time += 60 * 60 * 1000;
  assert.deepEqual(await check(), { latest: "0.4.1", available: true });
  assert.equal(asked, 1);
  assert.deepEqual(await check(true), { latest: "0.4.0", available: false });
  time += 25 * 60 * 60 * 1000;
  answer = { version: "<script>" };
  await assert.rejects(check(), /could not be reached/);
  answer = null;
  await assert.rejects(check(true), /could not be reached/);
  assert.equal(JSON.parse(kept.get("release")).latest, "0.4.0", "a bad answer changes nothing");
});

test("the page can have only its own settings remembered", (t) => {
  const data = folder(t);
  process.env.APPDATA = process.env.XDG_CONFIG_HOME = data;
  const project = "lp" + "a".repeat(32);
  const library = openLibrary(data, {});
  library.save({ kind: "worlds", token: "secret", updates: 5, ["thread:" + project]: "lt1", "thread:../x": "no" });
  library.save({ ["draft:" + project]: "x".repeat(50_000) });
  library.close();
  const again = openLibrary(data, {});
  const { ["draft:" + project]: draft, ...rest } = again.preferences();
  assert.deepEqual(rest, { kind: "worlds", ["thread:" + project]: "lt1" });
  assert.equal(draft.length, 40_000);
  assert.deepEqual(again.history(), []);
  again.connect(project);
  again.connect(project);
  assert.deepEqual(again.connected(), [project]);
  again.close();
});

test("the installer notices a file that is missing or cut short", (t) => {
  const app = folder(t);
  const resources = path.join(app, "resources");
  fs.mkdirSync(resources);
  fs.copyFileSync(path.join(__dirname, "check.cjs"), path.join(resources, "check.cjs"));
  fs.writeFileSync(path.join(resources, "files.json"), JSON.stringify({ "studio.exe": 5, "resources/a.txt": 3 }));
  const run = () => spawnSync(process.execPath, [path.join(resources, "check.cjs")], { encoding: "utf8" });
  fs.writeFileSync(path.join(resources, "a.txt"), "abc");
  assert.notEqual(run().status, 0, "a file is missing");
  fs.writeFileSync(path.join(app, "studio.exe"), "1234");
  assert.match(run().stderr, /studio\.exe is not complete/);
  fs.writeFileSync(path.join(app, "studio.exe"), "12345");
  assert.equal(run().status, 0);
});
