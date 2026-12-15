const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { newGameFolder, StudioStore } = require("./app/store.cjs");
const { modelOptions, runArgs, friendlyError } = require("./app/codex.cjs");

test("a new game gets its own folder and never overwrites an existing one", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "grotto-game-"));
  t.after(() => {
    if (path.dirname(base) === os.tmpdir() && path.basename(base).startsWith("grotto-game-"))
      fs.rmSync(base, { recursive: true });
  });
  const folder = newGameFolder(base, "A game / with | lanterns");
  assert.equal(path.dirname(folder), base);
  assert.notEqual(newGameFolder(base, "A game / with | lanterns"), folder);
  assert.equal(path.basename(newGameFolder(base, "CON")), "Game CON");
});
test("changing projects preserves a draft before sending and starts a distinct chat after sending", () => {
  const store = new StudioStore(":memory:");
  try {
    const id = store.current().id;
    store.setDraft(id, "Make a lantern");
    store.chooseFolder("/my/game");
    assert.equal(store.current().id, id);
    assert.equal(store.current().draft, "Make a lantern");
    store.begin(id, "/my/game", "Make a lantern", "local-model", "low");
    store.setThread(id, "native-id");
    store.finish(id, "");
    store.chooseFolder("/other/game");
    assert.notEqual(store.current().id, id);
    assert.equal(store.current().folder, "/other/game");
    store.select(id);
    assert.equal(store.current().thread, "native-id");
    assert.equal(store.view().current.messages[0].body, "Make a lantern");
  } finally {
    store.close();
  }
});
test("models and reasoning come from the vendor catalog and prompts use stdin on both kinds of turn", () => {
  const models = modelOptions({
    models: [
      {
        slug: "model-1",
        display_name: "Model One",
        visibility: "list",
        supported_reasoning_levels: [{ effort: "low" }],
      },
      { slug: "off", visibility: "hidden" },
    ],
  });
  assert.deepEqual(
    models.map((x) => [x.id, x.efforts]),
    [["model-1", ["low"]]],
  );
  const args = runArgs({ thread: "session-1", model: "model-1", effort: "low" });
  assert.deepEqual(args.slice(-3), ["resume", "session-1", "-"]);
  assert.ok(args.includes("workspace-write"));
  assert.ok(args.includes('model_reasoning_effort="low"'));
  assert.equal(runArgs({ thread: null, model: "", effort: "" }).at(-1), "-");
  assert.equal(friendlyError("bad sk-exampleonly12345"), "bad [redacted]");
});
