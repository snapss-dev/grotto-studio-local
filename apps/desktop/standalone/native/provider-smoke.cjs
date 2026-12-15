const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  { once } = require("node:events"),
  { spawnSync } = require("node:child_process"),
  zlib = require("node:zlib");
const dir = path.resolve(process.argv[2]);
const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "grotto-model-"));
process.env.XDG_CONFIG_HOME = root + "/config";
process.env.CODEX_HOME = root + "/codex";
process.env.APPDATA = root + "/roaming";
fs.mkdirSync(process.env.CODEX_HOME);
delete process.env.OPENAI_API_KEY;
delete process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
delete process.env.NODE_OPTIONS;
const server = http.createServer(async (req, res) => {
  if (!req.url.includes("/responses")) {
    res.writeHead(404);
    return res.end();
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const wire = Buffer.concat(chunks),
    enc = req.headers["content-encoding"];
  const body = JSON.parse(
    (enc === "zstd"
      ? zlib.zstdDecompressSync(wire)
      : enc === "gzip"
        ? zlib.gunzipSync(wire)
        : wire
    ).toString(),
  );
  const available = [
    ...body.tools,
    ...(body.input || [])
      .filter((i) => i.type === "tool_search_output")
      .flatMap((i) => i.tools || []),
  ];
  const names = available
    .flatMap((t) => [t.name, ...(t.tools || []).map((s) => t.name + "." + s.name)])
    .filter(Boolean);
  const world = names.filter((n) => n.includes("update_world_v2"));
  assert.equal(body.model, "gpt-5.5");
  assert.equal(body.reasoning?.effort, "low");
  const num = ++calls,
    text = "The local harness is connected.";
  let item,
    ns = world[0]?.split(".");
  if (num === 1 && !world.length && body.tools.some((t) => t.type === "tool_search")) {
    const spec = body.tools.find((t) => t.type === "tool_search");
    const props = Object.keys(spec.parameters?.properties || { query: null });
    item = {
      type: "tool_search_call",
      id: "ts_first",
      execution: "client",
      status: "completed",
      call_id: "search_1",
      arguments: {
        [props.find((k) => ["query", "goal", "search"].includes(k)) || "query"]:
          "grotto update_world_v2",
        ...(props.includes("limit") ? { limit: 5 } : {}),
      },
    };
  } else if (num <= 2 && world.length) {
    item = {
      id: "fc_test",
      type: "function_call",
      name: ns.at(-1),
      ...(ns.length > 1 ? { namespace: ns[0] } : {}),
      call_id: "call_test",
      arguments: JSON.stringify({ weather: "rain" }),
      status: "completed",
    };
  } else
    item = {
      id: "msg_" + num,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
  const response = {
    id: "resp_" + num,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    model: body.model,
    output: [item],
    usage: { input_tokens: 3, output_tokens: 6, total_tokens: 9 },
  };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const e of [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress" },
    },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ])
    res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n");
  res.end();
});
let calls = 0;
(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  process.env.OPENAI_BASE_URL = origin + "/v1";
  process.env.HTTPS_PROXY = origin;
  process.env.HTTP_PROXY = origin;
  process.env.NO_PROXY = "127.0.0.1,localhost";
  fs.writeFileSync(root + "/codex/config.toml", 'cli_auth_credentials_store="file"\n');
  const cli = path.join(
    dir,
    "codex",
    "bin",
    require("node:os").platform() === "win32" ? "codex.exe" : "codex",
  );
  const s = spawnSync(cli, ["login", "--with-api-key"], {
    input: "sk-local-smoke-fake-only",
    env: process.env,
    windowsHide: true,
  });
  assert.equal(s.status, 0);
  // Replace only inference routing in the child command. The installed Codex binary, native login,
  // Studio MCP channel, sandbox, driver and world storage all run through their normal entry points.
  const cp = require("node:child_process"),
    spawn = cp.spawn;
  process.env.GROTTO_TEST_KEY = "fixture";
  const settings = {
    model_provider: "grotto_fixture",
    "model_providers.grotto_fixture.name": "Grotto fixture",
    "model_providers.grotto_fixture.base_url": origin + "/v1",
    "model_providers.grotto_fixture.wire_api": "responses",
    "model_providers.grotto_fixture.env_key": "GROTTO_TEST_KEY",
    "model_providers.grotto_fixture.requires_openai_auth": false,
    "model_providers.grotto_fixture.supports_websockets": false,
  };
  cp.spawn = (cmd, args, options) =>
    spawn(
      cmd,
      typeof cmd === "string" && /[\\/]codex(?:\.exe)?$/i.test(cmd) && args?.[0] === "exec"
        ? [
            ...Object.entries(settings).flatMap(([key, value]) => [
              "-c",
              key + "=" + JSON.stringify(value),
            ]),
            ...args,
          ]
        : args,
      options,
    );
  const app = await require(dir + "/host.cjs").start({
    resources: dir,
    data: root + "/data",
    root: root + "/projects",
  });
  try {
    const client = async (name, body) => {
      const r = await fetch(app.url + name, {
        method: body ? "POST" : "GET",
        headers: {
          "X-Studio-Client": "1",
          "Content-Type": "application/json",
          Origin: new URL(app.url).origin,
        },
        body: body && JSON.stringify(body),
      });
      return r.json();
    };
    const session = await client("session");
    const api = async (name, body) => {
      const r = await fetch(session.origin + name, {
        method: body ? "POST" : "GET",
        headers: { Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      return r.json();
    };
    const { project } = await api("/api/studio/projects", {
      title: "CLI World",
      creationKind: "worlds",
    });
    const ep = "/local/v1/projects/" + project.id;
    await client("claude-tools", { projectId: project.id });
    const conf = JSON.parse(fs.readFileSync(path.join(project.local.folder, ".mcp.json"))),
      mcp = conf.mcpServers.grotto;
    const via = require("node:child_process").spawn(mcp.command, mcp.args, {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    via.stdout.on("data", (c) => (out += c));
    via.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
    await once(via, "exit");
    assert.ok(out.includes("update_world_v2"));
    console.log("Claude Code project-scoped stdio tools/list passed.");
    const { agents } = await api("/local/v1/status");
    const codex = agents.find((a) => a.id === "codex");
    assert.ok(codex.ready && codex.models.length > 1);
    const { run, error } = await api("/local/v1/runs", {
      projectId: project.id,
      prompt: "Change the weather to rain in my world.",
      agent: { provider: "codex", model: "gpt-5.5", effort: "low" },
    });
    assert.ok(run, error);
    const timer = setTimeout(() => api("/local/v1/runs/" + run.id + "/cancel", {}), 35000);
    const resp = await fetch(session.origin + "/local/v1/runs/" + run.id + "/events", {
      headers: { Authorization: "Bearer " + session.token },
    });
    const text = await resp.text();
    clearTimeout(timer);
    assert.ok(text.includes("update_world_v2"));
    assert.ok(calls > 0, "Official CLI must reach the loopback model.");
    const world = await api(ep + "/world-editor");
    assert.equal(world.overlay?.weather, "rain", "The real CLI must call the actual Grotto tool");
    console.log(
      "Bundled Codex discovered and called update_world_v2 with the selected model and reasoning effort.",
    );
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
  server.closeAllConnections();
  server.close();
});
