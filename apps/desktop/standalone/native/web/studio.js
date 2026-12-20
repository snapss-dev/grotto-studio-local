import { viewport } from "./world.js";
import { mountChooser, mountMessages, chatStyles, studioChatCanvasStyle } from "./surface.js";

const $ = (id) => document.getElementById(id);
const on = (id, type, fn) =>
  $(id).addEventListener(type, (event) => Promise.resolve(fn(event)).catch(fail));
const option = (id, label) => new Option(label, id);
const choices = (select, rows, saved) => {
  select.replaceChildren(...rows.map((row) => option(row.id, row.label)));
  if (rows.some((row) => row.id === saved)) select.value = saved;
};
const local = async (name, input) => {
  const response = await fetch(name, {
    method: input ? "POST" : "GET",
    headers: { "X-Studio-Client": "1", "Content-Type": "application/json" },
    body: input && JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Studio could not complete the request.");
  return result;
};
let session,
  prefs = {},
  agents = [],
  library = [],
  project,
  thread,
  revision,
  selectedKind = "worlds",
  openEpoch = 0,
  previewEpoch = 0;
let subscription,
  running = null,
  starting = false,
  settingUp = false,
  settingUpAgentId = null,
  setupTimer,
  googleFlow,
  checking,
  currentWorld,
  worldViewOverride = null,
  activeWorldRenderer = "v2",
  runActivity = null,
  nativeFullscreen = false,
  removeConfirmArmed = false,
  lastEscapeAt = 0,
  saving = Promise.resolve();
const pendingPrefs = new Map();
const fullscreenListeners = new Set();

function ipcSend(mode) {
  window.ipc?.postMessage(mode + " " + location.pathname);
}
function fullscreenStateObject() {
  return {
    fullscreen: nativeFullscreen,
    simpleFullscreen: false,
    htmlFullscreen: Boolean(document.fullscreenElement),
  };
}
function notifyFullscreen(active) {
  const next = Boolean(active);
  nativeFullscreen = next;
  updateFullscreenUi();
  const state = fullscreenStateObject();
  for (const listener of fullscreenListeners) {
    try {
      listener(state);
    } catch {}
  }
}
function setNativeFullscreen(active) {
  const next = Boolean(active);
  if (window.ipc) {
    ipcSend(next ? "fullscreen-on" : "fullscreen-off");
    notifyFullscreen(next);
  } else if (next) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  }
}
function toggleNativeFullscreen() {
  if (window.ipc) {
    ipcSend("fullscreen-toggle");
    notifyFullscreen(!nativeFullscreen);
  } else if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  } else {
    document.documentElement.requestFullscreen?.().catch(() => {});
  }
}
function quitApp() {
  if (window.ipc) ipcSend("quit");
  else window.close();
}

// Bridge consumed by shared Studio fullscreen hook (useStudioFullscreen) inside surface.js.
window.grottoStudioWindow = {
  async getFullScreenState() {
    return fullscreenStateObject();
  },
  async exitFullScreen() {
    setNativeFullscreen(false);
    return fullscreenStateObject();
  },
  async toggleFullScreen() {
    toggleNativeFullscreen();
    return fullscreenStateObject();
  },
  onFullScreenChange(listener) {
    fullscreenListeners.add(listener);
    return () => fullscreenListeners.delete(listener);
  },
};
window.addEventListener("studio-fullscreen", (event) => {
  notifyFullscreen(Boolean(event.detail?.fullscreen));
});
document.addEventListener("fullscreenchange", () => {
  if (!window.ipc) notifyFullscreen(Boolean(document.fullscreenElement));
});

function updateFullscreenUi() {
  const isFull = nativeFullscreen || Boolean(document.fullscreenElement);
  document.body.classList.toggle("fullscreen", isFull);
  $("headerFullscreen").textContent = isFull ? "Exit fullscreen" : "Fullscreen";
  $("headerFullscreen").setAttribute("aria-pressed", String(isFull));
  $("headerQuit").hidden = !isFull;
  $("worldFullscreen").textContent = isFull ? "Exit full" : "Fullscreen";
  $("worldFullscreen").setAttribute("aria-label", isFull ? "Exit fullscreen" : "Enter fullscreen");
  $("worldFullscreen").setAttribute("aria-pressed", String(isFull));
  $("nativeExitFullscreen").hidden =
    !isFull || !$("browserWorld").hidden || !document.body.classList.contains("immersive");
  $("settingsFullscreenState").textContent = isFull ? "Fullscreen (borderless)" : "Windowed";
  $("settingsToggleFullscreen").textContent = isFull ? "Exit fullscreen" : "Enter fullscreen";
}

