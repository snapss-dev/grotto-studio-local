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
  setupTimer,
  googleFlow,
  checking,
  currentWorld,
  saving = Promise.resolve();
const pendingPrefs = new Map();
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
const renderChooser = mountChooser($("creationSelector"), setKind);
const renderMessages = mountMessages($("messages"));
const view = viewport($("browserWorld"), {
  chat: () => showChat(true),
  compose: (text) => {
    showChat(true);
    $("prompt").value = text;
    $("prompt").dispatchEvent(new Event("input"));
  },
  games: () => {
    clearProject();
    toggleLibrary(true);
  },
  newWorld: () => {
    clearProject();
    setKind("worlds");
  },
  files: () => api(projectPath() + "/reveal", {}).catch(fail),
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
  $("library").classList.toggle("open", open);
  $("libraryToggle").setAttribute("aria-expanded", String(open));
}
function showChat(open) {
  $("chatPanel").hidden = document.body.classList.contains("immersive") && !open;
  view.ui(open, !!running || starting);
  if (open) $("prompt").focus();
  else if (document.body.classList.contains("immersive"))
    $("browserWorld").querySelector("[data-world-viewport] canvas")?.focus({ preventScroll: true });
}
function immersive(world) {
  const changed = document.body.classList.toggle("immersive", world);
  window.ipc?.postMessage((changed ? "world " : "studio ") + location.pathname);
  $("workspace").classList.toggle(chatStyles.workspace, world);
  $("chatPanel").classList.toggle(chatStyles.chat, world);
  $("chatPanel").setAttribute("role", world ? "dialog" : "region");
  $("chatPanel").setAttribute("aria-label", world ? "Chat with B.O.B." : "Build workspace");
  $("chatPanel").querySelector(".chat-head").classList.toggle(chatStyles.header, world);
  $("messages").classList.toggle(chatStyles.conversation, world);
  $("chatTitle").textContent = world ? "B.O.B." : "Chat";
  $("closeChat").hidden = !world;
  showChat(false);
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
  $("projects").replaceChildren(
    ...library.map((item) =>
      row(
        item.name,
        item.creationKind === "worlds" ? "Worlds" : "Studio",
        () => openProject(item.id),
        project?.id === item.id,
      ),
    ),
  );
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
  project = null;
  thread = null;
  currentWorld = null;
  view.suspend();
  $("game").removeAttribute("src");
  $("game").hidden = true;
  $("workspace").hidden = true;
  $("files").hidden = true;
  $("welcome").hidden = false;
  $("progress").hidden = true;
  preference("active", "");
  drawLibrary();
  toggleLibrary(false);
  setKind(selectedKind);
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
  toggleLibrary(false);
  if (switched) {
    view.suspend();
    currentWorld = null;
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
  refreshPreview().catch(fail);
  if (activeRun) watch(activeRun.id, epoch).catch(fail);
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
    $("sceneInfo").textContent = "";
    view.show(id, thread?.id, data, !$("chatPanel").hidden, !!running || starting);
  } else {
    view.suspend();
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
function provider() {
  return agents.find((agent) => agent.id === $("provider").value);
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
  else if (settingUp) {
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
  $("action").disabled = !project;
  $("send").hidden = !!running;
  $("stop").hidden = !running;
  $("send").disabled =
    !thread || !agent?.ready || isClaude || starting || !$("prompt").value.trim();
  $("provider").disabled = !!running || starting || settingUp;
  $("model").disabled = !!running || starting;
  $("effort").disabled = !!running || starting;
  view.ui(!$("chatPanel").hidden, !!running || starting);
  $("newThread").disabled = !!running || starting;
  $("threads").disabled = !!running || starting;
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
async function setupAgent() {
  const a = provider();
  if (!a || !project) return;
  if (a.id === "claude-code") {
    await local("claude-tools", { projectId: project.id });
    $("account").textContent =
      "Tools connected. Open Claude Code in this project folder and approve the grotto server.";
    $("action").textContent = "Reconnect tools";
    return api(projectPath() + "/reveal", {});
  }
  if (settingUp) {
    clearTimeout(setupTimer);
    settingUp = false;
    googleFlow = null;
    $("authCode").value = "";
    if (a.id === "codex") await local("login-cancel", {});
    else {
      const { setup: s } = await api("/local/v1/agents/antigravity/setup");
      if (s.install?.operationId && s.install.phase === "running")
        await api("/local/v1/agents/antigravity/install/cancel", {
          operationId: s.install.operationId,
        });
      if (s.signIn?.flowId)
        await api("/local/v1/agents/antigravity/sign-in/cancel", { flowId: s.signIn.flowId });
    }
    await checkAgents(true);
    return;
  }
  settingUp = true;
  drawProvider(true);
  let opened = false,
    attempts = 0;
  try {
    if (a.id === "codex") await local("login", {});
    else await api("/local/v1/agents/antigravity/" + (a.installed ? "sign-in" : "install"), {});
    const poll = async () => {
      if (!settingUp) return;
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
          }
          if (flow.phase === "succeeded") {
            settingUp = false;
            googleFlow = null;
            await checkAgents(true);
            return;
          }
        } else {
          await checkAgents(true);
          if (provider()?.ready) {
            settingUp = false;
            drawProvider(true);
            return;
          }
        }
        if (++attempts > 100) throw Error("Sign-in timed out. You can try again.");
        setupTimer = setTimeout(poll, 1800);
      } catch (e) {
        settingUp = false;
        drawProvider(true);
        fail(e);
      }
    };
    setupTimer = setTimeout(poll, 500);
  } catch (e) {
    settingUp = false;
    drawProvider(true);
    throw e;
  }
}
async function watch(id, epoch) {
  subscription?.abort();
  const controller = new AbortController();
  subscription = controller;
  running = id;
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
        if (event.type === "phase" || event.type === "tool_activity")
          $("progress").textContent = event.label || event.tool.label || event.tool.name;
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
on("libraryToggle", "click", () => toggleLibrary(!$("library").classList.contains("open")));
on("new", "click", clearProject);
on("headerNew", "click", clearProject);
on("createForm", "submit", create);
on("dismiss", "click", () => {
  $("notice").hidden = true;
});
on("refresh", "click", () => refreshPreview());
on("files", "click", () => api(projectPath() + "/reveal", {}));
on("closeChat", "click", () => showChat(false));
document.addEventListener("keydown", (event) => {
  if (!document.body.classList.contains("immersive") || event.isComposing) return;
  if (event.defaultPrevented) return;
  if (
    event.key === "Escape" &&
    !$("chatPanel").hidden &&
    !event.target.closest('[role="menu"],[data-radix-popper-content-wrapper]')
  ) {
    event.preventDefault();
    showChat(false);
  }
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
on("action", "click", setupAgent);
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
  googleFlow = null;
  $("googleCode").hidden = true;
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
on("openFolder", "click", () => window.ipc?.postMessage("folder " + location.pathname));
window.addEventListener("studio-folder", (event) => {
  (async () => {
    const { id } = await local("open-folder", { folder: event.detail });
    await list();
    await openProject(id);
  })().catch(fail);
});
