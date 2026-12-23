import { ask, isFullscreen, onFullscreen, quit, setBusy, setFullscreen, toggleFullscreen } from "./window.js";
import {
  chatStyles,
  closeStandaloneRun,
  defaultAppearance,
  followStandaloneRun,
  mountAgents,
  mountChooser,
  mountMessages,
  mountPublish,
  mountStarters,
  mountWorld,
  openStandaloneRun,
  setStudioLocalGateway,
  studioChatCanvasStyle,
} from "./surface.js";

const $ = (id) => document.getElementById(id);
const attempt = async (work) => {
  try {
    return await work();
  } catch (error) {
    fail(error);
  }
};
const on = (id, type, handler) =>
  $(id).addEventListener(type, (event) => attempt(() => handler(event)));

const mac = /Mac/.test(navigator.platform);
const DEVICE = mac ? "Mac" : "computer";
/** Everything on screen is drawn from this. Change it, then call draw(). */
const app = {
  session: null,
  prefs: {},
  library: [],
  kind: "worlds",
  project: null,
  threads: [],
  thread: null,
  runs: [],
  run: null, // the build this window follows, or the last one it followed here
  starting: false, // a request is on its way and has no build yet
  world: null,
  center: null, // where the maker last walked to, so a reload keeps what is around them
  chat: false,
  pinned: null,
  waiting: null, // a request that starts once an account can build
  uploading: null, // the name of the project on its way to The Grotto
  ai: { checked: false, failed: false, ready: false, selection: null, name: null },
  epoch: 0, // moves on whenever another project opens
};
let agents = null;
let surface = null;

const building = () => app.starting || app.run?.status === "running";
/** Builds keep running while another project is open. */
const buildingElsewhere = () =>
  app.library.some((project) => project.activeRunId && project.id !== app.project?.id);
const isWorld = () => app.project?.creationKind === "worlds";
const projectPath = (id = app.project.id) => "/local/v1/projects/" + id;

// ─── Talking to this computer ────────────────────────────────────────────────

async function read(response) {
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Studio could not do that. Try again.");
    error.code = result.code;
    throw error;
  }
  return result;
}
/** The app itself: preferences, folders, updates. */
const host = async (name, input) =>
  read(
    await fetch(name, {
      method: input ? "POST" : "GET",
      headers: { "X-Studio-Client": "1", "Content-Type": "application/json" },
      body: input && JSON.stringify(input),
    }),
  );