const api = async (path, input, method, signal) => {
  const response = await fetch(session.origin + path, {
    method: method || (input ? "POST" : "GET"),
    headers: { Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
    body: input && JSON.stringify(input),
    signal,
  });
  const result = await response.json();
  if (!response.ok)
    throw Error(result.error || "The local harness could not complete the request.");
  return result;
};
function fail(error) {
  if (error?.name === "AbortError") return;
  $("notice").querySelector("span").textContent = error?.message || String(error);
  $("notice").hidden = false;
}
function preference(key, value) {
  prefs[key] = value;
  pendingPrefs.set(key, value);
  // Keep draft writes ordered, including across rapid project switches.
  saving = saving
    .catch(() => {})
    .then(async () => {
      if (!pendingPrefs.size) return;
      const changes = Object.fromEntries(pendingPrefs);
      pendingPrefs.clear();
      try {
        await local("preferences", changes);
      } catch (error) {
        for (const [k, v] of Object.entries(changes))
          if (!pendingPrefs.has(k) && prefs[k] === v) pendingPrefs.set(k, v);
        fail(error);
      }
    });
}

async function exportCurrentProject() {
  if (!project) return "";
  const result = await api(projectPath() + "/export", {});
  const target = result.directory || "";
  if (target) {
    $("settingsProjectStatus").textContent = "Exported playable build to " + target;
    $("notice").querySelector("span").textContent = "Exported playable build to " + target;
    $("notice").hidden = false;
  }
  return target;
}

const renderChooser = mountChooser($("creationSelector"), setKind);
const renderMessages = mountMessages($("messages"));
const view = viewport($("browserWorld"), {
  chat: () => showChat(true),
  compose: (text) => {
    showChat(true);
    $("prompt").value = text;
    $("prompt").dispatchEvent(new Event("input"));
  },
  games: () => toggleLibrary(true),
  newWorld: () => {
    clearProject();
    setKind("worlds");
  },
  files: () => api(projectPath() + "/reveal", {}).catch(fail),
  exportWeb: () => exportCurrentProject(),
  stop: () => {
    if (running) api("/local/v1/runs/" + running + "/cancel", {}).catch(fail);
  },
  exitFullscreen: () => setNativeFullscreen(false),
  openSettings: () => openSettings("general"),
  switchToPlayable: () => {
    worldViewOverride = "playable";
    refreshPreview().catch(fail);
  },
  onSkyChange: (value) => {
    $("settingsSky").value = value;
  },
  save: preference,
  error: (m) => fail(Error(m)),
  travel: (point) => refreshPreview(point).catch(fail),
  edit: async (edit) => {
    try {
      await api(projectPath() + "/world-editor", { revision, edit });
    } finally {
      await refreshPreview();
    }
  },
});
const projectPath = () => "/local/v1/projects/" + project.id;

function toggleLibrary(open) {
  const next = Boolean(open);
  $("library").classList.toggle("open", next);
  $("libraryBackdrop").hidden = !next;
  $("libraryToggle").setAttribute("aria-expanded", String(next));
  if (next) $("librarySearch").focus();
}

function showChat(open) {
  $("chatPanel").hidden = document.body.classList.contains("immersive") && !open;
  view.ui(open, !!running || starting, runActivity);
  if (open) {
    if (document.pointerLockElement) document.exitPointerLock?.();
    $("prompt").focus();
  } else if (document.body.classList.contains("immersive")) {
    if (!$("browserWorld").hidden) {
      $("browserWorld").querySelector("[data-world-viewport] canvas")?.focus({ preventScroll: true });
    } else if (!$("game").hidden) {
      $("game").focus({ preventScroll: true });
    }
  }
}

function immersive(world) {
  document.body.classList.toggle("immersive", world);
  $("worldBar").hidden = !world;
  if (!world) {
    $("customWorldHud").hidden = true;
    $("nativeExitFullscreen").hidden = true;
  }
  // Never lock into fullscreen automatically unless the user opted in via Settings.
  if (world && prefs.worldFullscreen === "1") {
    setNativeFullscreen(true);
  } else if (!world && nativeFullscreen && prefs.worldFullscreen === "1") {
    setNativeFullscreen(false);
  }
  $("workspace").classList.toggle(chatStyles.workspace, world);
  $("chatPanel").classList.toggle(chatStyles.chat, world);
  $("chatPanel").setAttribute("role", world ? "dialog" : "region");
  $("chatPanel").setAttribute("aria-label", world ? "Chat with B.O.B." : "Build workspace");
  $("chatPanel").querySelector(".chat-head").classList.toggle(chatStyles.header, world);
  $("messages").classList.toggle(chatStyles.conversation, world);
  $("chatTitle").textContent = world ? "B.O.B." : "Chat";
  $("closeChat").hidden = !world;
  showChat(false);
  updateFullscreenUi();
}

function row(label, detail, select, active = false) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  if (active) btn.setAttribute("aria-current", "true");
  if (detail) {
    const sub = document.createElement("small");
    sub.textContent = detail;
    btn.append(sub);
  }
  btn.addEventListener("click", () => Promise.resolve(select()).catch(fail));
  return btn;
}

function drawLibrary() {
  const query = ($("librarySearch").value || "").trim().toLowerCase();
  const visible = query
    ? library.filter((item) => item.name.toLowerCase().includes(query))
    : library;
  if (visible.length) {
    $("projects").replaceChildren(
      ...visible.map((item) =>
        row(
          item.name,
          item.creationKind === "worlds" ? "Worlds" : "Studio",
          () => openProject(item.id),
          project?.id === item.id,
        ),
      ),
    );
  } else {
    const empty = document.createElement("p");
    empty.className = "library-empty";
    empty.textContent = query ? "No matching projects." : "No projects yet.";
    $("projects").replaceChildren(empty);
  }
  $("previous").hidden = !session.history.length;
  $("history").replaceChildren(
    ...session.history.map((item) =>
      row(item.title, "Codex chat", async () => {
        const result = await local("resume-previous", { id: item.id });
        session.history = session.history.filter((c) => c.id !== item.id);
        if (result.draft) prefs["draft:" + result.thread] = result.draft;
        await list();
        await openProject(result.project, result.thread);
      }),
    ),
  );
}

