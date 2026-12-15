"use strict";
const api = window.studio;
const el = (id) => document.getElementById(id);
let view,
  shownId = "",
  draftTimer,
  sending = false,
  refreshVersion = 0,
  lastMessages = "",
  lastCatalog = "";
const dirtyDrafts = new Map();

function notice(message) {
  el("notice").textContent = message || "";
  el("notice").hidden = !message;
}
async function action(fn) {
  try {
    notice("");
    await fn();
  } catch (error) {
    notice(
      String(error?.message || error).replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        "",
      ),
    );
  }
}
function persistDraft(id) {
  if (!id || !dirtyDrafts.has(id)) return Promise.resolve();
  const text = dirtyDrafts.get(id);
  dirtyDrafts.delete(id);
  return api.draft(id, text);
}
function folderName(value) {
  return value?.split(/[\\/]/).filter(Boolean).at(-1) || "New game";
}
function option(value, text) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = text;
  return o;
}
function renderEffort(preferred) {
  const model = view.models.find((item) => item.id === el("model").value);
  const select = el("effort");
  select.replaceChildren(option("", "Default reasoning"));
  for (const value of model?.efforts || [])
    select.add(option(value, value[0].toUpperCase() + value.slice(1)));
  select.value = model?.efforts.includes(preferred) ? preferred : "";
  select.disabled = !model?.efforts.length;
}
function bodyText(node, text) {
  const parts = text.split(/^\x60\x60\x60[^\n]*\r?$/m);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].replace(/^\r?\n|\r?\n$/g, "");
    if (!part) continue;
    const block = document.createElement(i % 2 ? "pre" : "p");
    if (i % 2) block.className = "code";
    block.textContent = part;
    node.append(block);
  }
}
function renderProgress() {
  const current = view?.active?.id === shownId ? view.active : null;
  el("progress").hidden = !current;
  el("progress").textContent = current ? current.partial || current.activity + "…" : "";
}
function buttons() {
  el("send").hidden = Boolean(view?.active);
  el("stop").hidden = !view?.active;
  el("stop").disabled = view?.active?.activity === "Stopping";
  el("send").disabled = sending || view?.account !== "ready" || !el("prompt").value.trim();
}
function render(next) {
  const changed = shownId !== next.current.id;
  const atBottom =
    el("scroll").scrollHeight - el("scroll").scrollTop - el("scroll").clientHeight < 90;
  view = next;
  shownId = next.current.id;
  if (changed) {
    el("prompt").value = dirtyDrafts.get(shownId) ?? next.current.draft;
    notice("");
  }
  el("folderName").textContent = folderName(next.current.folder);
  el("folder").title = next.current.folder || "Choose a game folder";
  el("reveal").hidden = !next.current.folder;
  const history = document.createDocumentFragment();
  for (const chat of next.chats) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = chat.title;
    button.title = chat.title;
    button.setAttribute("aria-current", String(chat.id === shownId));
    button.onclick = () =>
      action(async () => {
        await persistDraft(shownId);
        await api.select(chat.id);
        closeRail();
      });
    history.append(button);
  }
  el("chats").replaceChildren(history);
  const signature = shownId + ":" + next.current.messages.map((item) => item.id).join(",");
  if (signature !== lastMessages) {
    const fragment = document.createDocumentFragment();
    for (const message of next.current.messages) {
      const item = document.createElement("article");
      item.className = "bubble " + message.role;
      item.setAttribute(
        "aria-label",
        message.role === "user" ? "You" : message.role === "assistant" ? "Codex" : "Status",
      );
      bodyText(item, message.body);
      fragment.append(item);
    }
    el("messages").replaceChildren(fragment);
    lastMessages = signature;
  }
  el("empty").hidden = next.current.messages.length > 0;
  el("account").textContent = next.connecting
    ? "Connecting Codex…"
    : {
        ready: "Codex connected",
        "signed-out": "Codex disconnected",
        unavailable: "Codex unavailable",
        checking: "Checking Codex…",
      }[next.account];
  el("accountDot").className = next.account === "ready" ? "ready" : "";
  el("login").hidden =
    next.account !== "signed-out" && next.account !== "unavailable" && !next.connecting;
  el("loginText").textContent = next.connecting
    ? "Finish signing in with OpenAI in your browser."
    : next.account === "unavailable"
      ? "The local Codex runtime could not start."
      : "Connect your Codex account to start chatting.";
  el("connect").hidden = next.connecting;
  el("connect").textContent = next.account === "unavailable" ? "Retry" : "Connect Codex";
  el("cancelLogin").hidden = !next.connecting;
  const catalogSignature = JSON.stringify(next.models);
  if (catalogSignature !== lastCatalog || changed || el("model").value !== next.model) {
    const select = el("model");
    select.replaceChildren(option("", "Codex default"));
    for (const model of next.models) select.add(option(model.id, model.label));
    select.value = next.models.some((m) => m.id === next.model) ? next.model : "";
    renderEffort(next.effort);
    lastCatalog = catalogSignature;
  }
  renderProgress();
  buttons();
  if (changed || atBottom) el("scroll").scrollTop = el("scroll").scrollHeight;
  if (changed) el("prompt").focus();
}
async function refresh() {
  const version = ++refreshVersion;
  const next = await api.state();
  if (version === refreshVersion) render(next);
}
function closeRail() {
  document.body.classList.remove("rail-open");
  el("toggleRail").setAttribute("aria-expanded", "false");
}
el("toggleRail").onclick = () =>
  el("toggleRail").setAttribute(
    "aria-expanded",
    String(document.body.classList.toggle("rail-open")),
  );
