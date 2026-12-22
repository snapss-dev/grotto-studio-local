// The app's own window: fullscreen, closing, choosing a folder.
//
// The window listens only to this page. Each request carries the page's own
// address, which a game's frame never learns. What it answers arrives as events:
// studio-fullscreen, studio-folder, studio-open-worlds, studio-closing, studio-saving.
const listeners = new Set();
let fullscreen = false;

export const ask = (action) => window.ipc?.postMessage(action + " " + location.pathname);
export const isFullscreen = () => fullscreen;

const state = () => ({
  fullscreen,
  simpleFullscreen: false,
  htmlFullscreen: Boolean(document.fullscreenElement),
});

function changed(next) {
  if (next === fullscreen) return;
  fullscreen = next;
  for (const listener of [...listeners]) listener(state());
}

export function onFullscreen(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setFullscreen(next) {
  if (window.ipc) {
    ask(next ? "fullscreen-on" : "fullscreen-off");
    changed(next);
  } else if (next) document.documentElement.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
export const toggleFullscreen = () => setFullscreen(!fullscreen);

export function quit() {
  if (window.ipc) ask("quit");
  else window.close();
}

let busy = false;
/** While something is building, closing the window asks this page first (studio-closing). */
export function setBusy(next) {
  if (next === busy) return;
  busy = next;
  ask(busy ? "busy-on" : "busy-off");
}

window.addEventListener("studio-fullscreen", (event) => changed(Boolean(event.detail?.fullscreen)));
document.addEventListener("fullscreenchange", () => {
  if (!window.ipc) changed(Boolean(document.fullscreenElement));
});

// What the World's own fullscreen button calls. Fullscreen here is the whole
// window, so the chat and the menus stay within reach.
window.grottoStudioWindow = {
  wholeWindow: true,
  getFullScreenState: async () => state(),
  exitFullScreen: async () => {
    setFullscreen(false);
    return state();
  },
  toggleFullScreen: async () => {
    toggleFullscreen();
    return state();
  },
  onFullScreenChange: onFullscreen,
};