/** An upload to The Grotto. The answer comes as lines: how far it is, then its result or what went wrong. */
async function upload(input, { onProgress, signal }) {
  const response = await fetch("publish", {
    method: "POST",
    headers: { "X-Studio-Client": "1", "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) return read(response);
  const lines = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (let text = ""; ; ) {
    const { value, done } = await lines.read();
    if (done) throw new Error("Studio stopped before the upload was finished. Try again.");
    const whole = (text + value).split("\n");
    text = whole.pop();
    for (const line of whole) {
      const { progress, result, error } = JSON.parse(line);
      if (error) throw Object.assign(new Error(error.message), error);
      if (result) return result;
      onProgress(progress);
    }
  }
}
/** Studio's local runtime: projects, builds, accounts. */
const api = async (path, body, { method = body ? "POST" : "GET", signal } = {}) =>
  read(
    await fetch(app.session.origin + path, {
      method,
      headers: { Authorization: "Bearer " + app.session.token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      signal,
    }),
  );

const unsaved = new Map();
let saving = Promise.resolve();
function preference(key, value) {
  if (app.prefs[key] === value) return;
  app.prefs[key] = value;
  unsaved.set(key, value);
  // One write at a time, so a draft is never overwritten by an older one.
  saving = saving.then(async () => {
    if (!unsaved.size) return;
    const changes = Object.fromEntries(unsaved);
    unsaved.clear();
    try {
      await host("preferences", changes);
    } catch (error) {
      for (const [k, v] of Object.entries(changes)) if (!unsaved.has(k)) unsaved.set(k, v);
      fail(error);
    }
  });
}

// ─── What Studio has to say ──────────────────────────────────────────────────

let noticeTimer = 0;
let noticeWork = null;
function say(text, { tone = "info", label = "", action = null } = {}) {
  clearTimeout(noticeTimer);
  noticeWork = action;
  const box = $("notice");
  box.setAttribute("role", tone === "error" ? "alert" : "status");
  box.dataset.tone = tone;
  $("noticeIcon").setAttribute("href", { error: "#i-warning", done: "#i-check" }[tone] || "#i-info");
  $("noticeText").textContent = text;
  $("noticeAction").textContent = label;
  $("noticeAction").hidden = !action;
  box.hidden = false;
  // A problem stays until it is read. Good news makes room by itself.
  if (tone !== "error") noticeTimer = setTimeout(hush, action ? 10000 : 5000);
}
function hush() {
  clearTimeout(noticeTimer);
  $("notice").hidden = true;
}
function fail(error) {
  if (error?.name === "AbortError") return;
  console.error(error);
  const lost = error instanceof TypeError && /fetch|network/i.test(error.message);
  say(lost ? "Studio stopped answering. Close it and open it again." : error?.message || String(error), {
    tone: "error",
  });
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

let frame = 0;
let later = 0;
function draw() {
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    clearTimeout(later);
    later = 0;
    paint();
  });
}
/** For a build's stream, which says something many times a second. */
function drawSoon() {
  later ||= setTimeout(() => {
    later = 0;
    draw();
  }, 100);
}

const KINDS = { html5: "2D game", threejs: "3D game" };
const kindOf = (project) =>
  project.creationKind === "worlds" ? "World" : KINDS[project.target] || "Game";

function paint() {
  const { project, thread, ai } = app;
  const world = isWorld();
  const busy = building();
  document.title = project ? project.name + " · Grotto Studio" : "Grotto Studio Local";
  const wanted = busy || buildingElsewhere() || Boolean(app.uploading);
  setBusy(wanted);
  // The question about closing goes away with its reason.
  if ($("leave").open && !wanted) $("leave").close();
  document.body.classList.toggle("world", world);

  $("welcome").hidden = Boolean(project);
  $("workspace").hidden = !project;
  for (const id of ["place", "files", "exportBtn", "publishBtn"]) $(id).hidden = !project;
  $("publishBtn").disabled = busy;
  if (project) {
    $("projectTitle").textContent = project.name;
    $("kind").textContent = kindOf(project);
    $("placeIcon").setAttribute("href", world ? "#i-world" : "#i-game");
  } else paintWelcome();

  // The chat is a panel beside a game and a window over a World.
  $("workspace").classList.toggle(chatStyles.workspace, world);
  const panel = $("chatPanel");
  panel.classList.toggle(chatStyles.chat, world);
  panel.setAttribute("role", world ? "dialog" : "region");
  panel.hidden = world && !app.chat;
  panel.querySelector(".chat-head").classList.toggle(chatStyles.header, world);
  $("messages").classList.toggle(chatStyles.conversation, world);
  $("closeChat").hidden = !world;
  $("threads").hidden = app.threads.length < 2;
  $("threads").disabled = $("newThread").disabled = busy;
  $("newThread").hidden = !thread?.turns?.length;

  if (project && thread) {
    renderMessages({ thread: thread.id, worlds: world, turns: thread.turns || [], runs: app.runs, run: app.run });
    paintComposer(busy);
    if (world) paintWorld();
    else paintGame(busy);
  }
  for (const [id, place] of [["welcomeWaiting", "welcome"], ["chatWaiting", "chat"]]) {
    const waiting = app.waiting?.place === place;
    $(id).hidden = !waiting;
    if (waiting)
      $(id).querySelector("span").textContent = ai.checked || !app.prefs.accounts
        ? "Your build starts as soon as an account is connected."
        : "Checking your account. Your build starts right after.";
  }
  agents?.show({
    place: !project ? "welcome" : !world || app.chat ? "chat" : null,
    settings: settingsTab === "ai",
    locked: busy,
  });
  if (settingsTab) paintSettings();
}

function paintWelcome() {
  const world = app.kind === "worlds";
  renderChooser(app.kind);
  renderStarters(app.kind, app.library.map((project) => ({
    id: project.id,
    title: project.name,
    updatedAt: project.updatedAt,
    creationKind: project.creationKind,
  })));
  $("idea").placeholder = world
    ? "Describe a place: a harbor town at dusk, a forest with a hidden temple…"
    : "Describe a game: who you play, what you do, how it feels…";
  $("format").hidden = world;
  $("startEmpty").textContent = world ? "Start in an empty World" : "Start from an empty game";
  $("start").disabled = !$("idea").value.trim() || app.starting;
}

function paintComposer(busy) {
  $("prompt").placeholder = isWorld() ? "Tell B.O.B. what to build or change…" : "Describe your game, or a change to it…";
  $("send").hidden = busy;
  $("send").disabled = !$("prompt").value.trim();
  $("stop").hidden = !busy;
  $("stop").disabled = app.starting;
  $("pinned").hidden = !app.pinned;
  if (app.pinned) {
    $("pinned").querySelector("img").hidden = !app.pinned.picture;
    if (app.pinned.picture) $("pinned").querySelector("img").src = app.pinned.picture;
  }
}

function paintGame(busy) {
  const { project } = app;
  const showing = !$("game").hidden;
  $("version").textContent = busy ? "Building…" : project.version ? "Saved" : "";
  $("refresh").hidden = !showing;
  $("sceneInfo").hidden = showing;
  $("sceneInfo").toggleAttribute("data-busy", busy);
  $("sceneIcon").setAttribute("href", busy ? "#i-bot" : "#i-game");
  const [title, text] = busy
    ? ["B.O.B. is building", "Your game opens here as soon as it runs."]
    : ["Nothing to play yet", "Your game opens here after its first build."];
  $("sceneInfo").querySelector("strong").textContent = title;
  $("sceneInfo").querySelector("span").textContent = text;
}

function paintWorld() {
  const { project, thread, prefs } = app;
  $("sceneInfo").hidden = Boolean(app.world);
  if (!app.world) {
    $("sceneInfo").setAttribute("data-busy", "");
    $("sceneIcon").setAttribute("href", "#i-world");
    $("sceneInfo").querySelector("strong").textContent = "Opening your World…";
    $("sceneInfo").querySelector("span").textContent = "";
    return;
  }
  surface ||= mountWorld($("browserWorld"), $("wardrobeButtons"), $("wardrobeDrawer"), worldActions);
  surface.show({
    project: project.id,
    name: project.name,
    thread: thread.id,
    data: app.world,
    chat: app.chat,
    run: app.run,
    starting: app.starting,
    turns: thread.turns || [],
    greeting: prefs.greeted !== "1",
    sky: SKIES.includes(prefs.sky) ? prefs.sky : "auto",
    audioVolume: volume(),
    footstepsEnabled: prefs.footsteps !== "0",
    appearance: appearance(),
  });
}

const SKIES = ["auto", "stylized", "realistic"];
function volume() {
  const saved = app.prefs.audioVolume === undefined ? NaN : Number(app.prefs.audioVolume);
  return saved >= 0 && saved <= 1 ? saved : 0.7;
}
let look = null;
function appearance() {
  if (!look) {
    try {
      const saved = JSON.parse(app.prefs.appearance);
      if (saved?.colorId && saved.hat) look = saved;
    } catch {
      /* the look B.O.B. starts with */
    }
  }
  return (look ||= defaultAppearance);
}

function sizeToText(field) {
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
}
function fill(id, text) {
  const field = $(id);
  field.value = text;
  field.dispatchEvent(new Event("input"));
  field.focus();
  field.setSelectionRange(text.length, text.length);
}

// ─── Starting something ──────────────────────────────────────────────────────

const renderChooser = mountChooser($("creationSelector"), (kind) => {
  app.kind = kind;
  preference("kind", kind);
  draw();
});
const renderStarters = mountStarters($("starters"), {
  onIdea: (prompt) => fill("idea", prompt),
  onOpen: (id) => attempt(() => openProject(id)),
});
const renderMessages = mountMessages($("messages"), {
  onIdea: (prompt) => fill("prompt", prompt),
  onRetry: (prompt) => attempt(() => request(prompt)),
});

/** Runs `work` now, or as soon as one of the maker's accounts can build. */
async function whenConnected(place, work) {
  if (app.ai.ready) return work();
  app.waiting = { place, work };
  draw();
  // A returning maker's account is only being read again. Anyone else is shown where to connect one.
  if (app.ai.checked || app.ai.failed || !app.prefs.accounts) requestAnimationFrame(() => agents.ask());
}

function onAccounts(next) {
  const settled = next.checked || next.failed;
  const asked = app.waiting && !app.ai.checked && !app.ai.failed;
  app.ai = next;
  if (next.ready && app.waiting) {
    const { work } = app.waiting;
    app.waiting = null;
    attempt(work);
  } else if (asked && settled) requestAnimationFrame(() => agents.ask());
  draw();
}

/** A new World or game. Without a name it takes one from the first request. */
async function createProject() {
  const format = document.querySelector("#format input:checked").value;
  const { project } =
    app.kind === "worlds"
      ? await api("/api/studio/projects", { title: "", creationKind: "worlds" })
      : await api("/local/v1/projects", { name: "", creationKind: "studio", target: format });
  return project.id;
}

async function start() {
  const prompt = $("idea").value.trim();
  if (!prompt || app.starting) return;
  await whenConnected("welcome", async () => {
    // Connecting an account takes a while. The idea may have changed since.
    const words = $("idea").value.trim() || prompt;
    app.starting = true;
    draw();
    try {
      const id = await createProject();
      await openProject(id);
      // Someone who went elsewhere in the meantime finds their idea where they wrote it.
      if (app.project?.id !== id) return;
      $("idea").value = "";
      sizeToText($("idea"));
      preference("draft:new", "");
    } finally {
      app.starting = false;
      draw();
    }
    await request(words);
  });
}

async function startEmpty() {
  if (app.starting) return;
  app.starting = true;
  try {
    await openProject(await createProject());
  } finally {
    app.starting = false;
    draw();
  }
  if (!isWorld()) $("prompt").focus();
}

async function goHome(kind = app.kind) {
  const ticket = ++opening;
  await keepHandEdits();
  if (ticket !== opening) return;
  leaveProject();
  app.kind = kind;
  preference("active", "");
  toggleLibrary(false);
  attempt(list);
  draw();
  requestAnimationFrame(() => $("idea").focus());
}

// ─── A project ───────────────────────────────────────────────────────────────

/** Moved or shaped by hand while B.O.B. was building, in Worlds that are closed since. Saved when he is done. */
const handEditsLeft = new Map();
/** Two rounds of such changes as one. Of what was changed twice, the later one counts. */
function together(before, after) {
  const joined = (kind) => {
    const changes = new Map((before?.[kind] || []).map((change) => [change.id, change]));
    for (const change of after[kind] || [])
      changes.set(change.id, kind === "entities" ? { ...changes.get(change.id), ...change } : change);
    return [...changes.values()];
  };
  return { entities: joined("entities"), terrainEdits: joined("terrainEdits") };
}
/** Saves what was moved or shaped by hand in the last moment. A save that hangs keeps nobody here. */
async function keepHandEdits() {
  const id = app.project?.id;
  if (!surface) return;
  const rest = await Promise.race([surface.flush(), new Promise((done) => setTimeout(done, 8000))]);
  if (rest) handEditsLeft.set(id, together(handEditsLeft.get(id), rest));
}

let following = null;
function leaveProject() {
  app.epoch += 1;
  following?.abort();
  surface?.close();
  surface = null;
  if (isWorld() && isFullscreen() && app.prefs.worldFullscreen === "1") setFullscreen(false);
  Object.assign(app, {
    project: null,
    threads: [],
    thread: null,
    runs: [],
    run: null,
    world: null,
    center: null,
    chat: false,
    pinned: null,
    waiting: null,
  });
  $("game").removeAttribute("src");
  $("game").hidden = true;
}

async function list() {
  app.library = (await api("/local/v1/projects")).projects.sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  // A first request names its World or game, and its folder.
  const open = app.library.find((project) => project.id === app.project?.id);
  if (open) Object.assign(app.project, { name: open.name, folder: open.folder });
  drawLibrary();
  draw();
}

let opening = 0;
async function openProject(id, wanted) {
  toggleLibrary(false);
  const ticket = ++opening;
  const [entry] = await Promise.all([api(projectPath(id)), keepHandEdits()]);
  if (ticket !== opening) return;
  leaveProject();
  const epoch = app.epoch;
  app.project = entry.project;
  app.runs = entry.runs;
  app.threads = entry.threads.filter((thread) => !thread.archivedAt);
  if (!app.threads.length) {
    const { thread } = await api(projectPath() + "/threads", { title: "Conversation 1" });
    if (epoch !== app.epoch) return;
    app.threads = [thread];
  }
  const active = entry.runs.find((run) => run.id === entry.project.activeRunId);
  preference("active", id);
  if (isWorld() && app.prefs.worldFullscreen === "1") setFullscreen(true);
  showThread(active?.threadId || wanted || app.prefs["thread:" + id]);
  if (active) attempt(() => follow(active));
  await Promise.all([refreshPreview(), list()]);
}

function showThread(id) {
  app.thread = app.threads.find((thread) => thread.id === id) || app.threads[0];
  preference("thread:" + app.project.id, app.thread.id);
  $("threads").replaceChildren(
    ...app.threads.map((thread, index) => new Option(thread.title || "Conversation " + (index + 1), thread.id)),
  );
  $("threads").value = app.thread.id;
  $("prompt").value = app.prefs["draft:" + app.thread.id] || "";
  draw();
  requestAnimationFrame(() => sizeToText($("prompt")));
}

/** Reads the project again: what was said, how its builds ended, and the name a first build gave it. */
async function reload() {
  const epoch = app.epoch;
  const entry = await api(projectPath());
  if (epoch !== app.epoch) return;
  app.project = entry.project;
  app.runs = entry.runs;
  app.threads = entry.threads.filter((thread) => !thread.archivedAt);
  app.thread = app.threads.find((thread) => thread.id === app.thread.id) || app.threads[0];
}

/** Goes home from a World that cannot be shown: its folder is gone, or something in it does not read. */
async function leaveBroken(error) {
  const { name } = app.project;
  leaveProject();
  preference("active", "");
  await list().catch(() => {});
  return Error("“" + name + "” could not be opened. " + error.message);
}

let previewing = 0;
/** Shows the saved World or game. For a World, the parts around where the maker is. */
async function refreshPreview() {
  if (!app.project) return;
  const ticket = ++previewing;
  const epoch = app.epoch;
  const current = () => ticket === previewing && epoch === app.epoch;
  if (isWorld()) {
    const query = app.center ? "?" + new URLSearchParams({ x: app.center[0], y: app.center[1], z: app.center[2] }) : "";
    let world;
    try {
      world = await api(projectPath() + "/world-editor" + query);
    } catch (error) {
      // Without a World on screen there is nothing to press here. The start page has everything.
      if (current() && !app.world && !building()) throw await leaveBroken(error);
      throw error;
    }
    if (!current()) return;
    world.files =
      app.world?.revision === world.revision ? app.world.files : (await api(projectPath() + "/files")).files;
    if (!current()) return;
    world.scriptUrl = world.hasScript
      ? "world-script/" + app.project.id + "?rev=" + encodeURIComponent(world.revision.slice(0, 12))
      : null;
    app.world = world;
  } else {
    const playable =
      app.project.latestRunId ||
      (await api(projectPath() + "/files")).files.some((file) => file.path === "index.html");
    if (!current() || !playable) return;
    const { url } = await api(projectPath() + "/play", {});
    if (!current()) return;
    $("game").src = url;
    $("game").hidden = false;
  }
  draw();
}

let refreshing = null;
let refreshAgain = false;
/** One reload at a time while a build keeps changing things. */
function refreshSoon() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = attempt(refreshPreview).finally(() => {
    refreshing = null;
    if (refreshAgain) {
      refreshAgain = false;
      refreshSoon();
    }
  });
}

function showChat(open) {
  app.chat = open;
  if (open && isWorld()) preference("greeted", "1");
  if (open && document.pointerLockElement) document.exitPointerLock();
  // Focus moves once the panel is on screen.
  cancelAnimationFrame(frame);
  frame = 0;
  paint();
  if (open) {
    sizeToText($("prompt"));
    $("prompt").focus();
  } else $("browserWorld").querySelector("[data-world-viewport] canvas")?.focus({ preventScroll: true });
}

// ─── Building ────────────────────────────────────────────────────────────────

/** Sends one request to B.O.B., or keeps it until an account can build. */
async function request(text, objects = []) {
  const prompt = text.trim();
  if (!prompt || building() || !app.project) return;
  // Whoever asks B.O.B. for something needs no introduction.
  if (isWorld()) preference("greeted", "1");
  if (!app.ai.ready) {
    // The words stay in the message box, where they can still be changed.
    if (isWorld() && !app.chat) showChat(true);
    if ($("prompt").value.trim() !== prompt) fill("prompt", prompt);
    return whenConnected("chat", () => request($("prompt").value || prompt, objects));
  }
  const { project, thread, epoch } = app;
  const { provider, model, effort } = app.ai.selection;
  const here = isWorld() ? app.pinned?.place || surface?.place() : null;
  const place = here && { ...here, objects: objects.length ? objects : here.objects || [] };
  const pinned = app.pinned;
  const turn = { id: "sending", role: "user", content: prompt };
  // What was just moved by hand is part of what B.O.B. starts from.
  const saved = keepHandEdits();
  thread.turns = [...(thread.turns || []), turn];
  app.starting = true;
  app.pinned = null;
  $("prompt").value = "";
  sizeToText($("prompt"));
  draw();
  try {
    await saved;
    const { run } = await api("/local/v1/runs", {
      projectId: project.id,
      threadId: thread.id,
      prompt,
      ...(place ? { place } : {}),
      agent: { provider, model: model === "default" ? null : model, effort: effort || null },
    });
    turn.runId = run.id;
    preference("draft:" + thread.id, "");
    if (epoch === app.epoch) attempt(() => follow(run));
    attempt(list);
  } catch (error) {
    thread.turns = thread.turns.filter((entry) => entry !== turn);
    if (epoch === app.epoch) {
      app.pinned = pinned;
      if (!$("prompt").value) fill("prompt", prompt);
    }
    throw error;
  } finally {
    app.starting = false;
    draw();
  }
}

/** Follows a build to its end, as the website follows its own. */
async function follow(run) {
  following?.abort();
  const controller = new AbortController();
  following = controller;
  const { project, epoch } = app;
  app.run = openStandaloneRun({
    runId: run.id,
    projectId: project.id,
    threadId: run.threadId,
    creationKind: project.creationKind,
    startedAt: run.createdAt,
  });
  draw();
  let seen = 0;
  let ended = false;
  // The stream is picked up again from the last event when it breaks off, for example after this computer slept.
  for (let tries = 0; !ended && tries < 6; tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 400 * tries));
    if (controller.signal.aborted) return;
    try {
      const response = await fetch(app.session.origin + "/local/v1/runs/" + run.id + "/events?after=" + seen, {
        headers: { Authorization: "Bearer " + app.session.token },
        signal: controller.signal,
      });
      if (!response.ok) break;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop();
        for (const block of blocks) {
          const line = block.split("\n").find((entry) => entry.startsWith("data: "));
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.type === "end") {
            ended = true;
            continue;
          }
          if (event.seq > seen) seen = event.seq;
          app.run = followStandaloneRun(app.run, line.slice(6));
          if (event.type === "world" || event.type === "compiled_checkpoint") refreshSoon();
          tries = 0;
        }
        drawSoon();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.warn(error);
    }
  }
  if (epoch !== app.epoch) return;
  await reload();
  const trouble = await refreshPreview().then(() => null, (error) => error);
  if (epoch !== app.epoch) return;
  app.run = closeStandaloneRun(app.run);
  draw();
  attempt(list);
  if (!document.hasFocus()) ask("attention");
  const record = app.runs.find((entry) => entry.id === run.id);
  // In a World the conversation may be closed. A build that failed is worth saying out loud.
  if (record?.status === "failed" && isWorld() && !app.chat)
    say(record.error?.message || "The build stopped before it finished.", {
      tone: "error",
      label: "Open chat",
      action: () => showChat(true),
    });
  if (trouble) throw isWorld() && !app.world ? await leaveBroken(trouble) : trouble;
}

