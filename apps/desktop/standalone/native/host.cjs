"use strict";
// The program behind the window. It serves the window's page, keeps what the
// page remembers, and starts Grotto's local runtime, which does the building.
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { openLibrary } = require("./library.cjs");
const { externalTools } = require("./claude-tools.cjs");
const { openPublisher } = require("./publish.cjs");
const { releaseCheck } = require("./release.cjs");

const SITE = "https://www.enterthegrotto.xyz";
const REPOSITORY = "https://github.com/snapss-dev/grotto-studio-local";
/** The pages Studio opens in the browser. The window names one and never sends an address. */
const PAGES = {
  guide: SITE + "/studio/local",
  download: SITE + "/studio/local#download",
  problem: SITE + "/help",
  source: REPOSITORY,
  worlds: SITE + "/worlds/app",
  studio: SITE + "/studio/app",
};
const FONT = "font/woff";
const PNG = "image/png";
const SVG = "image/svg+xml";
const SCRIPT = "text/javascript";
const ASSETS = {
  "studio.css": ["web/studio.css", "text/css"],
  "studio.js": ["web/studio.js", SCRIPT],
  "window.js": ["web/window.js", SCRIPT],
  "surface.js": ["runtime/viewport/surface.js", SCRIPT],
  "surface.css": ["runtime/viewport/surface.css", "text/css"],
  "grotto.png": ["runtime/viewport/grotto.png", PNG],
  "openai.svg": ["runtime/viewport/openai.svg", SVG],
  "google.svg": ["runtime/viewport/google.svg", SVG],
  "GeistVF.woff": ["runtime/viewport/GeistVF.woff", FONT],
  "Rubik-Regular.woff": ["runtime/viewport/Rubik-Regular.woff", FONT],
  "Rubik-SemiBold.woff": ["runtime/viewport/Rubik-SemiBold.woff", FONT],
  "Rubik-ExtraBold.woff": ["runtime/viewport/Rubik-ExtraBold.woff", FONT],
};
// The World engine asks for its own files at this fixed address.
const ENGINE = {
  "/engine/v2/grotto_wasm.js": ["runtime/viewport/grotto_wasm.js", SCRIPT],
  "/engine/v2/grotto_wasm_bg.wasm": ["runtime/viewport/grotto_wasm_bg.wasm", "application/wasm"],
};
const BODY_LIMIT = 256_000;
/** Publishing brings a cover of up to 10 MB, as text. */
const COVER_BODY_LIMIT = 14_500_000;
/** How long closing Studio waits for a canceled upload to delete what it packed. The next start does it otherwise. */
const TIDY_MS = 1000;
// Long enough for the page to be on screen before the compiler takes over.
const WARM_AFTER_MS = 2500;

