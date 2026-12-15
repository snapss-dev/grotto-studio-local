// oxlint-disable t3code/no-global-process-runtime -- runs the packaged native executable on the actual operating system.
// Native acceptance test for a packaged app. The real bundled CLI talks only to a loopback model.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";
const { _electron: electron } = NodeModule.createRequire(import.meta.url)(
  process.env.GROTTO_STUDIO_TEST_PLAYWRIGHT || "playwright-core",
);

const executable = NodePath.resolve(process.argv[2]);
NodeAssert.ok(NodeFS.statSync(executable).isFile(), "Pass the packaged Grotto executable.");
const resources =
  process.platform === "darwin"
    ? NodePath.resolve(NodePath.dirname(executable), "../Resources")
    : NodePath.join(NodePath.dirname(executable), "resources");
const cli = NodePath.join(
  resources,
  "codex",
  "bin",
  process.platform === "win32" ? "codex.exe" : "codex",
);
const parent = NodePath.resolve(
  process.env.GROTTO_STUDIO_QA_ROOT ||
    NodePath.join(NodeOS.homedir(), ".cache", "grotto-studio-local-tests"),
);
NodeFS.mkdirSync(parent, { recursive: true });
const root = NodeFS.mkdtempSync(NodePath.join(parent, "run-"));
const home = NodePath.join(root, "home"),
  profile = NodePath.join(root, "profile"),
  codex = NodePath.join(home, ".codex"),
  project = NodePath.join(home, "Lantern");
for (const dir of [home, profile, codex, project]) NodeFS.mkdirSync(dir, { recursive: true });
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:CODEX_|OPENAI_|CHATGPT_|ELECTRON_RUN_AS_NODE|T3CODE_)/i.test(key),
  ),
);
Object.assign(env, {
  USERPROFILE: home,
  HOME: home,
  CODEX_HOME: codex,
  DO_NOT_TRACK: "1",
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  GROTTO_TEST_KEY: "local-fixture",
});
if (process.platform === "win32") {
  env.APPDATA = NodePath.join(home, "roaming");
  env.LOCALAPPDATA = NodePath.join(home, "local");
}
const requests = [];
let hold = false,
  app;