const stopBuild = () => app.run?.status === "running" && api("/local/v1/runs/" + app.run.runId + "/cancel", {});

/** Something happened outside the build this window follows. */
function onOutsideEvent(event) {
  if (event?.type === "settled") attempt(() => settled(event));
  // Saved from an editor, or by an agent in a terminal.
  if (event?.type === "version")
    attempt(async () => {
      if (event.projectId !== app.project?.id) return list();
      if (building() || changing || event.revision === app.world?.revision) return;
      await reload();
      await refreshPreview();
    });
}

/** A build ended, here or in a project that is not open. */
async function settled({ projectId, status }) {
  const hand = handEditsLeft.get(projectId);
  handEditsLeft.delete(projectId);
  if (projectId === app.project?.id) return hand && saveChange({ hand });
  if (hand) {
    changing += 1;
    try {
      const path = projectPath(projectId) + "/world-editor";
      const { revision } = await api(path);
      await api(path, { revision, hand });
    } finally {
      changing -= 1;
    }
  }
  await list();
  const project = app.library.find((entry) => entry.id === projectId);
  if (!project || projectId === app.project?.id || !["completed", "draft", "failed"].includes(status)) return;
  if (!document.hasFocus()) ask("attention");
  const ready = status === "completed";
  say(ready ? project.name + " is ready." : "The build of " + project.name + " stopped before it finished.", {
    tone: ready ? "done" : "error",
    label: "Open",
    action: () => openProject(projectId),
  });
}

