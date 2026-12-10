"""Assemble a portable Windows x64 distribution from Maven output and vendor ZIPs."""
import argparse
from pathlib import Path
from shutil import copy2, copytree
import subprocess
import os
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent


def extract_prefix(archive, prefix, destination):
    with ZipFile(archive) as source:
        for entry in source.infolist():
            if entry.is_dir() or not entry.filename.startswith(prefix):
                continue
            target = (destination / entry.filename[len(prefix):]).resolve()
            if not target.is_relative_to(destination.resolve()):
                raise ValueError("Unexpected archive path")
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.open(entry) as src, target.open("wb") as dst:
                from shutil import copyfileobj
                copyfileobj(src, dst)


def package(jre, vlc, output):
    with TemporaryDirectory() as stage:
        app = Path(stage) / "VintLens"
        app.mkdir()
        with ZipFile(jre) as archive:
            runtime, = [name.removesuffix("bin/javaw.exe") for name in archive.namelist() if name.endswith("/bin/javaw.exe")]
        extract_prefix(jre, runtime, app / "runtime")
        extract_prefix(vlc, "build/x64/", app / "vlc")
        with ZipFile(vlc) as archive:
            for name in archive.namelist():
                if Path(name).name.lower().startswith(("copying", "license", "notice")) and not name.startswith("build/"):
                    (app / ("VLC-" + Path(name).name)).write_bytes(archive.read(name))
        for name in ("libvlc.dll", "libvlccore.dll", "plugins/access/liblive555_plugin.dll"):
            if not (app / "vlc" / name).is_file():
                raise ValueError("Incomplete VLC runtime: " + name)
        copytree(ROOT / "target/lib", app / "lib")
        copy2(ROOT / "target/VintLens.jar", app)
        copy2(ROOT / "README.md", app)
        subprocess.run(["go", "build", "-trimpath", "-ldflags=-H=windowsgui -s -w",
                        "-o", str(app / "VintLens.exe"), str(ROOT / "launcher/main.go")],
                       check=True, env={**os.environ, "GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0"})
        with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=5) as archive:
            for file in sorted(app.rglob("*")):
                if file.is_file():
                    archive.write(file, file.relative_to(app.parent))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("jre", type=Path)
    parser.add_argument("vlc", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    package(args.jre, args.vlc, args.output)
