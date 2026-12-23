"""Builds Grotto Studio Local for the computer this runs on.

Puts together the window, Grotto's Studio runtime, Node and the official Codex
CLI, and makes the installer. The version is the one in Cargo.toml.

Without --runtime it takes the runtime that was published with this version
(runtime.json). Grotto packs a new one with --runtime FOLDER --pack-runtime.
"""
import argparse
import gzip
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import zipfile

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent))
from package import ASSETS, CODEX, NOTICES, fetch, sha256

NAME = "Grotto Studio Local"
NODE = "26.14.0"
NODE_ARCHIVES = {
    ("win", "x64"): ("win-x64.zip", "3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c"),
    ("mac", "arm64"): ("darwin-arm64.tar.gz", "1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe"),
    ("mac", "x64"): ("darwin-x64.tar.gz", "beb83702da2b17cef03a9b714ece776ccdc4cc424c21d6403e4f5d12d9a74ce8"),
    ("linux", "x64"): ("linux-x64.tar.xz", "9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1"),
}
HOST = ("host.cjs", "library.cjs", "claude-tools.cjs", "publish.cjs", "release.cjs")
RELEASES = "https://github.com/snapss-dev/grotto-studio-local/releases/download/"
# What makes the Windows installer: 7-Zip, NSIS and NSIS's 7-Zip plugin, as electron-builder publishes them.
TOOLS = "https://github.com/electron-userland/electron-builder-binaries/releases/download/"
SEVENZIP = ("7zip%401.0.0", "7zip-win-x64.tar.gz", "be071f15bd6da2f78fe81c6ddef2009b0c4d8a51f36b780cb806c7e6df95e1b3")
NSIS = ("nsis-3.0.4.1", "nsis-3.0.4.1.7z", "9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa")
PLUGINS = ("nsis-resources-3.4.1", "nsis-resources-3.4.1.7z", "593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103")
# A runtime without these is not the one this window was made for.
RUNTIME = (
    "viewport/grotto_wasm_bg.wasm",
    "viewport/surface.js",
    "viewport/surface.css",
    "viewport/GeistVF.woff",
    "services/studio-local/src/gateway/world-editor.js",
    "services/studio-local/src/publish/index.js",
    "player/grotto-player.js",
)


def build_window(binary, folder):
    target = Path(os.environ.get("CARGO_TARGET_DIR") or HERE / "target").resolve()
    subprocess.run(["cargo", "build", "--release", "--locked", "--target-dir", str(target)], cwd=HERE, check=True)
    shutil.copy2(target / "release" / binary, folder / binary)


def add_codex(cache, resources, system, arch):
    """The official release, as it is published."""
    target, digest = ASSETS[(system, arch)]
    cache = cache / ("codex-" + CODEX)
    cache.mkdir(exist_ok=True)
    archive = "codex-package-" + target + ".tar.gz"
    url = "https://github.com/openai/codex/releases/download/rust-v" + CODEX + "/" + archive
    with tarfile.open(fetch(cache, archive, url, digest)) as tar:
        tar.extractall(resources / "codex", filter="data")
    for file, digest in NOTICES.items():
        url = "https://raw.githubusercontent.com/openai/codex/rust-v" + CODEX + "/" + file
        shutil.copy2(fetch(cache, file, url, digest), resources / "codex" / file)


def add_node(cache, resources, system, arch):
    suffix, digest = NODE_ARCHIVES[(system, arch)]
    archive = "node-v" + NODE + "-" + suffix
    bundle = fetch(cache, archive, "https://nodejs.org/dist/v" + NODE + "/" + archive, digest)
    if system == "win":
        folder = archive.removesuffix(".zip") + "/"
        with zipfile.ZipFile(bundle) as zipped:
            for source, local in (("node.exe", "node.exe"), ("LICENSE", "NODE-LICENSE")):
                with zipped.open(folder + source) as file, (resources / local).open("wb") as out:
                    shutil.copyfileobj(file, out)
        return
    folder = archive.split(".tar.")[0]
    with tarfile.open(bundle) as tar:
        for source, local in (("/bin/node", "node"), ("/LICENSE", "NODE-LICENSE")):
            with tar.extractfile(folder + source) as file, (resources / local).open("wb") as out:
                shutil.copyfileobj(file, out)
    (resources / "node").chmod(0o755)