// ─── In a World ──────────────────────────────────────────────────────────────

let changing = 0;
let changes = Promise.resolve();
/** Saves one change made by hand. They are saved in the order they were made. */
function saveChange(change) {
  const { epoch } = app;
  changing += 1;
  const job = changes
    .catch(() => {})
    .then(async () => {
      const save = () => api(projectPath() + "/world-editor", { revision: app.world.revision, ...change });
      if (epoch !== app.epoch) return;
      try {
        await save();
      } catch (error) {
        // Something else saved this World a moment ago. The change goes on top of that.
        if (error.code !== "STUDIO_LOCAL_WORLD_CHANGED") throw error;
        await refreshPreview();
        await save();
      }
      await refreshPreview();
    })
    .finally(() => {
      changing -= 1;
    });
  changes = job;
  return job;
}

const worldActions = {
  chat: () => showChat(true),
  compose: (text) => {
    showChat(true);
    fill("prompt", text);
  },
  request: (text, objects) => attempt(() => request(text, objects)),
  pin: (place, picture) => {
    app.pinned = { place, picture };
    showChat(true);
  },
  games: () => toggleLibrary(true),
  newWorld: () => attempt(() => goHome("worlds")),
  openFolder: () => attempt(openFolder),
  exportWeb: () => exportProject(),
  publish: (view) => attempt(() => publish(view)),
  save: saveChange,
  travel: (position) => {
    app.center = [...position];
    // Only a very large World comes in parts.
    if (!app.world?.complete) refreshSoon();
  },
  appearance: (value) => {
    look = value;
    preference("appearance", JSON.stringify(value));
    draw();
  },
  sky: (value) => {
    preference("sky", value);
    draw();
  },
  greeted: () => {
    preference("greeted", "1");
    draw();
  },
  settings: () => openSettings(),
  stop: () => attempt(stopBuild),
  quit: () => attempt(leave),
  error: (message) => fail(new Error(message)),
};