async function list() {
  library = (await api("/local/v1/projects")).projects;
  drawLibrary();
}

function clearProject() {
  immersive(false);
  openEpoch++;
  previewEpoch++;
  subscription?.abort();
  running = null;
  starting = false;
  runActivity = null;
  project = null;
  thread = null;
  currentWorld = null;
  worldViewOverride = null;
  view.suspend();
  $("game").removeAttribute("src");
  $("game").hidden = true;
  $("workspace").hidden = true;
  $("files").hidden = true;
  $("exportBtn").hidden = true;
  $("welcome").hidden = false;
  $("progress").hidden = true;
  preference("active", "");
  drawLibrary();
  toggleLibrary(false);
  setKind(selectedKind);
  syncSettingsUi();
  $("title").focus();
}

function setKind(kind) {
  selectedKind = kind;
  const world = kind === "worlds";
  renderChooser(kind);
  $("dimensionRow").hidden = world;
  $("title").placeholder = world ? "Untitled world" : "Untitled game";
  $("create").textContent = world ? "Create world" : "Create game";
}

async function create(event) {
  event.preventDefault();
  if ($("create").disabled) return;
  $("create").disabled = true;
  try {
    const name = $("title").value.trim() || $("title").placeholder;
    const result =
      selectedKind === "worlds"
        ? await api("/api/studio/projects", { title: name, creationKind: "worlds" })
        : await api("/local/v1/projects", {
            name,
            creationKind: "studio",
            target: $("dimension").value,
          });
    $("title").value = "";
    await list();
    await openProject(result.project.id);
  } finally {
    $("create").disabled = false;
  }
}

function drawMessages(turns = []) {
  const hint =
    project.creationKind === "worlds"
      ? "Tell B.O.B. what to build or change in this world."
      : "Describe a game. B.O.B. builds it.";
  renderMessages(
    turns.filter((turn) => turn.content),
    hint,
  );
  requestAnimationFrame(() => {
    $("messages").scrollTop = $("messages").scrollHeight;
  });
}

async function openProject(id, wanted) {
  const epoch = ++openEpoch;
  const switched = project?.id !== id;
  subscription?.abort();
  running = null;
  starting = false;
  runActivity = null;
  toggleLibrary(false);
  if (switched) {
    view.suspend();
    currentWorld = null;
    worldViewOverride = null;
    $("sceneInfo").textContent = "Opening project…";
    $("game").removeAttribute("src");
  }
  const entry = await api("/local/v1/projects/" + id);
  if (epoch !== openEpoch) return;
  project = entry.project;
  preference("active", id);
  drawLibrary();
  $("welcome").hidden = true;
  $("workspace").hidden = false;
  $("files").hidden = false;
  $("exportBtn").hidden = false;
  const world = project.creationKind === "worlds";
  if (switched || document.body.classList.contains("immersive") !== world) immersive(world);
  $("kind").textContent = world
    ? "Worlds"
    : project.target === "html5"
      ? "Studio · 2D"
      : "Studio · 3D";
  $("projectTitle").textContent = project.name;
  $("browserWorld").hidden = !world;
  $("game").hidden = true;
  $("prompt").placeholder = world
    ? "Tell B.O.B. what to build or change…"
    : "Describe a game or a change for your agent…";
  const items = entry.threads.filter((t) => !t.archivedAt);
  if (!items.length)
    items.push((await api(projectPath() + "/threads", { title: "Main chat" })).thread);
  if (epoch !== openEpoch) return;
  const activeRun = entry.runs.find((item) => item.id === project.activeRunId);
  const chosen = wanted || activeRun?.threadId || prefs["thread:" + id];
  thread = items.find((t) => t.id === chosen) || items[0];
  choices(
    $("threads"),
    items.map((t) => ({ id: t.id, label: t.title })),
    thread.id,
  );
  preference("thread:" + id, thread.id);
  $("prompt").value = prefs["draft:" + thread.id] || "";
  $("progress").hidden = true;
  drawMessages(thread.turns);
  drawProvider();
  syncSettingsUi();
  refreshPreview().catch(fail);
  if (activeRun) watch(activeRun.id, epoch).catch(fail);
}

function resolvedWorldRenderer(data) {
  if (worldViewOverride === "playable" || worldViewOverride === "v2") return worldViewOverride;
  const mode = prefs.worldRenderer || "auto";
  if (mode === "playable" || mode === "v2") return mode;
  return data.customRuntime ? "playable" : "v2";
}

