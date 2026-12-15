# Grotto Studio Local

A standalone, open-source desktop app for making games with your own Codex account. Install Grotto, open it, and type your first message. The official Codex CLI is bundled. It runs in the background and manages its own sign-in.

**[Download for Windows](https://github.com/snapss-dev/grotto-studio-local/releases/download/grotto-v0.2.0-preview.1/Grotto-Studio-Local-0.2.0-preview.1-x64.exe)** · **[Download for Linux](https://github.com/snapss-dev/grotto-studio-local/releases/download/grotto-v0.2.0-preview.1/Grotto-Studio-Local-0.2.0-preview.1-x86_64.AppImage)** · [macOS preview builds and release notes](https://github.com/snapss-dev/grotto-studio-local/releases/tag/grotto-v0.2.0-preview.1)

## Start a game

1. Open **Grotto Studio Local**. If Codex is already signed in on this computer, the composer is ready. Otherwise, choose **Connect Codex** and finish the official sign-in in your browser.
2. Describe a game and send. Grotto gives the conversation its own folder under `~/Grotto Studio`. To work on an existing game, click the folder name at the top before sending.
3. Choose the model and reasoning level beside the send button. **Show files** opens the game folder. Select a recent chat to continue the same native Codex session.

Grotto saves chat history and drafts on this device. Codex talks directly to the model provider configured for your CLI account and can edit the selected game folder. Cloud Studio, OpenRouter, Grotto accounts and the T3 Code app are outside the native chat path. The Worlds terrain editor and publishing still use Grotto’s authoring runtime.

## Build and verify

The shipping desktop app lives in `apps/desktop/standalone`. It calls the CLI’s own `login status`, `login`, model catalog, and noninteractive `exec` and `exec resume` commands. Messages go through stdin. Grotto receives status and chat events. Credentials stay with Codex. The packager checks the pinned OpenAI release archive and includes its license and notices.

With Python 3.13 and the Node and pnpm versions in the root manifest, run these commands from the repository root.

```sh
pnpm --filter @t3tools/desktop... install --frozen-lockfile
node --test apps/desktop/standalone/standalone.test.cjs
python apps/desktop/standalone/package.py
```

The installer and unpacked app are written under `release/grotto-studio-local`. To exercise a packaged app against a local test model, run `node apps/desktop/standalone/standalone-smoke.mjs "<path to the executable>"`. The test creates its own profiles, verifies sign-in detection, sends and resumes a real Codex turn, and cancels a running response.

## Attribution and accounts

Grotto Studio Local is an independent, unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). T3 Tools does not publish or endorse it. The earlier [frontend-only preview](https://github.com/snapss-dev/grotto-studio-local/releases/tag/grotto-v0.1.0-preview.1) remains available to people who chose that integration. [MIT license](LICENSE) · [Upstream trademark policy](TRADEMARK.md)

This distribution is a free local application. Grotto uses its own identity and ships the published [OpenAI Codex CLI](https://github.com/openai/codex). Account access and usage limits are set by the provider. A fork does not grant access to another publisher’s registration or authorize consumer-plan use in a commercial hosted service. [Codex noninteractive mode](https://learn.chatgpt.com/docs/non-interactive-mode) · [OpenAI authentication guidance](https://learn.chatgpt.com/docs/app-server#authentication)