const sockets = new Set();
const server = NodeHttp.createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/responses")) {
    res.writeHead(404);
    res.end();
    return;
  }
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  const wire = Buffer.concat(parts),
    encoding = req.headers["content-encoding"];
  const body = JSON.parse(
    (encoding === "zstd"
      ? NodeZlib.zstdDecompressSync(wire)
      : encoding === "gzip"
        ? NodeZlib.gunzipSync(wire)
        : wire
    ).toString(),
  );
  requests.push({ model: body.model, effort: body.reasoning?.effort });
  if (hold) return;
  const n = requests.length,
    id = "msg_" + n,
    text = "Lantern reply " + n + ".";
  const message = {
    id,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  const response = {
    id: "resp_" + n,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: "completed",
    model: body.model,
    output: [message],
    usage: { input_tokens: 3, output_tokens: 3, total_tokens: 6 },
  };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...message, status: "in_progress", content: [] },
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: id,
      delta: text,
    },
    { type: "response.output_item.done", output_index: 0, item: message },
    { type: "response.completed", response },
  ])
    res.write("event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n");
  res.end();
});
server.on("connection", (s) => {
  sockets.add(s);
  s.on("close", () => sockets.delete(s));
});
server.listen(0, "127.0.0.1");
await NodeEvents.once(server, "listening");
NodeFS.writeFileSync(
  NodePath.join(codex, "config.toml"),
  'cli_auth_credentials_store="file"\nmodel_provider="grotto_fixture"\n[model_providers.grotto_fixture]\nname="Grotto fixture"\nbase_url="http://127.0.0.1:' +
    server.address().port +
    '/v1"\nwire_api="responses"\nenv_key="GROTTO_TEST_KEY"\nrequires_openai_auth=false\nsupports_websockets=false\n',
);
async function launch() {
  app = await electron.launch({
    executablePath: executable,
    args: [
      "--user-data-dir=" + profile,
      "--disable-gpu",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ],
    env,
    timeout: 30000,
  });
  const win = await app.firstWindow();
  win.setDefaultTimeout(30000);
  await win.getByRole("textbox", { name: "Message Codex" }).waitFor();
  return win;
}
async function close() {
  if (app) {
    await app.close();
    app = null;
  }
}
async function reply(win, text) {
  await win.getByRole("textbox", { name: "Message Codex" }).fill(text);
  await win.getByRole("button", { name: "Send message", exact: true }).click();
}
try {
  let win = await launch();
  await win.getByRole("button", { name: "Connect Codex", exact: true }).waitFor();
  NodeAssert.equal(requests.length, 0);
  NodeAssert.equal(await win.title(), "Grotto Studio Local");
  await close();
  const fakeLogin = NodeChildProcess.spawnSync(cli, ["login", "--with-api-key"], {
    env,
    cwd: project,
    input: "grotto-local-test-only\n",
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  NodeAssert.equal(
    fakeLogin.status,
    0,
    "The isolated native CLI must accept the local test credential.",
  );
  win = await launch();
  await win.getByText("Codex connected", { exact: true }).waitFor();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, project);
  await win.getByRole("button", { name: "New game" }).click();
  await win.getByText("Lantern", { exact: true }).waitFor();
  await win.waitForFunction(() => document.getElementById("model").options.length > 1);
  const model = await win.locator("#model option").nth(1).getAttribute("value");
  await win.getByLabel("Model", { exact: true }).selectOption(model);
  await win.getByLabel("Reasoning", { exact: true }).selectOption("low");
  await reply(win, "Check the lantern.");
  await win.getByText("Lantern reply 1.", { exact: true }).waitFor({ timeout: 60000 });
  await win
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "hidden" });
  NodeAssert.deepEqual(requests[0], { model, effort: "low" });
  await close();
  win = await launch();
  await win.getByText("Lantern reply 1.", { exact: true }).waitFor();
  await win.getByText("Codex connected", { exact: true }).waitFor();
  await win.waitForFunction(() => document.getElementById("model").value !== "");
  await reply(win, "Check the same game again.");
  await win.getByText("Lantern reply 2.", { exact: true }).waitFor({ timeout: 60000 });
  await win
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "hidden" });
  NodeAssert.equal(await win.getByText("Response stopped.", { exact: true }).count(), 0);
  const screenshot = process.env.GROTTO_STUDIO_QA_SCREENSHOT;
  if (screenshot) await win.screenshot({ path: screenshot });
  hold = true;
  await reply(win, "Wait for the lantern.");
  await win.waitForFunction(() => !document.getElementById("stop").hidden);
  const deadline = Date.now() + 20000;
  while (requests.length < 3 && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50));
  NodeAssert.equal(
    requests.length,
    3,
    "The held turn reached the local model before cancellation.",
  );
  await win.getByRole("button", { name: "Stop response", exact: true }).click();
  await win.getByText("Response stopped.", { exact: true }).waitFor({ timeout: 20000 });
  await close();
  const db = new NodeSqlite.DatabaseSync(NodePath.join(profile, "chats.sqlite"), {
    readOnly: true,
  });
  const saved = db
    .prepare("SELECT folder,thread,running FROM chats WHERE thread IS NOT NULL")
    .all();
  NodeAssert.equal(saved.length, 1);
  NodeAssert.equal(NodeFS.realpathSync(saved[0].folder), NodeFS.realpathSync(project));
  NodeAssert.ok(saved[0].thread);
  NodeAssert.equal(saved[0].running, 0);
  db.close();
  console.log(
    "PASS: signed-out and already-connected starts, native folder choice, model and effort in chat, real Codex turns, persisted resume, and cancellation.",
  );
} finally {
  await close();
  for (const s of sockets) s.destroy();
  server.close();
  if (NodePath.dirname(root) === parent && NodePath.basename(root).startsWith("run-"))
    NodeFS.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
