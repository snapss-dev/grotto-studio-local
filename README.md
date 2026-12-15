# Grotto Studio Local

Grotto Studio Local is an unofficial, independent fork of [T3 Code](https://github.com/pingdotgg/t3code), maintained by Grotto. T3 Tools does not maintain or endorse it. The first release is a local desktop frontend compatible with T3 Code **0.1.16**. The upstream chat composer, model selector, reasoning controls and local Codex app-server integration are the starting point.

## Open a game

1. Download and extract the **Grotto Studio Local frontend** from [Releases](https://github.com/snapss-dev/grotto-studio-local/releases).
2. In your local T3 Code desktop installation, choose **View → Use Custom Frontend…**, enter the full path to the extracted folder containing `index.html`, and choose **Trust and Use** if you trust the build. On Windows, Alt shows the menu. Save any unsent text before switching frontends.
3. Select **Add project** on your own computer. The picker starts in `~/Grotto Studio/`. Choose a game's folder. A custom project directory set in your preferences takes precedence.
4. Select your existing **Codex CLI** in the chat composer. Choose a model and reasoning level there, then send. Your local host runs Codex in the background. If Codex needs to sign in, run `codex login` in your terminal once. Grotto has no separate account connection for Codex.

**Return to the original client** using **View → Restore Bundled Frontend** in the desktop app. The custom frontend uses the local projects and permissions you choose in the host. [Upstream custom frontend documentation](https://t3.codes/docs/custom-frontends)

Opening the folder gives Codex the game files. Grotto Studio can pick up external edits to an already-built Studio game. For project design, controls, playtesting and publishing, see the public [Grotto game-development skills](https://github.com/snapss-dev/grotto-skills). Worlds terrain and object tools need the Grotto authoring runtime. They are not included in this frontend archive.

## Build the frontend

Start from the `grotto` branch, based on the upstream [v0.1.16 release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.16). Run these commands with the Node and pnpm versions in `package.json`.

```sh
pnpm --filter @t3tools/web... install --frozen-lockfile
pnpm --filter @t3tools/web run build
```

The output folder is `apps/web/dist`. It includes the production HTML, JavaScript, icons and third-party notices. The preview ZIP also includes this guide, the license and the upstream trademark policy. The frontend uses the projects and permissions of the desktop host you select. A separately built fork server uses `~/.grotto-studio-local` for its own state and listens on loopback by default.

## Provider terms and attribution

OpenAI documents legacy Codex app-server authentication for existing local or open-source integrations and excludes commercial or hosted services from that authentication path. A source-code fork grants no provider account permissions. This release does not enable consumer-plan generation in the hosted Grotto product. A separately built Grotto backend identifies itself as Grotto and uses the existing-CLI setup path. Grotto does not claim T3's registration. [OpenAI app-server authentication](https://learn.chatgpt.com/docs/app-server#authentication) · [ChatGPT plan use in participating apps](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)

The upstream [MIT license](LICENSE) and copyright notice apply to the source. T3's [trademark policy](TRADEMARK.md) applies to its marks. The Grotto name and mark identify this fork.
