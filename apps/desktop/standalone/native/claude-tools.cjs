"use strict";
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

function specification(name, description, properties = {}, required = []) {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required, additionalProperties: false },
    },
  };
}

async function externalTools({ gateway, data, resources, library, harness }) {
  const { createMcpServer } = require(path.join(harness, "mcp/server"));
  const mcp = createMcpServer({
    name: "grotto",
    instructions:
      "These tools work only on the selected Grotto project. World edits create a recoverable local version.",
  });
  const { writeFileAtomic } = require(path.join(harness, "workspace/tree"));
  const channels = new Map();
  const directory = path.join(data, "project-tools");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  await mcp.listen();
  function attach(id) {
    if (channels.has(id)) return;
    const project = gateway.store.getProject(id);
    const api = async (suffix, body) => {
      const response = await fetch(gateway.origin + "/local/v1/projects/" + id + suffix, {
        method: body ? "POST" : "GET",
        headers: { Authorization: "Bearer " + gateway.token, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "The project could not be read.");
      return result;
    };
    const tools = [
      specification("read_project", "Read this local project's name, type and saved version."),
    ];
    if (project.creationKind === "worlds") {
      tools.push(
        specification(
          "read_world",
          "Read the saved world manifest, nearby chunks, overlay and current revision.",
        ),
        specification(
          "update_world_v2",
          "Edit this world with Grotto Engine v2. Supply the last read revision and an edit containing upsert, remove, terrainEdits, weather, prefabs, cameraTracks or gameplay.",
          { revision: { type: "string" }, edit: { type: "object" } },
          ["revision", "edit"],
        ),
      );
    }
    const channel = mcp.open({
      tools,
      call: async (name, args) => {
        if (name === "read_project") {
          const current = gateway.store.getProject(id);
          return {
            title: current.name,
            kind: current.creationKind,
            version: current.version,
            target: current.target,
          };
        }
        return api(
          "/world-editor",
          name === "update_world_v2" ? { revision: args.revision, edit: args.edit } : undefined,
        );
      },
    });
    const file = path.join(directory, id + ".json");
    writeFileAtomic(file, JSON.stringify({ url: channel.url, token: channel.token }));
    fs.chmodSync(file, 0o600);
    channels.set(id, channel);
  }
  for (const id of library.connected()) {
    try {
      if (!gateway.store.getProject(id).deletedAt) attach(id);
    } catch {
      /* removed projects */
    }
  }
  return {
    connect(id) {
      const project = gateway.store.getProject(id);
      const entry = {
        type: "stdio",
        command: process.execPath,
        args: [path.join(resources, "claude-tools.cjs"), path.join(directory, id + ".json")],
      };
      const config = path.join(project.directory, ".mcp.json");
      const stat = fs.lstatSync(config, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024))
        throw Error("The project's existing MCP configuration cannot be safely updated.");
      const previous = stat ? JSON.parse(fs.readFileSync(config, "utf8")) : {};
      if (
        !previous ||
        Array.isArray(previous) ||
        typeof previous !== "object" ||
        (previous.mcpServers &&
          (typeof previous.mcpServers !== "object" || Array.isArray(previous.mcpServers)))
      )
        throw Error("The project's MCP configuration is invalid.");
      const found = previous.mcpServers?.grotto;
      if (found && JSON.stringify(found) !== JSON.stringify(entry))
        throw Error("This project already has a different MCP server named grotto.");
      attach(id);
      if (!found)
        writeFileAtomic(
          config,
          JSON.stringify(
            { ...previous, mcpServers: { ...previous.mcpServers, grotto: entry } },
            null,
            2,
          ) + "\n",
        );
      library.connect(id);
      return { connected: true };
    },
    async close() {
      for (const [id, channel] of channels) {
        channel.close();
        fs.rmSync(path.join(directory, id + ".json"), { force: true });
      }
      await mcp.close();
    },
  };
}

// Claude Code launches this stdio transport and keeps its own sign-in and billing.
async function transport(file) {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let message;
    try {
      message = JSON.parse(line);
      const { url, token } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (new URL(url).hostname !== "127.0.0.1") throw Error();
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: line,
      });
      if (!response.ok) throw Error();
      const answer = await response.text();
      if (answer.trim()) process.stdout.write(answer.trim() + "\n");
    } catch {
      if (message?.id != null)
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32603,
              message: "Open Grotto Studio Local and reconnect this project's tools.",
            },
          }) + "\n",
        );
    }
  }
}
if (require.main === module)
  transport(process.argv[2]).catch(() => {
    process.exitCode = 1;
  });
module.exports = { externalTools };
