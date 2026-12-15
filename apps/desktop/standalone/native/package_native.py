"""Package the Rust Studio window, Grotto's released authoring runtime and the official Codex CLI."""
import argparse
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parent))
from package import ASSETS, CODEX, NOTICES, fetch

VERSION = "0.3.0-preview.1"
NODE = "26.14.0"
NODE_ARCHIVES = {
    ("win", "x64"): ("win-x64.zip", "3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c"),
    ("mac", "arm64"): ("darwin-arm64.tar.gz", "1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe"),
    ("mac", "x64"): ("darwin-x64.tar.gz", "beb83702da2b17cef03a9b714ece776ccdc4cc424c21d6403e4f5d12d9a74ce8"),
    ("linux", "x64"): ("linux-x64.tar.xz", "9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1"),
}

def package():
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime", type=Path, required=True, help="Extracted Grotto Studio authoring runtime")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--makensis", default="makensis")
    parser.add_argument("--dir", action="store_true", help="Stage the complete runnable application only")
    args = parser.parse_args()
    system = {"Windows":"win", "Darwin":"mac", "Linux":"linux"}[platform.system()]
    arch = "arm64" if platform.machine().lower() in ("arm64","aarch64") else "x64"
    runtime = args.runtime.resolve(strict=True)
    for file in ("viewport/grotto_wasm_bg.wasm","viewport/surface.js","viewport/surface.css","services/studio-local/src/gateway/world-editor.js"):
        if not (runtime/file).is_file(): raise RuntimeError("The Studio runtime is missing "+file)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    name = "Grotto-Studio-Local-"+VERSION+"-"+arch
    app = output / (name+".app" if system=="mac" else name)
    app.mkdir(exist_ok=True)
    if system=="mac":
        binaries = app/"Contents/MacOS"
        resources = app/"Contents/Resources/resources"
    else:
        binaries = app
        resources = app/"resources"
    resources.mkdir(parents=True, exist_ok=True)
    binaries.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get("GROTTO_STUDIO_BUILD_CACHE") or Path(os.environ.get("LOCALAPPDATA") or Path.home()/".cache")/"GrottoStudioBuildCache")
    cache.mkdir(parents=True, exist_ok=True)
    target_dir = Path(os.environ.get("CARGO_TARGET_DIR") or HERE/"target").resolve()
    subprocess.run(["cargo", "build","--release","--locked","--target-dir",str(target_dir)],cwd=HERE,check=True)
    binary = "grotto-studio-local"+(".exe" if system=="win" else "")
    shutil.copy2(target_dir/"release"/binary, binaries/binary)
    for file in ("host.cjs","library.cjs","claude-tools.cjs"):
        shutil.copy2(HERE/file,resources/file)
    shutil.copy2(HERE.parent/"app/codex.cjs",resources/"codex.cjs")
    shutil.copytree(HERE/"web",resources/"web",dirs_exist_ok=True)
    shutil.copy2(HERE.parents[3]/"apps/web/public/icon-192x192.png",resources/"web/brand.png")
    shutil.copy2(HERE.parents[3]/"LICENSE",resources/"CLIENT-LICENSE")
    shutil.copytree(runtime,resources/"runtime",dirs_exist_ok=True)
    target, digest = ASSETS[(system,arch)]
    codex_cache = cache/("codex-"+CODEX)
    codex_cache.mkdir(exist_ok=True)
    archive = "codex-package-"+target+".tar.gz"
    dest = resources/"codex"
    with tarfile.open(fetch(codex_cache, archive, "https://github.com/openai/codex/releases/download/rust-v"+CODEX+"/"+archive, digest)) as tar:
        tar.extractall(dest,filter="data")
    for file,digest in NOTICES.items():
        shutil.copy2(fetch(codex_cache,file,"https://raw.githubusercontent.com/openai/codex/rust-v"+CODEX+"/"+file,digest),dest/file)
    suffix, digest = NODE_ARCHIVES[(system, arch)]
    archive = "node-v"+NODE+"-"+suffix
    bundle = fetch(cache,archive,"https://nodejs.org/dist/v"+NODE+"/"+archive,digest)
    if system == "win":
        folder = archive.removesuffix(".zip")+"/"
        with zipfile.ZipFile(bundle) as z:
            for source, local in (("node.exe","node.exe"),("LICENSE","NODE-LICENSE")):
                with z.open(folder+source) as f, (resources/local).open("wb") as out: shutil.copyfileobj(f,out)
    else:
        with tarfile.open(bundle) as tar:
            entries = tar.getmembers()
            for suffix, local in (("/bin/node","node"),("/LICENSE","NODE-LICENSE")):
                item = next(m for m in entries if m.isfile() and m.name.count("/")==suffix.count("/") and m.name.endswith(suffix))
                with tar.extractfile(item) as f, (resources/local).open("wb") as out: shutil.copyfileobj(f,out)
            (resources/"node").chmod(0o755)
    if system=="mac":
        import plistlib
        with (app/"Contents/Info.plist").open("wb") as f: plistlib.dump({
            "CFBundleName":"Grotto Studio Local","CFBundleIdentifier":"xyz.enterthegrotto.studio.local","CFBundlePackageType":"APPL",
            "CFBundleExecutable":binary,"CFBundleShortVersionString":"0.3.0","CFBundleVersion":"3001",
            "CFBundleURLTypes":[{"CFBundleURLSchemes":["grotto-studio-local"]}],"NSHighResolutionCapable":True,
        },f)
        subprocess.run(["codesign","--force","--deep","--sign","-",str(app)],check=True)
    if args.dir: return print(app)
    if system=="win":
        icon = HERE.parents[3]/"apps/web/public/favicon.ico"
        subprocess.run([args.makensis,"/V2","/DAPPDIR="+str(app),"/DOUTPUT="+str(output/(name+".exe")),
                        "/DVERSION="+VERSION,"/DICON="+str(icon),str(HERE/"windows.nsi")],check=True)
    elif system=="mac":
        with tempfile.TemporaryDirectory(dir=output) as temp:
            volume=Path(temp)
            shutil.copytree(app,volume/"Grotto Studio Local.app",symlinks=True)
            (volume/"Applications").symlink_to("/Applications")
            subprocess.run(["hdiutil","create","-volname","Grotto Studio Local","-srcfolder",temp,"-format","UDZO","-ov",str(output/(name+".dmg"))],check=True)
    else:
        with tarfile.open(output/(name+".tar.gz"),"w:gz") as tar: tar.add(app,arcname="Grotto Studio Local")

if __name__ == "__main__":
    package()