// ─── Files ───────────────────────────────────────────────────────────────────

const openFolder = () => api(projectPath() + "/reveal", {});
/** Opens one of Grotto's own pages in the browser. */
const openPage = (page) => host("open", { page: page === "cloud" ? app.kind : page });
async function exportProject() {
  const { directory } = await api(projectPath() + "/export", {});
  return directory;
}

// ─── Publishing ──────────────────────────────────────────────────────────────

let publisher = null;
/** Opens the sheet for the project on screen. `view` is a picture of its World for the cover. */
async function publish(view = null) {
  const { id, name } = app.project;
  const { listing } = await host("listing", { project: id });
  publisher ||= mountPublish($("publishSheet"), {
    async publish(project, details, options) {
      app.uploading = app.library.find((item) => item.id === project)?.name || name;
      draw();
      try {
        // What was moved by hand a moment ago belongs to the upload too.
        if (project === app.project?.id) await keepHandEdits();
        return await upload({ project, ...details }, options);
      } finally {
        app.uploading = null;
        draw();
      }
    },
    openListing: (project) => attempt(() => host("open-listing", { project })),
  });
  publisher.open({ project: id, name, view, listing });
}

// ─── Your projects ───────────────────────────────────────────────────────────

const AGES = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];
const ago = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function age(date) {
  const seconds = (Date.now() - Date.parse(date)) / 1000;
  const [unit, size] = AGES.find(([, length]) => seconds >= length) || [];
  return unit ? ago.format(-Math.floor(seconds / size), unit) : "just now";
}

function libraryRow({ icon, title, detail, current = false, open }) {
  const row = document.createElement("button");
  row.type = "button";
  if (current) row.setAttribute("aria-current", "true");
  row.innerHTML = '<svg><use></use></svg><span class="grow"><span class="title"></span><span class="detail"></span></span>';
  row.querySelector("use").setAttribute("href", icon);
  row.querySelector(".title").textContent = title;
  row.querySelector(".detail").textContent = detail;
  row.addEventListener("click", () => attempt(open));
  return row;
}

