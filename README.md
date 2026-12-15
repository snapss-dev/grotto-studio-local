# Grotto Studio Local

Create a game with B.O.B. using the local coding agent you already use. The Windows preview has a Rust desktop window, the browser Studio’s Worlds viewport and B.O.B., and Grotto’s Studio authoring tools. Games and conversations live on your computer.

**[Download the Windows Worlds preview](https://github.com/snapss-dev/grotto-studio-local/releases/download/grotto-v0.3.0-preview.1/Grotto-Studio-Local-0.3.0-preview.1-x64.exe)** · [Earlier Mac and Linux Codex clients](https://github.com/snapss-dev/grotto-studio-local/releases/tag/grotto-v0.2.0-preview.1)

## Open a workspace

- **Worlds** opens a fullscreen 3D world. Click B.O.B. or press Tab to chat. Escape closes chat. World tools at the upper left includes Objects, Materials, movement controls, local edits, and Games.
- **Studio** puts conversation on the left and game preview on the right. You can create a 2D or 3D game, open an existing game folder, or continue a previous chat from Games.
- Select the **provider, model, and reasoning** in chat. A creator can explore a World and make manual edits before connecting a provider. Cloud Studio is a separate, explicit action.

## Local agents

The included official Codex CLI uses its own login and model catalog. Antigravity uses Google’s CLI and a local ACP session. Both receive the current game folder and Grotto’s scoped authoring tools. Their normal model usage counts against your provider account. [Codex CLI](https://learn.chatgpt.com/docs/cli) · [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/)

Choose **Claude Code → Connect project tools** to use an independently running Claude Code session in that folder. Approve the project’s Grotto MCP server in Claude Code. Keep Grotto Studio Local open while using those tools. In-chat Claude activation awaits Grotto’s confirmation of Anthropic’s Commercial Terms. [Claude Code product terms](https://code.claude.com/docs/en/legal-and-compliance)

## Build the native client

The Rust host and local account adapters live in `apps/desktop/standalone/native`. Build on the target OS with Rust, Python 3.13 or newer, and the native WebView development tools for that platform. Windows packaging uses NSIS. The package script verifies the Node and Codex downloads. The CI workflow restores the Grotto product runtime from a pinned, checksummed release.

```sh
python apps/desktop/standalone/native/package_native.py --runtime /path/to/runtime --output /path/to/output
```

The app packages its dependencies and uses the OS WebView. The local Studio tool runner uses Node. The Worlds engine is the same Rust/wgpu build that powers Grotto’s browser version.

This independent client carries the MIT license from the T3 Code fork. Grotto supplies its game runtime separately. The provider CLIs retain their own licenses, identities, and account terms. [T3 Code](https://github.com/pingdotgg/t3code) · [MIT license](LICENSE) · [Upstream trademark policy](TRADEMARK.md)
