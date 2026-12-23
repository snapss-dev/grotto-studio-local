"use strict";
// Uploads a project to The Grotto as a private draft. The page names the project and fills in the sheet. This program
// packs it, asks for the maker's approval in their browser, and uploads. The permit that gives never leaves the
// runtime's publishing code: a World's own script runs in the page and must find nothing there.
const fs = require("node:fs");
const path = require("node:path");

const PROJECT = /^lp[a-z0-9]{32}$/;
const COVER = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
/** Progress comes with every piece of a file. The page needs it a few times a second. */
const PROGRESS_MS = 100;
/** The errors whose words are meant for the maker: this program's own and the runtime's. */
const TOLD = new Set(["PublishError", "PlayError", "StoreError"]);

const told = (code, message) => Object.assign(new Error(message), { name: "PublishError", code });

function coverBytes(cover) {
  if (cover == null) return null;
  const [, encoded] = COVER.exec(cover) || [];
  if (!encoded) throw told("LISTING_INVALID", "Choose a PNG, JPG or WebP picture for the cover.");
  return Buffer.from(encoded, "base64");
}

/** What the page is told about an upload that stopped. */
function failure(error) {
  if (error.code === "ENOSPC") error = told("DISK_FULL", "This disk is full. Packing a game needs about twice its size for a moment.");
  if (!TOLD.has(error.name)) error = told("FAILED", "Studio could not upload this project. Try again.");
  return { code: error.code, message: error.message, missing: error.missing || [], hasListing: Boolean(error.url) };
}

/** Lets through every new step, and the bytes of an upload only now and then. */
function calm(onProgress) {
  let at = 0;
  return (progress) => {
    const moving = progress.phase === "uploading" && progress.sent > 0 && progress.sent < progress.total;
    if (moving && Date.now() - at < PROGRESS_MS) return;
    at = Date.now();
    onProgress(progress);
  };
}

/**
 * `memory` remembers each project's listing: { get(key), put(key, value) }. `scratch` is a folder of this program's own,
 * empty between uploads. `site` is The Grotto unless a test brings its own.
 */
function openPublisher({ store, manager, runtime, memory, scratch, openPage, site }) {
  const { exportForWeb, zipFolder, publishProject } = runtime;
  let current = null;
  const known = (id) => {
    if (!PROJECT.test(id)) throw told("UNKNOWN_PROJECT", "Studio does not know that project.");
    return store.getProject(id);
  };
  const recall = (id) => JSON.parse(memory.get("listing:" + id) || "null");
  const empty = () => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  // Studio may have been closed in the middle of an upload.
  empty();

  async function pack(project, signal) {
    const directory = path.join(scratch, "game");
    fs.mkdirSync(directory, { recursive: true });
    await exportForWeb({ store, project, directory, signal });
    signal.throwIfAborted();
    const zipPath = path.join(scratch, "game.zip");
    await zipFolder(directory, zipPath);
    return zipPath;
  }

  async function upload({ project: id, title, description, genre, cover }, { signal, onProgress }) {
    const project = known(id);
    if (manager.activeForProject(id)) throw told("BUSY", "Wait until the build is finished, then publish.");
    const listing = { title, description, genre, cover: coverBytes(cover) };
    const remember = (sent) => memory.put("listing:" + id, JSON.stringify({ title, description, genre, ...sent }));
    try {
      onProgress({ phase: "preparing" });
      // Players read the listing's title while the game loads.
      const zipPath = await pack({ ...project, name: title }, signal);
      const sent = await publishProject({ project: { id }, zipPath, listing, openPage, signal, onProgress: calm(onProgress), ...(site && { site }) });
      remember({ title: sent.title, url: sent.url });
      if (sent.created) await openPage(sent.url);
      return { created: sent.created, draft: sent.draft, title: sent.title };
    } catch (error) {
      // The site made the listing but could not open the game in it. The next upload goes to the same listing.
      if (error.url) remember({ url: error.url });
      throw error;
    } finally {
      empty();
    }
  }

  return {
    failure,
    /** What was sent for a project the last time, or null. */
    listing({ project }) {
      known(project);
      const { title, description, genre } = recall(project) || {};
      return { listing: title ? { title, description, genre } : null };
    },
    async openListing({ project }) {
      known(project);
      const { url } = recall(project) || {};
      if (!url) throw told("NO_LISTING", "This project is not on The Grotto yet.");
      if (!(await openPage(url))) throw told("BROWSER_CLOSED", "Your browser did not open. Go to " + url);
      return { opened: true };
    },
    /** One upload at a time. A canceled one is waited for until it has cleaned up. */
    async publish(input, options) {
      if (current && !current.signal.aborted) throw told("BUSY", "Another upload is running. Wait until it is done.");
      const before = current?.done;
      const done = Promise.resolve(before).catch(() => {}).then(() => upload(input, options));
      current = { signal: options.signal, done };
      try {
        return await done;
      } finally {
        if (current.done === done) current = null;
      }
    },
    settled: () => Promise.resolve(current?.done).catch(() => {}),
  };
}

module.exports = { openPublisher };