el("new").onclick = () =>
  action(async () => {
    await persistDraft(shownId);
    await api.newChat();
    closeRail();
    el("prompt").focus();
  });
el("folder").onclick = () =>
  action(async () => {
    await persistDraft(shownId);
    await api.chooseFolder();
  });
el("reveal").onclick = () => action(() => api.showFolder());
el("connect").onclick = () =>
  action(() => (view?.account === "unavailable" ? api.refresh() : api.connect()));
el("cancelLogin").onclick = () => action(() => api.cancelLogin());
el("stop").onclick = () => action(() => api.stop());
el("model").onchange = () =>
  action(async () => {
    renderEffort("");
    await api.selectModel(el("model").value, "");
  });
el("effort").onchange = () => action(() => api.selectModel(el("model").value, el("effort").value));
el("prompt").oninput = () => {
  if (!shownId) return;
  const id = shownId;
  dirtyDrafts.set(id, el("prompt").value);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => action(() => persistDraft(id)), 150);
  buttons();
};
el("prompt").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    el("composer").requestSubmit();
  }
};
el("composer").onsubmit = (e) => {
  e.preventDefault();
  if (sending || view?.active || view?.account !== "ready" || !el("prompt").value.trim()) return;
  const id = shownId,
    text = el("prompt").value;
  sending = true;
  buttons();
  action(async () => {
    try {
      clearTimeout(draftTimer);
      await persistDraft(id);
      await api.send(id, text, el("model").value, el("effort").value);
      if (shownId === id && el("prompt").value === text) el("prompt").value = "";
      await refresh();
    } finally {
      sending = false;
      buttons();
      el("prompt").focus();
    }
  });
};
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
    e.preventDefault();
    el("new").click();
  }
  if (e.key === "Escape") closeRail();
});
api.onUpdate((event) => {
  if (event.type === "notice") return notice(event.text);
  if (event.type === "progress") {
    if (view?.active?.id === event.id) {
      view.active = { ...view.active, activity: event.activity, partial: event.partial };
      renderProgress();
    }
    return;
  }
  refresh().catch(() => notice("Grotto could not refresh this conversation."));
});
window.addEventListener("pagehide", () => {
  if (shownId) void persistDraft(shownId);
});
action(refresh);