function drawLibrary() {
  const query = $("librarySearch").value.trim().toLowerCase();
  const found = app.library.filter((project) => project.name.toLowerCase().includes(query));
  const rows = found.map((project) =>
    libraryRow({
      icon: project.creationKind === "worlds" ? "#i-world" : "#i-game",
      title: project.name,
      detail: kindOf(project) + " · " + (project.activeRunId ? "building now" : age(project.updatedAt)),
      current: project.id === app.project?.id,
      open: () => (project.id === app.project?.id ? toggleLibrary(false) : openProject(project.id)),
    }),
  );
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "library-empty";
    empty.textContent = query ? "Nothing here is called that." : "Everything you make shows up here.";
    rows.push(empty);
  }
  $("projects").replaceChildren(...rows);
  const { history } = app.session;
  $("previous").hidden = !history.length || Boolean(query);
  $("history").replaceChildren(
    ...history.map((item) =>
      libraryRow({
        icon: "#i-chat",
        title: item.title,
        detail: "Chat with Codex",
        open: async () => {
          const result = await host("resume-previous", { id: item.id });
          app.session.history = history.filter((entry) => entry.id !== item.id);
          if (result.draft) app.prefs["draft:" + result.thread] = result.draft;
          await openProject(result.project, result.thread);
        },
      }),
    ),
  );
}

function toggleLibrary(open) {
  const panel = $("library");
  if (panel.classList.contains("open") === open) return;
  if (open && document.pointerLockElement) document.exitPointerLock();
  panel.classList.toggle("open", open);
  panel.inert = !open;
  $("libraryBackdrop").hidden = !open;
  $("libraryToggle").setAttribute("aria-expanded", String(open));
  if (open) {
    $("librarySearch").value = "";
    attempt(list);
    $("librarySearch").focus();
  } else if (!isWorld()) $("libraryToggle").focus();
}

// ─── Settings ────────────────────────────────────────────────────────────────

let settingsTab = null;
let settingsReturn = null;
let removing = false;
function openSettings(tab = "general") {
  if (document.pointerLockElement) document.exitPointerLock();
  if (!settingsTab) settingsReturn = document.activeElement;
  toggleLibrary(false);
  removing = false;
  $("settingsExportNote").textContent = "Saves a copy that plays in any browser.";
  $("claudeNote").textContent = "";
  $("settingsProjectName").value = app.project?.name || "";
  showSettings(tab);
  $("settingsBackdrop").hidden = false;
  $("tab-" + tab).focus();
}
function showSettings(tab) {
  settingsTab = tab;
  for (const button of document.querySelectorAll("[data-settings-tab]")) {
    const selected = button.dataset.settingsTab === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  for (const pane of document.querySelectorAll("[data-settings-pane]"))
    pane.hidden = pane.dataset.settingsPane !== tab;
  document.querySelector(".settings-content").scrollTop = 0;
  draw();
}
function closeSettings() {
  if (!settingsTab) return;
  settingsTab = null;
  $("settingsBackdrop").hidden = true;
  draw();
  if (isWorld() && !app.chat) showChat(false);
  else settingsReturn?.focus?.();
}

let update = null;
function paintSettings() {
  const { project, prefs, session } = app;
  $("settingsProjectSection").hidden = !project;
  if (project) $("settingsProjectFolder").textContent = $("settingsProjectFolder").title = project.folder;
  $("settingsRemoveProject").textContent = removing ? "Yes, remove it" : "Remove";
  $("settingsRemoveProject").toggleAttribute("data-armed", removing);
  $("settingsRemoveProject").disabled = $("settingsExportProject").disabled = building();
  $("settingsWorkspaceRoot").textContent = $("settingsWorkspaceRoot").title = session.root;
  $("settingsToggleFullscreen").textContent = isFullscreen() ? "Exit fullscreen" : "Enter fullscreen";
  $("prefWorldFullscreen").checked = prefs.worldFullscreen === "1";
  $("settingsVersion").textContent = "Grotto Studio Local " + session.version;
  $("prefUpdates").checked = prefs.updates !== "0";
  $("settingsUpdate").textContent = update?.available ? "Get the update" : "Check for updates";
  $("settingsUpdateNote").textContent = update?.note || "";
  $("settingsSky").value = SKIES.includes(prefs.sky) ? prefs.sky : "auto";
  const percent = Math.round(volume() * 100);
  $("settingsAudioVolume").value = String(percent);
  $("settingsAudioVolumeLabel").textContent = percent ? percent + "%" : "Off";
  $("prefFootsteps").checked = prefs.footsteps !== "0";
  $("claudeConnect").disabled = !project;
  if (!$("claudeNote").textContent)
    $("claudeNote").textContent = project
      ? "Claude Code uses your own Claude sign-in. Open it in this project’s folder and allow the “grotto” tools."
      : "Open a project first. Claude Code then works in its folder, with your own Claude sign-in.";
}

/** Asks for the newest version: once a day by itself, or now when the maker presses the button. */
async function checkForUpdate(now) {
  if (now) {
    update = { note: "Checking…" };
    draw();
  }
  try {
    const { latest, available } = await host("update", { now });
    update = available
      ? { available, note: "Version " + latest + " is ready to download." }
      : { note: latest && now ? "You have the newest version." : "" };
  } catch (error) {
    update = { note: now ? error.message : "" };
  }
  $("update").hidden = !update.available;
  draw();
}

// ─── Buttons and keys ────────────────────────────────────────────────────────

on("home", "click", () => goHome());
on("headerNew", "click", () => goHome());
on("new", "click", () => goHome());
on("libraryToggle", "click", () => toggleLibrary(!$("library").classList.contains("open")));
on("closeLibrary", "click", () => toggleLibrary(false));
on("libraryBackdrop", "click", () => toggleLibrary(false));
on("librarySearch", "input", drawLibrary);
on("libraryOpenFolder", "click", () => ask("folder"));
on("openFolder", "click", () => ask("folder"));
on("libraryCloud", "click", () => openPage("cloud"));
on("files", "click", openFolder);
on("exportBtn", "click", async () => {
  $("exportBtn").disabled = true;
  try {
    say("Exported to " + (await exportProject()), { tone: "done" });
  } finally {
    $("exportBtn").disabled = false;
  }
});
on("publishBtn", "click", () => publish());
on("update", "click", () => openPage("download"));
on("headerFullscreen", "click", toggleFullscreen);
on("headerSettings", "click", () => openSettings());
on("headerQuit", "click", leave);
on("leaveAnyway", "click", stopAndLeave);
on("leaveStay", "click", () => $("leave").close());
on("leave", "close", () => ask("stay"));
on("dismiss", "click", hush);
on("noticeAction", "click", () => {
  hush();
  return noticeWork?.();
});

on("startForm", "submit", (event) => {
  event.preventDefault();
  return start();
});
on("startEmpty", "click", startEmpty);
on("chatForm", "submit", (event) => {
  event.preventDefault();
  return request($("prompt").value);
});
on("idea", "input", () => {
  sizeToText($("idea"));
  preference("draft:new", $("idea").value);
  $("start").disabled = !$("idea").value.trim() || app.starting;
});
on("prompt", "input", () => {
  sizeToText($("prompt"));
  if (app.thread) preference("draft:" + app.thread.id, $("prompt").value);
  $("send").disabled = !$("prompt").value.trim();
});
for (const [field, form] of [["idea", "startForm"], ["prompt", "chatForm"]])
  $(field).addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    $(form).requestSubmit();
  });
