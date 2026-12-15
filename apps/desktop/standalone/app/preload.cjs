const { contextBridge, ipcRenderer } = require("electron");
const invoke = (name, ...args) => ipcRenderer.invoke("studio:" + name, ...args);
contextBridge.exposeInMainWorld("studio", {
  state: () => invoke("state"),
  connect: () => invoke("connect"),
  refresh: () => invoke("refresh"),
  cancelLogin: () => invoke("cancel-login"),
  newChat: () => invoke("new"),
  select: (id) => invoke("select", id),
  chooseFolder: () => invoke("folder"),
  showFolder: () => invoke("show-folder"),
  draft: (id, text) => invoke("draft", id, text),
  selectModel: (model, effort) => invoke("model", model, effort),
  send: (id, text, model, effort) => invoke("send", id, text, model, effort),
  stop: () => invoke("stop"),
  onUpdate: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("studio:update", listener);
    return () => ipcRenderer.removeListener("studio:update", listener);
  },
});
