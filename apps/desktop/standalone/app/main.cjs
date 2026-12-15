// oxlint-disable t3code/no-global-process-runtime -- Electron entrypoint for the independent app, which has no Effect runtime.
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { accountState, command, friendlyError, readModels, startTurn } = require("./codex.cjs");
const { StudioStore, newGameFolder } = require("./store.cjs");

app.setName("Grotto Studio Local");
if (process.platform === "win32") app.setAppUserModelId("xyz.enterthegrotto.studio.local");
const documentPath = path.join(__dirname, "index.html");
const page = pathToFileURL(documentPath).href;
let win, store, binary, userData, active, login;
let account = "checking",
  models = [],
  modelsPending = true,
  accountRequest = 0,
  lastCheck = 0,
  quitting = false;

function update(data = { type: "state" }) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
    win.webContents.send("studio:update", data);
}

function state() {
  const view = store.view();
  return {
    ...view,
    account,
    connecting: Boolean(login),
    models,
    modelsPending,
    active: active ? { id: active.id, activity: active.activity, partial: active.partial } : null,
  };
}

async function refreshAccount() {
  const request = ++accountRequest;
  lastCheck = Date.now();
  let result;
  try {
    result = await accountState(binary, userData);
  } catch {
    result = "unavailable";
  }
  if (quitting || request !== accountRequest) return;
  account = result;
  update();
  const nextModels = await readModels(binary, userData, account === "ready");
  if (quitting || request !== accountRequest) return;
  models = nextModels;
  modelsPending = false;
  update();
}

function connect() {
  if (login || account === "ready") return;
  const controller = new AbortController();
  const operation = { controller };
  login = operation;
  update();
  operation.finished = (async () => {
    try {
      const result = await command(binary, ["login"], userData, {
        timeout: 8 * 60_000,
        discard: true,
        signal: controller.signal,
      });
      if (result.code !== 0 && !controller.signal.aborted && !quitting)
        update({ type: "notice", text: "Codex sign-in did not finish. Try Connect Codex again." });
    } catch {
      if (!controller.signal.aborted && !quitting)
        update({
          type: "notice",
          text: "Codex could not start sign-in. Reopen Grotto and try again.",
        });
    } finally {
      login = null;
      if (!quitting) await refreshAccount();
    }
  })();
}

function validateSelection(model, effort) {
  if (typeof model !== "string" || typeof effort !== "string")
    throw new Error("Choose a model in the composer.");
  const selected = models.find((item) => item.id === model);
  if ((model && !selected) || (effort && !selected?.efforts.includes(effort)))
    throw new Error("Choose an available Codex model and reasoning level.");
}

function send(id, input, model, effort) {
  if (active) throw new Error("Wait for the current response or stop it.");
  if (account !== "ready") throw new Error("Connect Codex to send your message.");
  validateSelection(model, effort);
  if (typeof input !== "string" || !input.trim() || input.length > 64000)
    throw new Error("Enter a message of up to 64,000 characters.");
  const chat = store.current();
  if (id !== chat.id) throw new Error("Open this chat before sending.");
  const text = input.trim();
  const folder =
    chat.folder || newGameFolder(path.join(app.getPath("home"), "Grotto Studio"), text);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory())
    throw new Error("This game folder moved. Use the folder picker to open its new location.");
  store.begin(id, folder, text, model, effort);
  const turn = { id, activity: "Thinking", partial: "", messages: new Set() };
  active = turn;
  update();
  try {
    turn.proc = startTurn(
      binary,
      { folder, thread: chat.thread, model, effort, prompt: text },
      (event) => {
        if (active !== turn) return;
        if (event.kind === "thread") return store.setThread(id, event.id);
        if (event.kind === "message") {
          if (event.id && turn.messages.has(event.id)) return;
          if (event.id) turn.messages.add(event.id);
          if (event.text) store.message(id, "assistant", event.text);
          turn.partial = "";
          update();
        } else {
          if (event.kind === "activity") turn.activity = event.text;
          if (event.kind === "partial") turn.partial = event.text;
          update({ type: "progress", id, activity: turn.activity, partial: turn.partial });
        }
      },
    );
  } catch (e) {
    store.finish(id, friendlyError(e.message));
    active = null;
    update();
    throw e;
  }
  turn.finished = turn.proc.finished.then(({ stopped, failure }) => {
    if (turn.partial) store.message(id, "assistant", turn.partial);
    store.finish(id, stopped ? "Response stopped." : failure);
    active = null;
    if (!quitting) {
      update();
      if (failure) void refreshAccount();
    }
  });
}