for (const button of document.querySelectorAll("[data-stop-waiting]"))
  button.addEventListener("click", () => {
    app.waiting = null;
    draw();
  });
on("stop", "click", stopBuild);
on("unpin", "click", () => {
  app.pinned = null;
  draw();
});
on("closeChat", "click", () => showChat(false));
on("refresh", "click", refreshPreview);
on("threads", "change", () => showThread($("threads").value));
on("newThread", "click", async () => {
  const { thread } = await api(projectPath() + "/threads", { title: "Conversation " + (app.threads.length + 1) });
  app.threads = [...app.threads, thread];
  showThread(thread.id);
  $("prompt").focus();
});

on("closeSettings", "click", closeSettings);
on("settingsBackdrop", "pointerdown", (event) => {
  if (event.target === $("settingsBackdrop")) closeSettings();
});
const tabs = [...document.querySelectorAll("[data-settings-tab]")];
for (const [index, button] of tabs.entries()) {
  button.addEventListener("click", () => showSettings(button.dataset.settingsTab));
  button.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length];
    showSettings(next.dataset.settingsTab);
    next.focus();
  });
}
on("settingsRenameForm", "submit", async (event) => {
  event.preventDefault();
  const name = $("settingsProjectName").value.trim();
  if (!name || !app.project) return;
  app.project = (await api(projectPath(), { name }, { method: "PATCH" })).project;
  say("Renamed to " + app.project.name, { tone: "done" });
  await list();
});
on("settingsRevealProject", "click", openFolder);
on("settingsExportProject", "click", async () => {
  $("settingsExportNote").textContent = "Exporting…";
  try {
    $("settingsExportNote").textContent = "Exported to " + (await exportProject());
  } catch (error) {
    $("settingsExportNote").textContent = error.message;
  }
});
on("settingsRemoveProject", "click", async () => {
  if (!removing) {
    removing = true;
    draw();
    return;
  }
  const { name } = app.project;
  await api(projectPath(), undefined, { method: "DELETE" });
  closeSettings();
  await goHome();
  say(name + " is no longer in Studio. Its folder is still on this " + DEVICE + ".", { tone: "done" });
});
on("settingsOpenWorkspace", "click", () => api("/local/v1/workspace/reveal", {}));
on("settingsToggleFullscreen", "click", toggleFullscreen);
on("prefWorldFullscreen", "change", () =>
  preference("worldFullscreen", $("prefWorldFullscreen").checked ? "1" : "0"),
);
on("prefUpdates", "change", () => preference("updates", $("prefUpdates").checked ? "1" : "0"));
on("settingsUpdate", "click", () =>
  update?.available ? openPage("download") : checkForUpdate(true),
);
for (const button of document.querySelectorAll("[data-open]"))
  button.addEventListener("click", () => attempt(() => openPage(button.dataset.open)));
on("claudeConnect", "click", async () => {
  await host("claude-tools", { projectId: app.project.id });
  $("claudeNote").textContent = "Added. Open Claude Code in the folder that just opened and allow the “grotto” tools.";
  await openFolder();
});
on("settingsSky", "change", () => worldActions.sky($("settingsSky").value));
on("settingsAudioVolume", "input", () => {
  preference("audioVolume", String(Number($("settingsAudioVolume").value) / 100));
  draw();
});
on("prefFootsteps", "change", () => {
  preference("footsteps", $("prefFootsteps").checked ? "1" : "0");
  draw();
});

