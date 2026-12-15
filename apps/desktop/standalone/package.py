"""Build the standalone Studio desktop package with the unmodified, pinned OpenAI CLI."""
import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CODEX = "0.177.4"
ASSETS = {
    ("win", "x64"): ("x86_64-pc-windows-msvc", "16e5d6075f1df947e1df994eef322f18b5fadba095ea61ad60b70d4553c8526a"),
    ("win", "arm64"): ("aarch64-pc-windows-msvc", "67576390350bd029e3f7345a632eb777cde1ee2ac09c358a1fb0131b606410b0"),
    ("mac", "arm64"): ("aarch64-apple-darwin", "3bde8796924a26ba7a424aca76c739634bad495517d605b712dbf0a1c565c32c"),
    ("mac", "x64"): ("x86_64-apple-darwin", "2e2ab7331ff23b58c2cb3a16d9e8b63ffdafe67f206b81b8f82702b06551f18b"),
    ("linux", "x64"): ("x86_64-unknown-linux-musl", "5723c51c71532ed4b14f842a1378b1662ec893164613f639aa61a6bdb13248e9"),
}
NOTICES = {
    "LICENSE": "d17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc",
    "NOTICE": "9d71575ecfd9a843fc1677b0efb08053c6ba9fd686a0de1a6f5382fd3c220915",
}


def sha256(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch(cache, name, url, digest):
    target = cache / name
    if target.is_file() and sha256(target) == digest:
        return target
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as tmp:
        partial = Path(tmp.name)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Grotto-Studio-Builder"}), timeout=90) as response:
                shutil.copyfileobj(response, tmp)
        except BaseException:
            tmp.close()
            partial.unlink(missing_ok=True)
            raise
    if sha256(partial) != digest:
        partial.unlink()
        raise RuntimeError("The published checksum did not match " + name)
    partial.replace(target)
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=["win", "mac", "linux"], default={"win32":"win","darwin":"mac","linux":"linux"}.get(sys.platform))
    parser.add_argument("--arch", choices=["arm64", "x64"], default="arm64" if platform.machine().lower() in ("arm64", "aarch64") else "x64")
    parser.add_argument("--builder", type=Path, default=HERE.parent / "node_modules/electron-builder/cli.js")
    parser.add_argument("--dir", action="store_true", help="Only make the unpacked application for native testing")
    args = parser.parse_args()
    target, digest = ASSETS[(args.platform, args.arch)]
    cache_base = os.environ.get("GROTTO_STUDIO_BUILD_CACHE") or Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".cache") / "GrottoStudioBuildCache"
    cache = Path(cache_base) / ("codex-" + CODEX)
    cache.mkdir(parents=True, exist_ok=True)
    archive_name = "codex-package-" + target + ".tar.gz"
    release = "https://github.com/openai/codex/releases/download/rust-v" + CODEX + "/"
    archive = fetch(cache, archive_name, release + archive_name, digest)
    stage_root = ROOT / "build/grotto-studio-local"
    stage_root.mkdir(parents=True, exist_ok=True)
    output = ROOT / "release/grotto-studio-local"
    with tempfile.TemporaryDirectory(dir=stage_root) as tmp:
        stage = Path(tmp)
        app_dir = stage / "app"
        shutil.copytree(HERE / "app", app_dir)
        icons = ROOT / "apps/web/public"
        shutil.copyfile(icons / "icon-192x192.png", app_dir / "icon.png")
        shutil.copyfile(ROOT / "LICENSE", app_dir / "LICENSE")
        runtime = stage / "codex"
        runtime.mkdir()
        with tarfile.open(archive, "r:gz") as tar:
            tar.extractall(runtime, filter="data")
        for name, checksum in NOTICES.items():
            src = fetch(cache, name, "https://raw.githubusercontent.com/openai/codex/rust-v" + CODEX + "/" + name, checksum)
            shutil.copyfile(src, runtime / name)
        exe = runtime / "bin" / ("codex.exe" if args.platform == "win" else "codex")
        if not exe.is_file(): raise RuntimeError("The verified package is missing Codex.")
        electron = json.loads((HERE.parent / "package.json").read_bytes())["dependencies"]["electron"]
        settings = {
            "appId":"xyz.enterthegrotto.studio.local", "productName":"Grotto Studio Local",
            "electronVersion":electron, "asar":True, "npmRebuild":False,
            "artifactName":"Grotto-Studio-Local-${version}-${arch}.${ext}",
            "directories":{"app":str(app_dir),"output":str(output)},
            "files":["**/*"], "extraResources":[{"from":str(runtime),"to":"codex"}],
            "win":{"icon":str(icons / "favicon.ico"),"target":["nsis"]},
            "nsis":{"oneClick":True,"perMachine":False,"allowElevation":False,"createDesktopShortcut":True,"createStartMenuShortcut":True,"shortcutName":"Grotto Studio Local","include":str(HERE / "studio-protocol.nsh")},
            "protocols":[{"name":"Grotto Studio Local","schemes":["grotto-studio-local"],"role":"Viewer"}],
            "mac":{"icon":str(icons / "icon-512x512.png"),"category":"public.app-category.developer-tools","target":["dmg"],"signIgnore":["/Resources/codex/"]},
            "linux":{"icon":str(icons / "icon-512x512.png"),"target":["AppImage"],"category":"Development"},
            "publish":None,
        }
        if args.platform == "mac" and not os.environ.get("CSC_LINK") and not os.environ.get("CSC_NAME"):
            settings["mac"]["identity"] = "-"
        if args.platform == "mac" and os.environ.get("APPLE_ID") and os.environ.get("APPLE_TEAM_ID"):
            settings["mac"]["notarize"] = True
        config = stage / "electron-builder.json"
        config.write_text(json.dumps(settings), encoding="utf-8")
        call = ["node", str(args.builder.resolve()), "--config", str(config), "--" + args.platform, "--" + args.arch, "--publish", "never"]
        if args.dir: call.append("--dir")
        subprocess.run(call, cwd=app_dir, check=True)


if __name__ == "__main__":
    main()