async function refreshPreview(position) {
  if (!project) return;
  const id = project.id,
    epoch = ++previewEpoch;
  if (project.creationKind === "worlds") {
    const query = position
      ? "?" + new URLSearchParams({ x: position[0], y: position[1], z: position[2] })
      : "";
    const data = await api(projectPath() + "/world-editor" + query);
    if (epoch !== previewEpoch || project?.id !== id) return;
    data.files =
      currentWorld?.revision === data.revision
        ? currentWorld.files
        : (await api(projectPath() + "/files")).files;
    if (epoch !== previewEpoch || project?.id !== id) return;
    currentWorld = data;
    revision = data.revision;
    activeWorldRenderer = resolvedWorldRenderer(data);
    if (activeWorldRenderer === "playable") {
      view.suspend();
      $("browserWorld").hidden = true;
      $("customWorldHud").hidden = false;
      $("sceneInfo").textContent = "Loading playable build…";
      const { url } = await api(projectPath() + "/play", {});
      if (epoch !== previewEpoch || project?.id !== id) return;
      const versioned = url + "?rev=" + encodeURIComponent(data.revision.slice(0, 12));
      if ($("game").getAttribute("src") !== versioned) $("game").src = versioned;
      $("game").hidden = false;
      $("sceneInfo").textContent = "";
    } else {
      $("game").removeAttribute("src");
      $("game").hidden = true;
      $("customWorldHud").hidden = true;
      $("browserWorld").hidden = false;
      $("sceneInfo").textContent = "";
      view.show(id, thread?.id, data, !$("chatPanel").hidden, !!running || starting, runActivity);
    }
    updateFullscreenUi();
    syncSettingsUi();
  } else {
    view.suspend();
    $("customWorldHud").hidden = true;
    const hasFiles =
      project.latestRunId ||
      (await api(projectPath() + "/files")).files.some((file) => file.path === "index.html");
    if (epoch !== previewEpoch || project?.id !== id) return;
    $("version").textContent = "Saved · v" + project.version;
    if (!hasFiles) {
      $("sceneInfo").textContent = "Your game will appear here after its first build.";
      $("game").hidden = true;
      return;
    }
    const { url } = await api(projectPath() + "/play", {});
    if (epoch !== previewEpoch) return;
    $("game").src = url;
    $("game").hidden = false;
    $("sceneInfo").textContent = "";
  }
}

function provider(id = $("provider").value) {
  return agents.find((agent) => agent.id === id);
}

function drawProvider(keepModel = false) {
  const agent = provider(),
    isClaude = $("provider").value === "claude-code";
  const modelChoice = keepModel ? $("model").value : prefs.model;
  const models = agent?.models?.length
    ? agent.models
    : [{ id: "default", label: "Provider default" }];
  choices($("model"), models, modelChoice);
  const model = models.find((m) => m.id === $("model").value);
  const efforts = model?.efforts || agent?.efforts || [];
  choices(
    $("effort"),
    [{ id: "", label: "Auto" }, ...efforts.map((id) => ({ id, label: id }))],
    prefs.effort,
  );
  $("modelRow").hidden = isClaude;
  $("effortRow").hidden = isClaude || !efforts.length;
  let action = "",
    status = "";
  if (isClaude) {
    status =
      "Use Claude Code in this folder. In-chat access awaits Grotto’s Commercial Terms confirmation.";
    action = "Connect project tools";
  } else if (!agent) status = "Checking this computer…";
  else if (agent.ready) status = agent.label + " connected on this computer";
  else if (settingUp && settingUpAgentId === agent.id) {
    status = "Waiting for " + agent.label + " setup…";
    action = "Cancel";
  } else {
    status = agent.installed ? agent.label + " needs sign-in" : agent.label + " is not installed";
    action = (agent.installed ? "Sign in to " : "Install ") + agent.label;
  }
  $("account").textContent = status;
  $("action").textContent = action;
  $("action").hidden = !action;
  $("googleCode").hidden = !settingUp || !googleFlow;
  $("settingsGoogleCode").hidden = !settingUp || !googleFlow;
  $("action").disabled = !project && isClaude;
  $("send").hidden = !!running;
  $("stop").hidden = !running;
  $("send").disabled =
    !thread || !agent?.ready || isClaude || starting || !$("prompt").value.trim();
  $("provider").disabled = !!running || starting || settingUp;
  $("model").disabled = !!running || starting;
  $("effort").disabled = !!running || starting;
  view.ui(!$("chatPanel").hidden, !!running || starting, runActivity);
  $("newThread").disabled = !!running || starting;
  $("threads").disabled = !!running || starting;
  syncSettingsProviders(models, efforts);
}

async function checkAgents(fresh = false) {
  if (checking) return checking;
  checking = (async () => {
    agents = (await api("/local/v1/status" + (fresh ? "?fresh=1" : ""))).agents;
    drawProvider(true);
  })();
  try {
    await checking;
  } finally {
    checking = null;
  }
}

async function cancelSetup() {
  const id = settingUpAgentId;
  clearTimeout(setupTimer);
  settingUp = false;
  settingUpAgentId = null;
  googleFlow = null;
  $("authCode").value = "";
  $("settingsAuthCode").value = "";
  if (id === "codex") await local("login-cancel", {});
  else if (id === "antigravity") {
    const { setup: s } = await api("/local/v1/agents/antigravity/setup");
    if (s.install?.operationId && s.install.phase === "running")
      await api("/local/v1/agents/antigravity/install/cancel", {
        operationId: s.install.operationId,
      });
    if (s.signIn?.flowId)
      await api("/local/v1/agents/antigravity/sign-in/cancel", { flowId: s.signIn.flowId });
  }
  await checkAgents(true);
}

async function signOutAgent(id) {
  if (settingUp && settingUpAgentId === id) await cancelSetup();
  if (id === "codex") await local("logout", {});
  else await api("/local/v1/agents/" + id + "/sign-out", {});
  await checkAgents(true);
}