async function readBody(req, limit = BODY_LIMIT) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw Error("The request is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

/**
 * Starts Studio and answers with the address of its page.
 * `drivers`, `openPage`, `releaseUrl` and `site` stand in for real accounts, the browser and the website in tests.
 */
async function start({ resources = __dirname, data, root, drivers, openPage, releaseUrl, site } = {}) {
  const harness = path.join(resources, "runtime/services/studio-local/src");
  const { startGateway } = require(path.join(harness, "gateway"));
  const { createAgentRegistry } = require(path.join(harness, "agents"));
  const { hasCustomWorldCode } = require(path.join(harness, "gateway/world-editor"));
  const { readTree } = require(path.join(harness, "workspace/tree"));
  const { exportForWeb, zipFolder } = require(path.join(harness, "tools/player-export"));
  const { publishProject } = require(path.join(harness, "publish"));
  openPage ||= require(path.join(harness, "setup")).openInBrowser;
  const { version } = JSON.parse(fs.readFileSync(path.join(resources, "version.json"), "utf8"));
  fs.mkdirSync(data, { recursive: true });

  const base = "/studio/" + crypto.randomBytes(32).toString("hex") + "/";
  let gateway, library, external, publisher, checkRelease, origin, warming;

  /** A World's own code runs in Studio's page and can do what Studio can, so a World from outside is asked about once. */
  function openProjectFolder(folder, trusted) {
    const directory = fs.realpathSync(folder);
    const known = gateway.store
      .listProjects({ includeDeleted: true })
      .find((item) => item.directory === directory);
    // A project that was removed comes back with its conversations.
    if (known) return { id: (known.deletedAt ? gateway.store.restoreProject(known.id) : known).id };
    const name = path.basename(directory);
    const world = fs.existsSync(path.join(directory, "world/world.json"));
    if (world && !trusted && hasCustomWorldCode(readTree(directory).files)) return { trust: { name, folder } };
    const { id } = gateway.store.createProject({
      name,
      existingDirectory: directory,
      creationKind: world ? "worlds" : "studio",
    });
    return { id };
  }

  /** What the page can ask for, beside the local runtime's own API. */
  const actions = {
    preferences: (input) => library.save(input),
    update: ({ now }) => checkRelease(now === true),
    "resume-previous": ({ id }) => library.resume(id),
    "open-folder": ({ folder, trusted }) => openProjectFolder(folder, trusted === true),
    "claude-tools": ({ projectId }) => external.connect(projectId),
    listing: (input) => publisher.listing(input),
    "open-listing": (input) => publisher.openListing(input),
    async open({ page }) {
      if (!Object.hasOwn(PAGES, page)) throw Error("Studio does not know that page.");
      if (!(await openPage(PAGES[page]))) throw Error("Your browser did not open. Go to " + PAGES[page]);
      return { opened: true };
    },
  };

  function session() {
    // The first build needs the compiler. Loading it now keeps that build from waiting.
    warming ||= setTimeout(() => gateway.warm(), WARM_AFTER_MS).unref();
    return {
      origin: gateway.origin,
      token: gateway.token,
      root: gateway.root,
      version,
      preferences: library.preferences(),
      history: library.history(),
      entry: process.env.GROTTO_CLIENT_ENTRY,
    };
  }

  function page(res) {
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'none'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        // A World's own pictures come from the local runtime.
        "img-src 'self' data: blob: " + gateway.origin,
        "font-src 'self'",
        "connect-src 'self' data: blob: " + gateway.origin,
        "frame-src http://*.localhost:" + gateway.playPort,
        "frame-ancestors 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "object-src 'none'",
      ].join("; "),
    );
    file(res, ["web/index.html", "text/html; charset=utf-8"]);
  }
  function file(res, [name, type]) {
    res.writeHead(200, { "Content-Type": type });
    fs.createReadStream(path.join(resources, name))
      .on("error", () => res.destroy())
      .pipe(res);
  }
  function json(res, code, value) {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  }
  /**
   * An upload, as lines of JSON: how far it is, and at the end its result or what went wrong. A page that stops
   * listening cancels it.
   */
  async function publish(req, res) {
    const input = await readBody(req, COVER_BODY_LIMIT);
    const page = new AbortController();
    res.once("close", () => page.abort());
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    const say = (line) => res.write(JSON.stringify(line) + "\n");
    try {
      say({ result: await publisher.publish(input, { signal: page.signal, onProgress: (progress) => say({ progress }) }) });
    } catch (error) {
      say({ error: publisher.failure(error) });
    }
    res.end();
  }
  /** A World's own script, fetched with the runtime's token so the page's address for it holds no secret. */
  async function worldScript(res, id, search) {
    const answer = await fetch(gateway.origin + "/local/v1/projects/" + id + "/world-script" + search, {
      headers: { Authorization: "Bearer " + gateway.token },
    });
    const text = await answer.text();
    res.writeHead(answer.status, { "Content-Type": answer.headers.get("content-type") || SCRIPT });
    res.end(text);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const own = req.headers.origin === origin;
    if (!gateway || req.headers.host !== new URL(origin).host || (req.headers.origin && !own))
      return json(res, 403, {});
    try {
      const { pathname, search } = new URL(req.url, origin);
      if (req.method === "GET" && Object.hasOwn(ENGINE, pathname)) return file(res, ENGINE[pathname]);
      if (!pathname.startsWith(base)) return json(res, 404, {});
      const name = pathname.slice(base.length);
      if (req.method === "GET") {
        if (!name) return page(res);
        if (Object.hasOwn(ASSETS, name)) return file(res, ASSETS[name]);
        const script = /^world-script\/([a-z0-9]+)$/.exec(name);
        if (script) return await worldScript(res, script[1], search);
      }
      // Another page can load a file from here, but it cannot set this header.
      if (req.headers["x-studio-client"] !== "1") return json(res, 403, {});
      if (req.method === "GET" && name === "session") return json(res, 200, session());
      if (req.method !== "POST" || !own) return json(res, 403, {});
      if (name === "publish") return await publish(req, res);
      if (!Object.hasOwn(actions, name)) return json(res, 404, {});
      return json(res, 200, await actions[name](await readBody(req)));
    } catch (error) {
      return json(res, 400, { error: error.message || "Studio could not do that. Try again." });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:" + server.address().port;

  try {
    // Codex comes with Studio. Antigravity is found on the computer, or installed from the page.
    const programs = [path.join(resources, "codex/bin"), path.dirname(process.execPath)];
    const driver = (id) => require(path.join(harness, "agents", id));
    gateway = await startGateway({
      root: root || process.env.GROTTO_STUDIO_HOME || path.join(os.homedir(), "Grotto Studio"),
      origins: [origin],
      agents:
        drivers ||
        createAgentRegistry([driver("codex"), driver("antigravity"), driver("claude-code")], {
          offered: new Set(["codex", "antigravity"]),
        }),
      env: { ...process.env, PATH: [...programs, process.env.PATH].join(path.delimiter) },
      // A World's own scripts run here because this window holds no Grotto sign-in, not even while it publishes.
      worldScripts: true,
    });
    library = openLibrary(data, gateway.store);
    checkRelease = releaseCheck({ version, memory: library, url: releaseUrl });
    publisher = openPublisher({
      store: gateway.store,
      manager: gateway.manager,
      runtime: { exportForWeb, zipFolder, publishProject },
      memory: library,
      scratch: path.join(data, "publishing"),
      openPage,
      site,
    });
    external = await externalTools({ gateway, data, resources, library, harness });
  } catch (error) {
    server.close();
    throw error;
  }
  // The page asks about accounts a moment from now. Starting early means it waits less.
  fetch(gateway.origin + "/local/v1/status", {
    headers: { Authorization: "Bearer " + gateway.token },
  }).catch(() => {});

  return {
    url: origin + base,
    async close() {
      clearTimeout(warming);
      server.closeAllConnections();
      server.close();
      await external.close();
      await gateway.close();
      await Promise.race([publisher.settled(), new Promise((done) => setTimeout(done, TIDY_MS))]);
      library.close();
    },
  };
}

if (require.main === module) {
  // The window reads the page's address from the first line, and closing this program's input ends it.
  start({ data: process.env.GROTTO_CLIENT_DATA })
    .then((studio) => {
      let closing = false;
      const close = () => {
        if (closing) return;
        closing = true;
        studio.close().finally(() => process.exit());
      };
      process.stdin.on("end", close).resume();
      process.once("SIGTERM", close);
      process.stdout.write(JSON.stringify({ url: studio.url }) + "\n");
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
module.exports = { start };
