# Grotto Studio Local

Make games and 3D Worlds with B.O.B. on your own computer, with the ChatGPT or Google account you already have. It is the Studio from [Grotto](https://www.enterthegrotto.xyz), without Studio credits: what you make counts toward your own plan's limits.

**[Download for Windows](https://github.com/snapss-dev/grotto-studio-local/releases/latest)** · [How it works](https://www.enterthegrotto.xyz/studio/local) · [Help](https://www.enterthegrotto.xyz/help)

It installs in about ten seconds, asks no questions and needs no administrator. The installer is not signed yet, so Windows may show "Windows protected your PC": press **More info**, then **Run anyway**. There is no tested version for Mac and Linux yet. Until there is, [Studio in the browser](https://www.enterthegrotto.xyz/studio/app) works there.

## Start

1. Say what you want to make, as a **World** (3D, to walk around in) or a **game** (2D or 3D).
2. Connect an account when Studio asks. The sign-in page opens in your browser.
3. The build starts by itself. You can watch, look around, or keep talking to B.O.B.

You can also open an empty World and shape it by hand. That needs no account.

## Accounts

| | |
| --- | --- |
| **ChatGPT** | The official [Codex CLI](https://learn.chatgpt.com/docs/cli) comes with Studio, unmodified. |
| **Google** | Uses Google's [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp/). Studio can install it for you. |
| **Claude Code** | Runs in your own terminal, with Studio's tools for the project: **Settings → AI → Add Studio’s tools**. |

Each program keeps its own sign-in. Studio never reads it, and its use follows that account's own terms.

## Your projects

They are ordinary folders in `Grotto Studio` in your home folder. Open them in any editor: a save there is a version in Studio, too. Taking a project out of Studio leaves its folder where it is.

## Build it yourself

With Rust and Python 3.13 or newer, and on Linux the WebKitGTK development package:

```sh
python apps/desktop/standalone/native/package_native.py --output out
```

This builds the window, fetches Node, the Codex CLI and Grotto's Studio runtime, checks each against its checksum, and makes the installer for the computer it runs on.

```sh
node --test apps/desktop/standalone/native/studio.test.cjs
cargo test --bins --manifest-path apps/desktop/standalone/native/Cargo.toml
```

## License

An independent fork of [T3 Code](https://github.com/pingdotgg/t3code) under the [MIT license](LICENSE), with its [trademark policy](TRADEMARK.md). Grotto provides the Studio runtime separately. The included programs keep their own licenses and terms.
