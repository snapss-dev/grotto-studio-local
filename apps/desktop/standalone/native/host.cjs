"use strict";
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { accountState, command, readModels } = require("./codex.cjs");
const { openLibrary } = require("./library.cjs");

async function start({ resources = __dirname, data, root, drivers } = {}) {
  const harness = path.join(resources, "runtime/services/studio-local/src");
  const { startGateway } = require(path.join(harness, "gateway"));
  const { createAgentRegistry } = require(path.join(harness, "agents"));
  const cli = path.join(resources, "codex/bin", os.platform() === "win32" ? "codex.exe" : "codex");
  const codex = require(path.join(harness, "agents/codex"));
  const google = require(path.join(harness, "agents/antigravity"));
  const claude = require(path.join(harness, "agents/claude-code"));
  const env = {
    ...process.env,
    PATH: [path.dirname(cli), path.dirname(process.execPath), process.env.PATH].join(
      path.delimiter,
    ),
  };
  const studio = root || process.env.GROTTO_STUDIO_HOME || path.join(os.homedir(), "Grotto Studio");
  fs.mkdirSync(data, { recursive: true });
  const registry =
    drivers ||
    createAgentRegistry(
      [
        {
          ...codex,
          async detect() {
            const ready = (await accountState(cli, data)) === "ready";
            return {
              id: "codex",
              label: "Codex",
              vendor: "OpenAI",
              installed: true,
              signedIn: ready,
              ready,
              models: [
                { id: "default", label: "Codex default" },
                ...(await readModels(cli, data, ready)),
              ],
              efforts: codex.EFFORTS,
            };
          },
        },
        google,
        claude,
      ],
      { offered: new Set(["codex", "antigravity"]) },
    );
  const key = crypto.randomBytes(32).toString("hex");
  const base = "/studio/" + key + "/";
  let gateway, library, external, origin, login;
  const assets = {
    "studio.css": ["web/studio.css", "text/css"],
    "studio.js": ["web/studio.js", "text/javascript"],
    "world.js": ["web/world.js", "text/javascript"],
    "brand.png": ["web/brand.png", "image/png"],
    "surface.js": ["runtime/viewport/surface.js", "text/javascript"],
    "surface.css": ["runtime/viewport/surface.css", "text/css"],
    "grotto.png": ["runtime/viewport/grotto.png", "image/png"],
    ...Object.fromEntries(
      ["Regular", "SemiBold", "ExtraBold"].map((weight) => [
        "Rubik-" + weight + ".woff",
        ["runtime/viewport/Rubik-" + weight + ".woff", "font/woff"],
      ]),
    ),
    "grotto_wasm.js": ["runtime/viewport/grotto_wasm.js", "text/javascript"],
    "grotto_wasm_bg.wasm": ["runtime/viewport/grotto_wasm_bg.wasm", "application/wasm"],
  };
  const send = (res, code, value) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  async function body(req) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 256000) throw Error("The request is too large.");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (
      !gateway ||
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return send(res, 403, {});
    const resource = String(req.url).split("?")[0];
    const engine = /^\/engine\/v2\/(grotto_wasm\.js|grotto_wasm_bg\.wasm)$/.exec(resource);
    if (!resource.startsWith(base) && !(engine && req.method === "GET")) return send(res, 404, {});
    const name = engine ? engine[1] : resource.slice(base.length);
    try {
      if (req.method === "GET" && !name) {
        res.setHeader(
          "Content-Security-Policy",
          [
            "default-src 'none'",
            "script-src 'self' 'wasm-unsafe-eval'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self'",
            "connect-src 'self' data: blob: " + gateway.origin,
            "frame-src http://*.localhost:" + gateway.playPort,
            "frame-ancestors 'none'",
            "form-action 'none'",
            "base-uri 'none'",
            "object-src 'none'",
          ].join("; "),
        );
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(fs.readFileSync(path.join(resources, "web/index.html")));
      }
      if (req.method === "GET" && Object.hasOwn(assets, name)) {
        const [file, type] = assets[name];
        res.writeHead(200, { "Content-Type": type });
        return fs
          .createReadStream(path.join(resources, file))
          .on("error", () => res.destroy())
          .pipe(res);
      }
      const worldScriptMatch = req.method === "GET" && /^world-script\/([a-z0-9]+)$/.exec(name);
      if (worldScriptMatch) {
        const qIndex = String(req.url).indexOf("?");
        const qs = qIndex >= 0 ? String(req.url).slice(qIndex) : "";
        const upstream = await fetch(
          gateway.origin + "/local/v1/projects/" + worldScriptMatch[1] + "/world-script" + qs,
          { headers: { Authorization: "Bearer " + gateway.token } },
        );
        const text = await upstream.text();
        res.writeHead(upstream.status, {
          "Content-Type":
            upstream.headers.get("content-type") || "text/javascript; charset=utf-8",
        });
        return res.end(text);
      }
      if (req.headers["x-studio-client"] !== "1") return send(res, 403, {});
      if (req.method === "GET" && name === "session")
        return send(res, 200, {
          origin: gateway.origin,
          token: gateway.token,
          root: gateway.root,
          appVersion: "0.3.1-preview.1",
          preferences: library.preferences(),
          history: library.history(),
          entry: process.env.GROTTO_CLIENT_ENTRY,
        });
      if (req.method !== "POST" || req.headers.origin !== origin) return send(res, 403, {});
      const input = await body(req);
      if (name === "preferences") return send(res, 200, library.save(input));
      if (name === "cloud") {
        const opened = await require(path.join(harness, "setup")).openInBrowser(
          "https://www.enterthegrotto.xyz/" +
            (input.kind === "worlds" ? "worlds" : "studio") +
            "/app",
        );
        if (!opened) throw Error("Your browser could not open Grotto Cloud.");
        return send(res, 200, { opened });
      }
      if (name === "resume-previous") return send(res, 200, library.resume(input.id));
      if (name === "open-folder") {
        const directory = fs.realpathSync(input.folder);
        const existing = gateway.store.listProjects().find((item) => item.directory === directory);
        const project =
          existing ||
          gateway.store.createProject({
            name: path.basename(directory),
            existingDirectory: directory,
            creationKind: fs.existsSync(path.join(directory, "world/world.json"))
              ? "worlds"
              : "studio",
          });
        return send(res, 200, { id: project.id });
      }
      if (name === "login") {
        if (!login) {
          const controller = new AbortController();
          const promise = command(cli, ["login"], data, {
            timeout: 180000,
            discard: true,
            signal: controller.signal,
          });
          login = { controller, promise };
          promise
            .catch(() => {})
            .finally(() => {
              login = null;
            });
        }
        return send(res, 200, { started: true });
      }
      if (name === "login-cancel") {
        login?.controller.abort();
        return send(res, 200, { canceled: true });
      }
      if (name === "logout") {
        login?.controller.abort();
        await command(cli, ["logout"], data, { timeout: 15000, discard: true }).catch(() => {});
        return send(res, 200, { signedOut: true });
      }
      if (name === "claude-tools") {
        return send(res, 200, external.connect(input.projectId));
      }
      return send(res, 404, {});
    } catch (error) {
      return send(res, 400, { error: error.message || "Studio could not complete that action." });
    }
  });
  await new Promise((yes, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", yes);
  });
  origin = "http://127.0.0.1:" + server.address().port;
  try {
    gateway = await startGateway({ root: studio, origins: [origin], agents: registry, env });
    library = openLibrary(data, gateway.store);
    external = await require("./claude-tools.cjs").externalTools({
      gateway,
      data,
      resources,
      library,
      harness,
    });
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    url: origin + base,
    async close() {
      login?.controller.abort();
      server.closeAllConnections();
      server.close();
      await external.close();
      await gateway.close();
      library.close();
    },
  };
}
if (require.main === module) {
  start({ data: process.env.GROTTO_CLIENT_DATA })
    .then((instance) => {
      process.stdin.resume();
      let closing = false;
      const close = () => {
        if (!closing) {
          closing = true;
          instance.close().finally(() => process.exit());
        }
      };
      process.stdin.on("end", close);
      process.once("SIGTERM", close);
      process.stdout.write(JSON.stringify({ url: instance.url }) + "\n");
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
module.exports = { start };
