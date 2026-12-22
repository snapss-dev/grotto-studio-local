"use strict";
// What Studio remembers on this computer: the page's preferences, chats carried
// over from the earlier app, and the projects that share tools with Claude Code.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");

/** The only things the page can have remembered. */
const PREFERENCES = new Set([
  "active", // the open project
  "kind", // World or game, on the start page
  "provider",
  "model",
  "effort",
  "accounts", // accounts that were connected last time
  "greeted",
  "sky",
  "audioVolume",
  "footsteps",
  "appearance",
  "worldFullscreen",
  "updates",
]);
const PER_PROJECT = /^(?:draft:(?:new|l[pt][a-z0-9]{32})|thread:lp[a-z0-9]{32})$/;

/** Where the earlier Electron app kept its chats. */
function earlierChats() {
  const base =
    os.platform() === "win32"
      ? process.env.APPDATA
      : os.platform() === "darwin"
        ? path.join(os.homedir(), "Library/Application Support")
        : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "Grotto Studio Local", "chats.sqlite");
}

function openLibrary(data, store) {
  const db = new DatabaseSync(path.join(data, "library.sqlite"));
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, project TEXT NOT NULL, thread TEXT NOT NULL); CREATE TABLE IF NOT EXISTS connections (project TEXT PRIMARY KEY)",
  );
  const put = (key, value) =>
    db.prepare("INSERT OR REPLACE INTO prefs VALUES(?,?)").run(key, value);
  const get = (key) => db.prepare("SELECT value FROM prefs WHERE key=?").get(key)?.value;
  const file = earlierChats();
  let old;
  function legacy() {
    if (!old && fs.existsSync(file)) old = new DatabaseSync(file, { readOnly: true });
    return old;
  }
  return {
    get,
    put,
    preferences() {
      return Object.fromEntries(
        db
          .prepare("SELECT key,value FROM prefs")
          .all()
          .map((row) => [row.key, row.value]),
      );
    },
    save(input) {
      for (const [key, value] of Object.entries(input))
        if (typeof value === "string" && (PREFERENCES.has(key) || PER_PROJECT.test(key)))
          put(key, value.slice(0, key.startsWith("draft:") ? 40000 : 2000));
      return { saved: true };
    },
    history() {
      const seen = new Set(
        db
          .prepare("SELECT id FROM history")
          .all()
          .map((row) => row.id),
      );
      return (
        legacy()
          ?.prepare(
            "SELECT id,title,running FROM chats WHERE folder IS NOT NULL OR length(draft)>0 OR EXISTS (SELECT 1 FROM messages WHERE chat=chats.id) ORDER BY updated DESC",
          )
          .all() || []
      ).filter((row) => !seen.has(row.id));
    },
    resume(id) {
      const mapped = db.prepare("SELECT project,thread FROM history WHERE id=?").get(id);
      if (mapped) return mapped;
      const chat = legacy()?.prepare("SELECT * FROM chats WHERE id=?").get(id);
      if (!chat || chat.running)
        throw Error("Finish the turn in the previous Studio window before continuing this chat.");
      if (chat.folder && !fs.existsSync(chat.folder))
        throw Error("This game's original folder is missing. Restore it to continue this chat.");
      // Only a folder already chosen by the person in the previous client can be adopted.
      let project = store
        .listProjects()
        .find((item) => chat.folder && item.directory === chat.folder);
      if (!project) {
        project = store.createProject({
          name: chat.title || "Previous game",
          creationKind: "studio",
          existingDirectory: chat.folder,
        });
      }
      const thread = store.createThread(project.id, { title: chat.title });
      const turns = old
        .prepare("SELECT id,role,body FROM messages WHERE chat=? ORDER BY id")
        .all(id)
        .map((row) => ({ id: "previous-" + row.id, role: row.role, content: row.body }));
      store.updateThread(thread.id, {
        turns,
        agent: chat.thread ? { provider: "codex", sessionId: chat.thread } : null,
      });
      put("draft:" + thread.id, chat.draft || "");
      put("thread:" + project.id, thread.id);
      db.prepare("INSERT INTO history VALUES(?,?,?)").run(id, project.id, thread.id);
      return { project: project.id, thread: thread.id, draft: chat.draft || "" };
    },
    connected() {
      return db
        .prepare("SELECT project FROM connections")
        .all()
        .map((row) => row.project);
    },
    connect(project) {
      db.prepare("INSERT OR IGNORE INTO connections VALUES(?)").run(project);
    },
    close() {
      old?.close();
      db.close();
    },
  };
}
module.exports = { openLibrary };