async function setupAgent(agentId = $("provider").value) {
  const a = provider(agentId);
  if (!a) return;
  if (a.id === "claude-code") {
    if (!project) throw Error("Open a project first to connect Claude Code tools.");
    await local("claude-tools", { projectId: project.id });
    $("account").textContent =
      "Tools connected. Open Claude Code in this project folder and approve the grotto server.";
    $("action").textContent = "Reconnect tools";
    return api(projectPath() + "/reveal", {});
  }
  if (settingUp) {
    await cancelSetup();
    return;
  }
  settingUp = true;
  settingUpAgentId = a.id;
  drawProvider(true);
  let opened = false,
    attempts = 0;
  try {
    if (a.id === "codex") await local("login", {});
    else await api("/local/v1/agents/antigravity/" + (a.installed ? "sign-in" : "install"), {});
    const poll = async () => {
      if (!settingUp || settingUpAgentId !== a.id) return;
      try {
        if (a.id !== "codex") {
          const { setup: s } = await api("/local/v1/agents/antigravity/setup");
          const flow = a.installed ? s.signIn : s.install;
          if (flow.phase === "failed")
            throw Error(flow.message || "Antigravity setup did not finish.");
          if (flow.interaction?.type === "browser" && !opened) {
            opened = true;
            await api("/local/v1/agents/antigravity/sign-in/open", { flowId: flow.flowId });
          }
          if (flow.interaction?.acceptsCallback) {
            googleFlow = flow.flowId;
            $("googleCode").hidden = false;
            $("settingsGoogleCode").hidden = false;
          }
          if (flow.phase === "succeeded") {
            settingUp = false;
            settingUpAgentId = null;
            googleFlow = null;
            await checkAgents(true);
            return;
          }
        } else {
          await checkAgents(true);
          if (provider("codex")?.ready) {
            settingUp = false;
            settingUpAgentId = null;
            drawProvider(true);
            return;
          }
        }
        if (++attempts > 100) throw Error("Sign-in timed out. You can try again.");
        setupTimer = setTimeout(poll, 1800);
      } catch (e) {
        settingUp = false;
        settingUpAgentId = null;
        drawProvider(true);
        fail(e);
      }
    };
    setupTimer = setTimeout(poll, 500);
  } catch (e) {
    settingUp = false;
    settingUpAgentId = null;
    drawProvider(true);
    throw e;
  }
}

async function watch(id, epoch) {
  subscription?.abort();
  const controller = new AbortController();
  subscription = controller;
  running = id;
  runActivity = { label: "Opening build…", progress: 8, tools: [] };
  drawProvider(true);
  $("progress").hidden = false;
  $("progress").textContent = "Opening build…";
  const response = await fetch(session.origin + "/local/v1/runs/" + id + "/events", {
    headers: { Authorization: "Bearer " + session.token },
    signal: controller.signal,
  });
  if (!response.ok) throw Error("Could not follow this build. Reopen the project to reconnect.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const tokens = new Map();
  let buffer = "",
    sawError = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let pos;
      while ((pos = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, pos);
        buffer = buffer.slice(pos + 2);
        const line = block.split("\n").find((l) => l.startsWith("data: "));
        if (!line || epoch !== openEpoch) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === "phase") {
          const label = event.label || "Building…";
          $("progress").textContent = label;
          runActivity = {
            ...(runActivity || { tools: [] }),
            label,
            progress: typeof event.progress === "number" ? event.progress : runActivity?.progress,
          };
          view.ui(!$("chatPanel").hidden, true, runActivity);
        }
        if (event.type === "tool_activity" && event.tool) {
          const label = event.tool.label || event.tool.name;
          $("progress").textContent = label;
          const prev = (runActivity?.tools || []).filter((t) => t.name !== event.tool.name);
          const nextTools = [
            ...prev.slice(-4),
            { name: event.tool.name, label, status: event.tool.status || "running" },
          ];
          runActivity = { ...(runActivity || {}), label, tools: nextTools };
          view.ui(!$("chatPanel").hidden, true, runActivity);
        }
        if (event.type === "token") {
          tokens.set(event.id, (tokens.get(event.id) || "") + (event.text || ""));
          drawMessages([
            ...(thread.turns || []),
            ...Array.from(tokens, ([id, content]) => ({
              id,
              role: "assistant",
              content,
              streaming: true,
            })),
          ]);
        }
        if (event.type === "world" || event.type === "compiled_checkpoint")
          refreshPreview().catch(fail);
        if (event.type === "error") sawError = event.message || "The build stopped.";
      }
    }
  } finally {
    if (epoch === openEpoch && !controller.signal.aborted) {
      running = null;
      runActivity = null;
      $("progress").hidden = true;
      // The manager settles the stored turn before closing the event stream.
      const result = await api("/local/v1/threads/" + thread.id);
      drawMessages(result.thread.turns);
      project = (await api(projectPath())).project;
      await list();
      if (epoch === openEpoch) {
        drawProvider(true);
        await refreshPreview();
      }
      if (sawError) fail(Error(sawError));
    }
  }
}

async function send(event) {
  event.preventDefault();
  const prompt = $("prompt").value.trim(),
    agent = provider();
  if (!prompt || !agent?.ready || starting || running || !thread) return;
  const id = thread.id,
    epoch = openEpoch;
  starting = true;
  drawProvider(true);
  try {
    const { run } = await api("/local/v1/runs", {
      projectId: project.id,
      threadId: id,
      prompt,
      agent: {
        provider: agent.id,
        model: $("model").value === "default" ? null : $("model").value,
        effort: $("effort").value || null,
      },
    });
    preference("draft:" + id, "");
    if (epoch !== openEpoch) return;
    $("prompt").value = "";
    thread.turns = [...(thread.turns || []), { role: "user", content: prompt }];
    drawMessages(thread.turns);
    await watch(run.id, epoch);
    if (epoch === openEpoch) thread = (await api("/local/v1/threads/" + id)).thread;
  } finally {
    if (epoch === openEpoch) {
      starting = false;
      drawProvider(true);
    }
  }
}

