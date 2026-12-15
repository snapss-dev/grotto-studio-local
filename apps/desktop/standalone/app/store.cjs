const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function newGameFolder(root, prompt) {
  fs.mkdirSync(root, { recursive: true });
  const words = prompt
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 7);
  let name =
    words
      .join(" ")
      .slice(0, 62)
      .replace(/[ .]+$/, "") || "New game";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = "Game " + name;
  for (let i = 1; ; i++) {
    const folder = path.join(root, i === 1 ? name : name + " " + i);
    try {
      fs.mkdirSync(folder);
      return folder;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

class StudioStore {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    this.db.exec(
      [
        "CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'New chat', folder TEXT, thread TEXT, draft TEXT NOT NULL DEFAULT '', running INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), role TEXT NOT NULL, body TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat,id)",
        "CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
      ].join(";"),
    );
    this.atomic(() => {
      this.db.exec(
        "INSERT INTO messages(chat,role,body) SELECT id,'notice','The app closed during the last response. You can continue this chat.' FROM chats WHERE running=1; UPDATE chats SET running=0 WHERE running=1;",
      );
      if (!this.get(this.pref("active"))) this.create();
    });
  }
  atomic(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  pref(name) {
    return this.db.prepare("SELECT value FROM preferences WHERE name=?").get(name)?.value || "";
  }
  setPref(name, value) {
    this.db
      .prepare(
        "INSERT INTO preferences VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
      )
      .run(name, value);
  }
  get(id) {
    return typeof id === "string"
      ? this.db.prepare("SELECT * FROM chats WHERE id=?").get(id)
      : undefined;
  }
  current() {
    return this.get(this.pref("active"));
  }
  create(folder = null) {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO chats(id,folder,updated) VALUES(?,?,?)")
      .run(id, folder, Date.now());
    this.setPref("active", id);
    return id;
  }
  fresh(folder = null) {
    const cur = this.current();
    if (
      cur &&
      !cur.running &&
      !cur.thread &&
      !cur.draft &&
      !this.db.prepare("SELECT 1 FROM messages WHERE chat=? LIMIT 1").get(cur.id)
    ) {
      this.db.prepare("UPDATE chats SET folder=? WHERE id=?").run(folder, cur.id);
      return cur.id;
    }
    return this.create(folder);
  }
  select(id) {
    if (!this.get(id)) throw new Error("That chat is unavailable.");
    this.setPref("active", id);
  }
  chooseFolder(folder) {
    const current = this.current();
    if (
      !current.thread &&
      !current.running &&
      !this.db.prepare("SELECT 1 FROM messages WHERE chat=? LIMIT 1").get(current.id)
    ) {
      this.db.prepare("UPDATE chats SET folder=? WHERE id=?").run(folder, current.id);
    } else this.fresh(folder);
  }
  setDraft(id, draft) {
    if (typeof draft !== "string" || draft.length > 64000 || !this.get(id))
      throw new Error("This draft could not be saved.");
    this.db.prepare("UPDATE chats SET draft=? WHERE id=?").run(draft, id);
  }
  view() {
    const cur = this.current();
    const chats = this.db
      .prepare(
        "SELECT id,title,folder FROM chats WHERE id=? OR EXISTS (SELECT 1 FROM messages WHERE chat=chats.id) OR length(draft)>0 ORDER BY updated DESC, rowid DESC",
      )
      .all(cur.id);
    const messages = this.db
      .prepare("SELECT id,role,body FROM messages WHERE chat=? ORDER BY id")
      .all(cur.id);
    return {
      chats,
      current: { id: cur.id, folder: cur.folder, title: cur.title, draft: cur.draft, messages },
      model: this.pref("model"),
      effort: this.pref("effort"),
    };
  }
  message(id, role, body) {
    this.db.prepare("INSERT INTO messages(chat,role,body) VALUES(?,?,?)").run(id, role, body);
  }
  begin(id, folder, text, model, effort) {
    this.atomic(() => {
      const row = this.db
        .prepare(
          "UPDATE chats SET title=CASE WHEN NOT EXISTS(SELECT 1 FROM messages WHERE chat=?) THEN ? ELSE title END, folder=?,draft='',running=1,updated=? WHERE id=? AND running=0",
        )
        .run(id, text.replace(/\s+/g, " ").slice(0, 72), folder, Date.now(), id);
      if (!row.changes) throw new Error("A response is already in progress.");
      this.message(id, "user", text);
      this.setPref("model", model);
      this.setPref("effort", effort);
    });
  }
  setThread(id, thread) {
    this.db.prepare("UPDATE chats SET thread=? WHERE id=?").run(thread, id);
  }
  finish(id, notice) {
    this.atomic(() => {
      if (notice) this.message(id, "notice", notice);
      this.db.prepare("UPDATE chats SET running=0,updated=? WHERE id=?").run(Date.now(), id);
    });
  }
  close() {
    this.db.close();
  }
}
module.exports = { StudioStore, newGameFolder };