def write_window_licenses(target_system, arch, file):
    """The license texts of the packages compiled into the window: every text once, under the packages it belongs to."""
    target = ("aarch64" if arch == "arm64" else "x86_64") + {"win": "-pc-windows-msvc", "mac": "-apple-darwin", "linux": "-unknown-linux-gnu"}[target_system]
    metadata = json.loads(subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", target], cwd=HERE, check=True, stdout=subprocess.PIPE).stdout)
    packages = {package["id"]: package for package in metadata["packages"]}
    nodes = {node["id"]: node for node in metadata["resolve"]["nodes"]}
    root = metadata["resolve"]["root"]
    linked, waiting = {root}, [root]
    while waiting:
        for dependency in nodes[waiting.pop()]["deps"]:
            package = dependency["pkg"]
            tool = any("proc-macro" in part["kind"] for part in packages[package]["targets"])
            if package not in linked and not tool and any(kind["kind"] is None for kind in dependency["dep_kinds"]):
                linked.add(package)
                waiting.append(package)
    found = sorted((packages[package] for package in linked - {root}), key=lambda package: (package["name"], package["version"]))
    texts = {}
    for package in found:
        for text in sorted(Path(package["manifest_path"]).parent.iterdir()):
            if text.is_file() and text.name.lower().startswith(("license", "licence", "copying", "notice", "unlicense")):
                texts.setdefault(text.read_text(encoding="utf-8", errors="replace").strip(), []).append(package["name"] + " " + package["version"])
    lines = ["  " + " | ".join(filter(None, (package["name"] + " " + package["version"], package["license"], package["repository"]))) for package in found]
    parts = ["Grotto Studio Local's window is built with these packages.\n\n" + "\n".join(lines)]
    parts += [", ".join(names) + "\n\n" + text for text, names in texts.items()]
    file.write_text(("\n\n" + "=" * 80 + "\n\n").join(parts) + "\n", encoding="utf-8", newline="\n")


def build_cache():
    cache = os.environ.get("GROTTO_STUDIO_BUILD_CACHE") or Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".cache") / "GrottoStudioBuildCache"
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    return cache


def runtime_archive(version):
    return "Grotto-Studio-Runtime-" + version + ".tar.gz"


def pack_runtime(runtime, output, version):
    """One file to publish with the release. The same runtime always makes the same file."""
    archive = output / runtime_archive(version)

    def plain(entry):
        entry.uid = entry.gid = entry.mtime = 0
        entry.uname = entry.gname = ""
        entry.mode = 0o644
        return entry

    with gzip.GzipFile(archive, "wb", mtime=0) as packed, tarfile.open(fileobj=packed, mode="w") as tar:
        for file in sorted(runtime.rglob("*")):
            if file.is_file():
                tar.add(file, "runtime/" + file.relative_to(runtime).as_posix(), filter=plain)
    (HERE / "runtime.json").write_text(json.dumps({"file": archive.name, "sha256": sha256(archive)}, indent=2) + "\n", newline="\n")
    return archive


def published_runtime(version):
    published = json.loads((HERE / "runtime.json").read_text())
    if published["file"] != runtime_archive(version):
        raise RuntimeError("runtime.json is not for version " + version)
    cache = build_cache()
    archive = fetch(cache, published["file"], RELEASES + "grotto-v" + version + "/" + published["file"], published["sha256"])
    folder = cache / ("runtime-" + version)
    shutil.rmtree(folder, ignore_errors=True)
    with tarfile.open(archive) as tar:
        tar.extractall(folder, filter="data")
    return folder / "runtime"


def assemble(app, runtime, system, arch, version):
    """The complete app in one folder. It runs from there."""
    binary = "grotto-studio-local" + (".exe" if system == "win" else "")
    programs = app / "Contents/MacOS" if system == "mac" else app
    resources = app / "Contents/Resources/resources" if system == "mac" else app / "resources"
    # Nothing of an earlier build stays behind.
    shutil.rmtree(app, ignore_errors=True)
    programs.mkdir(parents=True)
    resources.mkdir(parents=True)
    cache = build_cache()
    build_window(binary, programs)
    for file in HOST:
        shutil.copy2(HERE / file, resources / file)
    (resources / "version.json").write_text(json.dumps({"version": version}) + "\n")
    shutil.copytree(HERE / "web", resources / "web")
    shutil.copytree(runtime, resources / "runtime")
    shutil.copy2(HERE.parents[3] / "LICENSE", resources / "CLIENT-LICENSE")
    write_window_licenses(system, arch, resources / "WINDOW-LICENSES.txt")
    add_codex(cache, resources, system, arch)
    add_node(cache, resources, system, arch)
    if system == "mac":
        shutil.copy2(HERE / "icons/studio.icns", app / "Contents/Resources/studio.icns")
        with (app / "Contents/Info.plist").open("wb") as file:
            plistlib.dump({
                "CFBundleName": NAME,
                "CFBundleDisplayName": NAME,
                "CFBundleIdentifier": "xyz.enterthegrotto.studio.local",
                "CFBundlePackageType": "APPL",
                "CFBundleExecutable": binary,
                "CFBundleIconFile": "studio",
                "CFBundleShortVersionString": version.split("-")[0],
                "CFBundleVersion": version.split("-")[0],
                "CFBundleURLTypes": [{"CFBundleURLName": NAME, "CFBundleURLSchemes": ["grotto-studio-local"]}],
                "LSApplicationCategoryType": "public.app-category.developer-tools",
                "NSHighResolutionCapable": True,
            }, file)
        subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(app)], check=True)