// ─── General Settings Window ────────────────────────────────────────────────
function selectSettingsTab(tab) {
  for (const btn of document.querySelectorAll("[data-settings-tab]")) {
    const active = btn.dataset.settingsTab === tab;
    btn.setAttribute("aria-selected", String(active));
  }
  for (const pane of document.querySelectorAll("[data-settings-pane]")) {
    pane.hidden = pane.dataset.settingsPane !== tab;
  }
}

function syncSettingsProviders(models, efforts) {
  if (!$("settingsProvider")) return;
  $("settingsProvider").value = $("provider").value;
  $("settingsProvider").disabled = $("provider").disabled;
  const isClaude = $("provider").value === "claude-code";
  if (models) choices($("settingsModel"), models, $("model").value);
  if (efforts)
    choices(
      $("settingsEffort"),
      [{ id: "", label: "Auto" }, ...efforts.map((id) => ({ id, label: id }))],
      $("effort").value,
    );
  $("settingsModelRow").hidden = isClaude;
  $("settingsEffortRow").hidden = isClaude || !(efforts && efforts.length);
  $("settingsModel").disabled = $("model").disabled;
  $("settingsEffort").disabled = $("effort").disabled;

  const cards = [];
  for (const id of ["codex", "antigravity", "claude-code"]) {
    const info = provider(id) || {
      id,
      label: id === "codex" ? "Codex" : id === "antigravity" ? "Antigravity" : "Claude Code",
      installed: false,
      ready: false,
    };
    const card = document.createElement("div");
    card.className = "provider-card";
    const meta = document.createElement("div");
    meta.className = "provider-meta";
    const title = document.createElement("div");
    title.className = "settings-label";
    title.textContent = info.label;
    const desc = document.createElement("div");
    desc.className = "settings-desc";
    if (id === "claude-code") {
      desc.textContent = "Connects Grotto MCP tools directly inside your project folder.";
    } else if (info.ready) {
      desc.textContent = "Connected and ready for local builds.";
    } else if (settingUp && settingUpAgentId === id) {
      desc.textContent = "Waiting for setup to finish…";
    } else {
      desc.textContent = info.installed ? "Installed · sign-in required" : "Not installed yet";
    }
    meta.append(title, desc);

    const actions = document.createElement("div");
    actions.className = "provider-actions";
    const pill = document.createElement("span");
    pill.className = "status-pill" + (info.ready ? " ok" : "");
    pill.textContent =
      id === "claude-code" ? "Folder MCP" : info.ready ? "Connected" : "Disconnected";
    actions.append(pill);

    if (id === "claude-code") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Connect project tools";
      btn.disabled = !project;
      btn.addEventListener("click", () => Promise.resolve(setupAgent("claude-code")).catch(fail));
      actions.append(btn);
    } else if (info.ready) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "danger-ghost";
      btn.textContent = "Sign out";
      btn.disabled = !!running || starting;
      btn.addEventListener("click", () => Promise.resolve(signOutAgent(id)).catch(fail));
      actions.append(btn);
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent =
        settingUp && settingUpAgentId === id
          ? "Cancel"
          : info.installed
            ? "Sign in"
            : "Install";
      btn.disabled = (settingUp && settingUpAgentId !== id) || !!running || starting;
      btn.addEventListener("click", () => Promise.resolve(setupAgent(id)).catch(fail));
      actions.append(btn);
    }
    card.append(meta, actions);
    cards.push(card);
  }
  $("settingsProviderCards").replaceChildren(...cards);
}

function syncSettingsUi() {
  if (!session) return;
  $("settingsVersion").textContent =
    "Grotto Studio Local " + (session.appVersion || "0.3.1-preview.1");
  $("settingsWorkspaceRoot").textContent = session.root || "Grotto Studio";
  $("prefWorldFullscreen").checked = prefs.worldFullscreen === "1";
  $("settingsSky").value = view.getSky();
  $("settingsWorldRenderer").value = prefs.worldRenderer || "auto";
  const hasProject = Boolean(project);
  $("settingsProjectSection").hidden = !hasProject;
  removeConfirmArmed = false;
  $("settingsRemoveProject").textContent = "Remove from library";
  if (hasProject) {
    $("settingsProjectName").value = project.name;
    $("settingsProjectStatus").textContent = project.folder ? "Folder: " + project.folder : "";
  }
  if (project?.creationKind === "worlds" && currentWorld) {
    $("settingsWorldCurrentInfo").textContent = currentWorld.customRuntime
      ? `Current world (${project.name}) has custom code in src/ — currently rendering with ${
          activeWorldRenderer === "playable" ? "Playable Three.js runtime" : "Engine v2 WebGPU"
        }.`
      : `Current world (${project.name}) is a declarative Engine v2 world (world/world.json + world/engine-v2.json).`;
  } else {
    $("settingsWorldCurrentInfo").textContent = "";
  }
  updateFullscreenUi();
}

function openSettings(tab = "general") {
  if (document.pointerLockElement) document.exitPointerLock?.();
  toggleLibrary(false);
  selectSettingsTab(tab);
  syncSettingsUi();
  $("settingsBackdrop").hidden = false;
  checkAgents(false).catch(() => {});
  $("closeSettings").focus();
}

