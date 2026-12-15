// oxlint-disable t3code/no-global-process-runtime -- native child-process adapter for the independent Electron app.
// The provider owns its credentials and agent loop. Only the CLI's public commands cross this boundary.
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");

function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    const killer = spawn(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => child.kill());
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill();
    }
    const deadline = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* The process already exited. */
        }
      }
    }, 1800);
    deadline.unref();
  }
}

function launch(binary, args, cwd, stdio) {
  const env = { ...process.env, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "grotto_studio_local" };
  return spawn(binary, args, {
    cwd,
    env,
    windowsHide: true,
    shell: false,
    detached: process.platform !== "win32",
    stdio,
  });
}

function command(binary, args, cwd, { timeout = 15000, discard = false, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Canceled."));
    const child = launch(binary, args, cwd, discard ? "ignore" : ["ignore", "pipe", "pipe"]);
    let stdout = "",
      stderr = "";
    const stop = () => stopChild(child);
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout?.setEncoding("utf8").on("data", (piece) => {
      if (stdout.length < 8 * 1024 * 1024) stdout += piece;
      else stop();
    });
    child.stderr?.setEncoding("utf8").on("data", (piece) => {
      stderr = (stderr + piece).slice(-8000);
    });
    child.once("error", () => reject(new Error("The bundled Codex CLI could not start.")));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve({ code, stdout, stderr });
    });
  });
}

async function accountState(binary, cwd) {
  const result = await command(binary, ["login", "status"], cwd);
  if (result.code === 0) return "ready";
  return /not logged in|not signed in/i.test(result.stderr + result.stdout)
    ? "signed-out"
    : "unavailable";
}

function modelOptions(catalog) {
  const models = new Map();
  for (const entry of catalog.models ?? []) {
    if (
      entry.visibility !== "list" ||
      typeof entry.slug !== "string" ||
      !/^[\w][\w.:-]{0,159}$/.test(entry.slug)
    )
      continue;
    const efforts = (entry.supported_reasoning_levels ?? [])
      .map((level) => level.effort)
      .filter((value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value));
    models.set(entry.slug, {
      id: entry.slug,
      label: entry.display_name || entry.slug,
      efforts,
      defaultEffort: entry.default_reasoning_level || "",
    });
  }
  return [...models.values()];
}

async function readModels(binary, cwd, connected) {
  for (const args of connected
    ? [
        ["debug", "models"],
        ["debug", "models", "--bundled"],
      ]
    : [["debug", "models", "--bundled"]]) {
    try {
      const result = await command(binary, args, cwd, { timeout: 12000 });
      if (result.code === 0) {
        const models = modelOptions(JSON.parse(result.stdout));
        if (models.length) return models;
      }
    } catch {
      /* Codex can still choose its own model while the catalog is unavailable. */
    }
  }
  return [];
}

function runArgs({ thread, model, effort }) {
  const args = [
    "--ask-for-approval",
    "never",
    "exec",
    "--json",
    "--sandbox",
    "workspace-write",
    "--skip-git-repo-check",
  ];
  if (model) args.push("--model", model);
  if (effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(effort));
  if (thread) args.push("resume", thread);
  args.push("-");
  return args;
}

function friendlyError(message) {
  if (typeof message !== "string" || !message.trim())
    return "Codex stopped before finishing. Try again.";
  if (/\b401\b|unauthorized|not logged in|token.*expired/i.test(message))
    return "Codex needs to reconnect. Choose Connect Codex and try again.";
  return message
    .replace(/https?:\/\/[^\s)]+/gi, (match) => match.split(/[?#]/)[0])
    .replace(/\b(?:Bearer\s+\S+|sk-[\w-]{12,})/gi, "[redacted]")
    .trim()
    .slice(0, 450);
}

function startTurn(binary, input, onEvent) {
  const child = launch(binary, runArgs(input), input.folder, ["pipe", "pipe", "pipe"]);
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let done = false,
    failure = "",
    stopped = false;
  let lastStderr = "";
  child.stderr.setEncoding("utf8").on("data", (piece) => {
    lastStderr = (lastStderr + piece).slice(-2000);
  });
  lines.on("line", (line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (
      event.type === "thread.started" &&
      typeof event.thread_id === "string" &&
      /^[\w-]{1,100}$/.test(event.thread_id)
    )
      onEvent({ kind: "thread", id: event.thread_id });
    const item = event.item;
    if (item?.type === "agent_message" && typeof item.text === "string") {
      if (event.type === "item.completed")
        onEvent({ kind: "message", text: item.text, id: item.id });
      else if (event.type === "item.updated") onEvent({ kind: "partial", text: item.text });
    } else if (event.type === "item.started" && item) {
      const activity = {
        command_execution: "Running a command",
        file_change: "Editing game files",
        mcp_tool_call: "Using a project tool",
        web_search: "Searching",
        reasoning: "Thinking",
      };
      if (activity[item.type]) onEvent({ kind: "activity", text: activity[item.type] });
    }
    if (event.type === "turn.completed") {
      done = true;
      onEvent({ kind: "activity", text: "Finishing" });
    }
    if (event.type === "turn.failed") failure = friendlyError(event.error?.message);
    if (event.type === "error" && event.message) failure = friendlyError(event.message);
  });
  const finished = new Promise((resolve) => {
    child.once("error", () => {
      failure = "The bundled Codex CLI could not start.";
    });
    child.once("close", (code) => {
      lines.close();
      if (!stopped && !(code === 0 && done) && !failure)
        failure = friendlyError(lastStderr.trim().split(/\r?\n/).at(-1));
      resolve({ stopped, failure: stopped || (code === 0 && done) ? "" : failure });
    });
  });
  child.stdin.on("error", () => {});
  child.stdin.end(input.prompt, "utf8");
  return {
    finished,
    stop() {
      if (!done) {
        stopped = true;
        stopChild(child);
      }
    },
  };
}

module.exports = {
  accountState,
  command,
  friendlyError,
  modelOptions,
  readModels,
  runArgs,
  startTurn,
};