def make_windows_installer(app, installer, version, trial):
    cache = build_cache() / "windows"
    cache.mkdir(exist_ok=True)
    # The installer checks what it unpacked against this list, before it replaces the Studio that is there.
    shutil.copy2(HERE / "check.cjs", app / "resources/check.cjs")
    listed = app / "resources/files.json"
    listed.unlink(missing_ok=True)
    sizes = {file.relative_to(app).as_posix(): file.stat().st_size for file in sorted(app.rglob("*")) if file.is_file()}
    listed.write_text(json.dumps(sizes))
    tools = {tool[0]: fetch(cache, tool[1], TOOLS + tool[0] + "/" + tool[1], tool[2]) for tool in (SEVENZIP, NSIS, PLUGINS)}
    with tempfile.TemporaryDirectory(dir=installer.parent) as temp:
        temp = Path(temp)
        with tarfile.open(tools[SEVENZIP[0]]) as tar:
            tar.extractall(temp, filter="data")
        seven = temp / "7zip/bin/7za.exe"
        for tool in (NSIS, PLUGINS):
            subprocess.run([seven, "x", tools[tool[0]], "-o" + str(temp / tool[0]), "-bso0", "-bsp0"], check=True)
        # In parts of 64 MB that do not depend on each other, so that several are unpacked at the same time.
        payload = temp / "studio.7z"
        packing = ["-t7z", "-mx=5", "-m0=lzma2:d=32m:c=64m", "-mmt=16", "-mtc=off", "-mta=off", "-bso0", "-bsp0"]
        subprocess.run([seven, "a", *packing, payload, "."], cwd=app, check=True)
        size = sum(file.stat().st_size for file in app.rglob("*") if file.is_file())
        options = {
            "PAYLOAD": payload,
            "PLUGINS": temp / PLUGINS[0] / "plugins/x86-unicode",
            "OUTPUT": installer,
            "ICON": HERE / "icons/studio.ico",
            "VERSION": version.split("-")[0],
            "INSTALLED_KB": size // 1024,
            "NEEDED_MB": (size + payload.stat().st_size) // 1_000_000 + 100,
        }
        defines = [*(["/DTRIAL"] if trial else []), *("/D%s=%s" % option for option in options.items())]
        subprocess.run([temp / NSIS[0] / "Bin/makensis.exe", "/V2", "/INPUTCHARSET", "UTF8", *defines, HERE / "windows.nsi"], check=True)


def make_installer(app, output, name, system, version, args):
    if system == "win":
        installer = output / (name + ".exe")
        make_windows_installer(app, installer, version, args.trial)
    elif system == "mac":
        installer = output / (name + ".dmg")
        with tempfile.TemporaryDirectory(dir=output) as temp:
            volume = Path(temp)
            shutil.copytree(app, volume / (NAME + ".app"), symlinks=True)
            (volume / "Applications").symlink_to("/Applications")
            subprocess.run(["hdiutil", "create", "-volname", NAME, "-srcfolder", temp, "-format", "UDZO", "-ov", str(installer)], check=True)
    else:
        installer = output / (name + ".tar.gz")
        with tarfile.open(installer, "w:gz") as tar:
            tar.add(app, arcname=NAME)
    return installer


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--runtime", type=Path, help="A runtime made by Grotto's stage-studio-native.mjs, in place of the published one")
    parser.add_argument("--pack-runtime", action="store_true", help="Only pack that runtime for publishing, and note it in runtime.json")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--dir", action="store_true", help="Stop at the folder with the app, without an installer")
    parser.add_argument("--trial", action="store_true", help="A Windows installer that stays apart from an installed Studio")
    args = parser.parse_args()
    system = {"Windows": "win", "Darwin": "mac", "Linux": "linux"}[platform.system()]
    arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "x64"
    version = tomllib.loads((HERE / "Cargo.toml").read_text())["package"]["version"]
    if args.pack_runtime and not args.runtime:
        parser.error("--pack-runtime needs --runtime")
    runtime = args.runtime.resolve(strict=True) if args.runtime else published_runtime(version)
    for file in RUNTIME:
        if not (runtime / file).is_file():
            raise RuntimeError("The Studio runtime is missing " + file)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if args.pack_runtime:
        print(pack_runtime(runtime, output, version))
        return
    name = "-".join(["Grotto-Studio-Local", version, *(["mac"] if system == "mac" else []), arch])
    app = output / (name + ".app" if system == "mac" else name)
    assemble(app, runtime, system, arch, version)
    print(app if args.dir else make_installer(app, output, name + ("-trial" if args.trial else ""), system, version, args))


if __name__ == "__main__":
    main()