function closeSettings() {
  if ($("settingsBackdrop").hidden) return;
  $("settingsBackdrop").hidden = true;
  removeConfirmArmed = false;
  $("settingsRemoveProject").textContent = "Remove from library";
  if (document.body.classList.contains("immersive") && $("chatPanel").hidden) {
    if (!$("browserWorld").hidden) {
      $("browserWorld").querySelector("[data-world-viewport] canvas")?.focus({ preventScroll: true });
    } else if (!$("game").hidden) {
      $("game").focus({ preventScroll: true });
    }
  }
}

// ─── Event Wiring ───────────────────────────────────────────────────────────
on("libraryToggle", "click", () => toggleLibrary(!$("library").classList.contains("open")));
on("closeLibrary", "click", () => toggleLibrary(false));
on("libraryBackdrop", "click", () => toggleLibrary(false));
on("librarySearch", "input", () => drawLibrary());
on("libraryOpenFolder", "click", () => {
  toggleLibrary(false);
  ipcSend("folder");
});
on("librarySettings", "click", () => openSettings("general"));
on("new", "click", clearProject);
on("headerNew", "click", clearProject);
on("createForm", "submit", create);
on("dismiss", "click", () => {
  $("notice").hidden = true;
});
on("refresh", "click", () => refreshPreview());
on("files", "click", () => api(projectPath() + "/reveal", {}));
on("exportBtn", "click", () => exportCurrentProject());
on("headerFullscreen", "click", () => toggleNativeFullscreen());
on("headerSettings", "click", () => openSettings("general"));
on("headerQuit", "click", () => quitApp());
on("worldProjects", "click", () => toggleLibrary(!$("library").classList.contains("open")));
on("worldSettings", "click", () => openSettings("general"));
on("worldFullscreen", "click", () => toggleNativeFullscreen());
on("worldQuit", "click", () => quitApp());
on("nativeExitFullscreen", "click", () => setNativeFullscreen(false));
on("customReload", "click", () => refreshPreview());
on("customSwitchV2", "click", () => {
  worldViewOverride = "v2";
  refreshPreview();
});
on("customFiles", "click", () => api(projectPath() + "/reveal", {}));
on("customExport", "click", () => exportCurrentProject());
on("customChatBtn", "click", () => showChat($("chatPanel").hidden));
on("closeChat", "click", () => showChat(false));

// Settings modal interactions
on("closeSettings", "click", () => closeSettings());
$("settingsBackdrop").addEventListener("click", (event) => {
  if (event.target === $("settingsBackdrop")) closeSettings();
});
for (const btn of document.querySelectorAll("[data-settings-tab]")) {
  btn.addEventListener("click", () => selectSettingsTab(btn.dataset.settingsTab));
}
on("settingsToggleFullscreen", "click", () => toggleNativeFullscreen());
on("prefWorldFullscreen", "change", () => {
  preference("worldFullscreen", $("prefWorldFullscreen").checked ? "1" : "0");
});
on("settingsOpenWorkspace", "click", () => api("/local/v1/workspace/reveal", {}));
on("settingsRevealProject", "click", () => project && api(projectPath() + "/reveal", {}));
on("settingsExportProject", "click", () => exportCurrentProject());
on("settingsRenameForm", "submit", async (event) => {
  event.preventDefault();
  if (!project) return;
  const name = $("settingsProjectName").value.trim();
  if (!name) return;
  const { project: updated } = await api(projectPath(), { name }, "PATCH");
  project = updated;
  $("projectTitle").textContent = project.name;
  $("settingsProjectStatus").textContent = "Renamed to " + project.name;
  await list();
});
on("settingsRemoveProject", "click", async () => {
  if (!project) return;
  if (!removeConfirmArmed) {
    removeConfirmArmed = true;
    $("settingsRemoveProject").textContent = "Click again to remove (folder stays)";
    return;
  }
  const removedId = project.id;
  await api("/local/v1/projects/" + removedId, null, "DELETE");
  closeSettings();
  await list();
  clearProject();
});
on("settingsOpenCloud", "click", () =>
  local("cloud", { kind: project?.creationKind || selectedKind }),
);
on("settingsQuitApp", "click", () => quitApp());
on("settingsRefreshProviders", "click", () => checkAgents(true));
on("settingsProvider", "change", () => {
  $("provider").value = $("settingsProvider").value;
  $("provider").dispatchEvent(new Event("change"));
});
on("settingsModel", "change", () => {
  $("model").value = $("settingsModel").value;
  $("model").dispatchEvent(new Event("change"));
});
on("settingsEffort", "change", () => {
  $("effort").value = $("settingsEffort").value;
  $("effort").dispatchEvent(new Event("change"));
});
on("settingsSky", "change", () => {
  const next = $("settingsSky").value;
  view.setSky(next);
  preference("sky", next);
});
on("settingsWorldRenderer", "change", () => {
  const next = $("settingsWorldRenderer").value;
  worldViewOverride = null;
  preference("worldRenderer", next);
  if (project?.creationKind === "worlds") refreshPreview().catch(fail);
  syncSettingsUi();
});
on("settingsGoogleCode", "submit", async (event) => {
  event.preventDefault();
  const code = $("settingsAuthCode").value.trim();
  if (!code || !googleFlow) return;
  await api("/local/v1/agents/antigravity/sign-in/code", { code, flowId: googleFlow });
  $("settingsAuthCode").value = "";
  $("authCode").value = "";
  googleFlow = null;
  $("googleCode").hidden = true;
  $("settingsGoogleCode").hidden = true;
});

