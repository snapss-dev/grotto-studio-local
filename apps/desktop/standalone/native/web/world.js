import { mountWorld, defaultAppearance } from "./surface.js";

export function viewport(element, actions) {
  let surface,
    state,
    sky = "auto",
    audioVolume = 0.7,
    footstepsEnabled = true,
    authoringMode = "play",
    appearance = defaultAppearance;
  function render() {
    if (surface && state)
      surface.show({ ...state, sky, audioVolume, footstepsEnabled, appearance, authoringMode });
  }
  function edit(kind, view) {
    const [px, py, pz] = view.standingPosition || view.position;
    const aim = view.lookPoint || view.target;
    const dx = aim[0] - px,
      dz = aim[2] - pz,
      distance = Math.hypot(dx, dz);
    const x = px + (distance ? dx / distance : 0) * 7,
      z = pz + (distance ? dz / distance : -1) * 7;
    const ground = Math.abs(aim[1] - py) < 10 ? aim[1] : py,
      key = crypto.randomUUID().slice(0, 8);
    if (kind === "weather") {
      const choices = ["clear", "rain", "snowstorm", "autumn-wind", "foggy-mist"];
      return {
        weather:
          choices[(choices.indexOf(state.data.overlay?.weather || "clear") + 1) % choices.length],
      };
    }
    if (kind === "pad")
      return {
        terrainEdits: [
          {
            id: "pad-" + key,
            position: [x, z],
            mode: "flatten",
            shape: { kind: "circle", radius: 6 },
            height: ground,
            feather: 3,
            vegetation: 0,
          },
        ],
      };
    return {
      upsert: [
        {
          id: "beacon-" + key,
          kind: "cylinder",
          name: "Trail beacon",
          position: [x, ground + 2, z],
          scale: [1, 4, 1],
          color: "#bdf49b",
          emissive: "#8bff7a",
          emissiveIntensity: 1.4,
        },
      ],
    };
  }
  const handlers = {
    ...actions,
    edit: (kind, pose) => actions.edit(edit(kind, pose)),
    sky: (value) => {
      sky = value;
      actions.save("sky", value);
      actions.onSkyChange?.(value);
      render();
    },
    appearance: (value) => {
      appearance = value;
      actions.save("appearance", JSON.stringify(value));
      render();
    },
    authoringMode: (mode) => {
      authoringMode = mode;
      actions.save("authoringMode", mode);
      render();
    },
  };
  return {
    restore(prefs) {
      if (["auto", "stylized", "realistic"].includes(prefs.sky)) sky = prefs.sky;
      if (["play", "edit", "model"].includes(prefs.authoringMode))
        authoringMode = prefs.authoringMode;
      const savedVol = Number(prefs.audioVolume);
      if (Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1) audioVolume = savedVol;
      if (prefs.footsteps === "0") footstepsEnabled = false;
      else if (prefs.footsteps === "1") footstepsEnabled = true;
      try {
        const saved = JSON.parse(prefs.appearance);
        if (saved?.colorId && saved.hat) appearance = saved;
      } catch {}
    },
    getSky() {
      return sky;
    },
    setSky(value) {
      if (!["auto", "stylized", "realistic"].includes(value)) return;
      sky = value;
      render();
    },
    getAudio() {
      return { volume: audioVolume, footstepsEnabled };
    },
    setAudio({ volume, footstepsEnabled: steps }) {
      if (typeof volume === "number" && Number.isFinite(volume)) {
        audioVolume = Math.max(0, Math.min(1, volume));
      }
      if (typeof steps === "boolean") footstepsEnabled = steps;
      render();
    },
    show(project, thread, data, chat, busy, activity = null) {
      surface ||= mountWorld(
        element,
        document.getElementById("wardrobeButtons"),
        document.getElementById("wardrobeDrawer"),
        handlers,
      );
      state = { project, thread, data, chat, busy, activity };
      render();
    },
    ui(chat, busy, activity = state?.activity ?? null) {
      if (state && (state.chat !== chat || state.busy !== busy || state.activity !== activity)) {
        state = { ...state, chat, busy, activity };
        render();
      }
    },
    suspend() {
      surface?.close();
      surface = null;
      state = null;
    },
  };
}