function handle(name, action) {
  ipcMain.handle("studio:" + name, (event, ...args) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== page
    )
      throw new Error("Unknown window.");
    return action(...args);
  });
}

function setupActions() {
  handle("state", state);
  handle("connect", connect);
  handle("refresh", () => {
    if (!login) void refreshAccount();
  });
  handle("cancel-login", () => {
    login?.controller.abort();
  });
  handle("new", () => {
    store.fresh();
    update();
  });
  handle("select", (id) => {
    store.select(id);
    update();
  });
  handle("folder", async () => {
    const original = store.current();
    const result = await dialog.showOpenDialog(win, {
      title: "Choose a game folder",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths.length || store.current().id !== original.id) return;
    const folder = fs.realpathSync(result.filePaths[0]);
    if (!fs.statSync(folder).isDirectory() || folder === original.folder) return;
    store.chooseFolder(folder);
    update();
  });
  handle("show-folder", async () => {
    const folder = store.current().folder;
    if (!folder || !fs.statSync(folder).isDirectory())
      throw new Error("Choose a game folder first.");
    const error = await shell.openPath(folder);
    if (error) throw new Error("The game folder could not open.");
  });
  handle("draft", (id, text) => {
    store.setDraft(id, text);
  });
  handle("model", (model, effort) => {
    validateSelection(model, effort);
    store.setPref("model", model);
    store.setPref("effort", effort);
  });
  handle("send", send);
  handle("stop", () => {
    if (active?.proc) {
      active.activity = "Stopping";
      active.proc.stop();
      update();
    }
  });
}

function openWindow() {
  win = new BrowserWindow({
    title: "Grotto Studio Local",
    width: 1100,
    height: 770,
    minWidth: 520,
    minHeight: 470,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#191a19",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== page) event.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  win.once("ready-to-show", () => win.show());
  win.on("focus", () => {
    if (!login && !quitting && Date.now() - lastCheck > 30000) void refreshAccount();
  });
  win.on("closed", () => {
    win = null;
  });
  void win.loadFile(documentPath);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const focusStudio = () => {
    if (win?.isMinimized()) win.restore();
    win?.show();
    win?.focus();
  };
  app.on("second-instance", focusStudio);
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (url === "grotto-studio-local://open" || url === "grotto-studio-local://open/")
      focusStudio();
  });
  app
    .whenReady()
    .then(() => {
      userData = app.getPath("userData");
      fs.mkdirSync(userData, { recursive: true });
      binary = path.join(
        process.resourcesPath,
        "codex",
        "bin",
        process.platform === "win32" ? "codex.exe" : "codex",
      );
      if (!app.isPackaged && process.env.GROTTO_STUDIO_DEV_CODEX)
        binary = path.resolve(process.env.GROTTO_STUDIO_DEV_CODEX);
      store = new StudioStore(path.join(userData, "chats.sqlite"));
      Menu.setApplicationMenu(
        process.platform === "darwin"
          ? Menu.buildFromTemplate([
              { role: "appMenu" },
              { role: "editMenu" },
              { role: "windowMenu" },
            ])
          : null,
      );
      setupActions();
      openWindow();
      void refreshAccount();
    })
    .catch(() => {
      dialog.showErrorBox("Grotto Studio Local", "Grotto could not open its local workspace.");
      app.quit();
    });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    if (active || login) {
      event.preventDefault();
      const pending = [active?.finished, login?.finished];
      active?.proc?.stop();
      login?.controller.abort();
      Promise.allSettled(pending).then(() => app.quit());
    }
  });
  app.on("will-quit", () => store?.close());
}