// Global shortcuts: Ctrl+, (Settings), F11 / Alt+Enter (Fullscreen), Esc, Tab (B.O.B. chat)
document.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === ",") {
    event.preventDefault();
    if ($("settingsBackdrop").hidden) openSettings("general");
    else closeSettings();
    return;
  }
  if (event.key === "F11" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    toggleNativeFullscreen();
    return;
  }
  if (
    event.key === "Enter" &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    nativeFullscreen
  ) {
    event.preventDefault();
    setNativeFullscreen(false);
    return;
  }
  if (event.key === "Escape") {
    if (!$("settingsBackdrop").hidden) {
      event.preventDefault();
      closeSettings();
      return;
    }
    if ($("library").classList.contains("open")) {
      event.preventDefault();
      toggleLibrary(false);
      return;
    }
    if (
      document.body.classList.contains("immersive") &&
      !$("chatPanel").hidden &&
      !event.defaultPrevented &&
      !event.target.closest('[role="menu"],[data-radix-popper-content-wrapper]')
    ) {
      event.preventDefault();
      showChat(false);
      return;
    }
    if (nativeFullscreen && !document.pointerLockElement) {
      const now = Date.now();
      if (!event.defaultPrevented || now - lastEscapeAt <= 1000) {
        lastEscapeAt = 0;
        event.preventDefault();
        setNativeFullscreen(false);
        return;
      }
      lastEscapeAt = now;
    }
    return;
  }
  if (!document.body.classList.contains("immersive") || !$("settingsBackdrop").hidden) return;
  if (event.defaultPrevented) return;
  if (
    (event.key === "Tab" || event.key === "/") &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    $("chatPanel").hidden &&
    (!event.target.closest("button,input,select,textarea,a,[role=radio]") ||
      event.target.tagName === "CANVAS")
  ) {
    event.preventDefault();
    showChat(true);
  }
});

on("provider", "change", () => {
  preference("provider", $("provider").value);
  preference("model", "default");
  preference("effort", "");
  drawProvider();
});
on("model", "change", () => {
  preference("model", $("model").value);
  preference("effort", "");
  drawProvider(true);
});
on("effort", "change", () => preference("effort", $("effort").value));
on("action", "click", () => setupAgent());
on("prompt", "input", () => {
  if (thread) preference("draft:" + thread.id, $("prompt").value);
  $("send").disabled = !provider()?.ready || !$("prompt").value.trim() || starting || !!running;
});
on("prompt", "keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!$("send").disabled) $("chatForm").requestSubmit();
  }
});
on("chatForm", "submit", send);
on("stop", "click", () => running && api("/local/v1/runs/" + running + "/cancel", {}));
on("cloud", "click", () => local("cloud", { kind: project?.creationKind || selectedKind }));
on("googleCode", "submit", async (event) => {
  event.preventDefault();
  const code = $("authCode").value.trim();
  if (!code || !googleFlow) return;
  await api("/local/v1/agents/antigravity/sign-in/code", { code, flowId: googleFlow });
  $("authCode").value = "";
  $("settingsAuthCode").value = "";
  googleFlow = null;
  $("googleCode").hidden = true;
  $("settingsGoogleCode").hidden = true;
});
on("threads", "change", () => openProject(project.id, $("threads").value));
on("newThread", "click", async () => {
  const { thread: next } = await api(projectPath() + "/threads", {
    title: "Chat " + ($("threads").length + 1),
  });
  await openProject(project.id, next.id);
});

async function init() {
  session = await local("session");
  prefs = session.preferences;
  view.restore(prefs);
  Object.assign($("welcome").style, studioChatCanvasStyle);
  Object.assign($("chatPanel").style, { "--background": "24 10% 4%" });
  $("create").disabled = false;
  $("provider").value = ["codex", "antigravity", "claude-code"].includes(prefs.provider)
    ? prefs.provider
    : "codex";
  updateFullscreenUi();
  syncSettingsUi();
  checkAgents().catch(fail);
  await list();
  if (session.entry === "worlds") await enterWorlds();
  else if (library.some((p) => p.id === prefs.active)) await openProject(prefs.active);
  else if (library.length && prefs.active === undefined) await openProject(library[0].id);
  else setKind("worlds");
}

async function enterWorlds() {
  if (project?.creationKind === "worlds") return;
  if (starting || running) {
    fail(Error("Finish the current build before switching to Worlds."));
    return;
  }
  const existing =
    library.find((p) => p.id === prefs.active && p.creationKind === "worlds") ||
    library.find((p) => p.creationKind === "worlds");
  if (existing) return openProject(existing.id);
  const { project: first } = await api("/api/studio/projects", {
    title: "My world",
    creationKind: "worlds",
  });
  await list();
  await openProject(first.id);
}

window.addEventListener("studio-open-worlds", () => {
  if (session) enterWorlds().catch(fail);
});
init().catch(fail);
on("openFolder", "click", () => ipcSend("folder"));
window.addEventListener("studio-folder", (event) => {
  (async () => {
    const { id } = await local("open-folder", { folder: event.detail });
    await list();
    await openProject(id);
  })().catch(fail);
});