const typing = (target) => target.closest?.("input,textarea,select,[contenteditable]");
// The browser's own menu (Back, Reload, Print) has no place here. In text it holds Copy and Paste.
document.addEventListener("contextmenu", (event) => {
  if (!typing(event.target) && !String(getSelection())) event.preventDefault();
});
const inMenu = (target) => target.closest?.('[role="menu"],[data-radix-popper-content-wrapper]');
document.addEventListener("keydown", (event) => {
  if (event.isComposing || document.querySelector("dialog[open]")) return;
  const mod = (mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey;
  const shortcut = mod && {
    ",": () => (settingsTab ? closeSettings() : openSettings()),
    k: () => toggleLibrary(!$("library").classList.contains("open")),
    n: () => attempt(goHome),
  }[event.key.toLowerCase()];
  if (shortcut) {
    event.preventDefault();
    shortcut();
    return;
  }
  if (event.key === "F11" || (event.key === "Enter" && event.altKey)) {
    event.preventDefault();
    toggleFullscreen();
    return;
  }
  if (event.key === "Escape") {
    if (event.defaultPrevented || inMenu(event.target)) return;
    // The topmost thing closes first. Fullscreen is last.
    const close = settingsTab
      ? closeSettings
      : $("library").classList.contains("open")
        ? () => toggleLibrary(false)
        : isWorld() && app.chat
          ? () => showChat(false)
          : isFullscreen() && !document.pointerLockElement
            ? () => setFullscreen(false)
            : null;
    if (close) {
      event.preventDefault();
      close();
    }
    return;
  }
  if (event.defaultPrevented || !isWorld() || app.chat || settingsTab || $("library").classList.contains("open"))
    return;
  if ((event.key === "Tab" || event.key === "/") && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
    if (typing(event.target) || (event.target.tagName !== "CANVAS" && event.target.closest("button,a,[role=radio]")))
      return;
    event.preventDefault();
    showChat(true);
  }
});
// Keeps the keyboard inside Settings while it is open.
$("settingsModal").addEventListener("keydown", (event) => {
  if (event.key !== "Tab") return;
  const stops = [...$("settingsModal").querySelectorAll("button,input,select,[tabindex]")].filter(
    (element) => !element.disabled && element.tabIndex >= 0 && element.offsetParent,
  );
  const edge = event.shiftKey ? stops[0] : stops.at(-1);
  if (document.activeElement !== edge) return;
  event.preventDefault();
  (event.shiftKey ? stops.at(-1) : stops[0]).focus();
});

onFullscreen(() => {
  const full = isFullscreen();
  const label = full ? "Exit fullscreen" : "Fullscreen";
  $("fullscreenIcon").setAttribute("href", full ? "#i-shrink" : "#i-expand");
  $("headerFullscreen").setAttribute("aria-label", label);
  $("headerFullscreen").title = label + " (F11)";
  $("headerQuit").hidden = !full;
  draw();
});

// ─── From the window ─────────────────────────────────────────────────────────

/** Closes Studio. That would stop whatever is building, so it asks first. */
async function leave() {
  const { projects } = await api("/local/v1/projects").catch(() => ({ projects: [] }));
  const names = projects.filter((project) => project.activeRunId).map((project) => project.name);
  const builds = names.length || app.starting;
  if (!builds && !app.uploading) return keepHandEdits().finally(quit);
  if (document.pointerLockElement) document.exitPointerLock();
  publisher?.dismiss();
  const list = new Intl.ListFormat("en").format(names.map((name) => "“" + name + "”"));
  $("leaveTitle").textContent = builds ? "B.O.B. is still building" : "The upload is not finished";
  $("leaveStay").textContent = builds ? "Keep building" : "Keep uploading";
  $("leaveText").textContent = builds
    ? "Closing Studio stops the build" +
      (names.length > 1 ? "s of " + list : names.length ? " of " + list : "") +
      ". What is made so far stays in the project’s folder." +
      (app.uploading ? " It also stops the upload of “" + app.uploading + "”." : "")
    : "Closing Studio stops the upload of “" + app.uploading + "”. You can publish it again later.";
  if (!$("leave").open) $("leave").showModal();
}
window.addEventListener("studio-closing", () => attempt(leave));
// The window is already gone. It waits a moment for this.
window.addEventListener("studio-saving", () => keepHandEdits().finally(quit));

/** Stops the builds, saves what was moved by hand while they ran, and closes. */
async function stopAndLeave() {
  $("leaveAnyway").disabled = true;
  try {
    await keepHandEdits();
    if (!handEditsLeft.size) return;
    const { projects } = await api("/local/v1/projects");
    const builds = projects.filter((project) => project.activeRunId && handEditsLeft.has(project.id));
    await Promise.all(builds.map((project) => api("/local/v1/runs/" + project.activeRunId + "/cancel", {})));
    const until = Date.now() + 6000;
    while ((handEditsLeft.size || changing) && Date.now() < until) await new Promise((done) => setTimeout(done, 100));
  } finally {
    quit();
  }
}

/** Someone asked for Worlds from outside: the last one they were in, or the way to a first one. */
async function enterWorlds() {
  if (isWorld()) return;
  const world =
    app.library.find((project) => project.id === app.prefs.active && project.creationKind === "worlds") ||
    app.library.find((project) => project.creationKind === "worlds");
  if (world) await openProject(world.id);
  else await goHome("worlds");
}
window.addEventListener("studio-open-worlds", () => app.session && attempt(enterWorlds));
let asked = null;
async function openChosenFolder(folder, trusted = false) {
  const { id, trust } = await host("open-folder", { folder, trusted });
  if (id) return openProject(id);
  asked = trust.folder;
  $("trustText").textContent =
    "“" + trust.name + "” has code of its own. It runs with the same access to this computer as Studio.";
  $("trust").showModal();
}
on("trustCancel", "click", () => $("trust").close());
on("trustOpen", "click", () => {
  $("trust").close();
  return openChosenFolder(asked, true);
});
window.addEventListener("studio-folder", (event) => attempt(() => openChosenFolder(event.detail)));

async function init() {
  app.session = await host("session");
  app.prefs = app.session.preferences;
  if (app.prefs.kind === "studio") app.kind = "studio";
  Object.assign($("welcome").style, studioChatCanvasStyle);
  for (const key of document.querySelectorAll("[data-mod]")) key.textContent = mac ? "⌘" : "Ctrl";
  $("headerFullscreen").title = "Fullscreen (F11)";
  $("headerSettings").title = "Settings (" + (mac ? "⌘" : "Ctrl+") + ",)";
  setStudioLocalGateway({ origin: app.session.origin, token: app.session.token });
  agents = mountAgents({
    slots: {
      welcomePicker: $("welcomePicker"),
      welcomeConnect: $("welcomeConnect"),
      chatPicker: $("chatPicker"),
      chatConnect: $("chatConnect"),
      settings: $("settingsAi"),
    },
    saved: { provider: app.prefs.provider, model: app.prefs.model, effort: app.prefs.effort },
    remembered: (app.prefs.accounts || "").split(",").filter(Boolean),
    onChange: onAccounts,
    onSelect: ({ provider, model, effort }) => {
      preference("provider", provider);
      preference("model", model);
      preference("effort", effort);
    },
    onRemember: (accounts) => preference("accounts", accounts.join(",")),
    onConnected: (name) => {
      if (!app.waiting) say(name + " is connected.", { tone: "done" });
    },
    onEvent: onOutsideEvent,
    onManage: () => openSettings("ai"),
  });
  $("idea").value = app.prefs["draft:new"] || "";
  await list();
  // From here on the window can be answered: a chosen folder, Worlds opened from outside, closing.
  ask("ready");
  if (app.session.entry === "worlds") await enterWorlds();
  else if (app.library.some((project) => project.id === app.prefs.active)) await openProject(app.prefs.active);
  else {
    draw();
    requestAnimationFrame(() => {
      sizeToText($("idea"));
      $("idea").focus();
    });
  }
  if (app.prefs.updates !== "0") attempt(() => checkForUpdate(false));
}
attempt(init);
