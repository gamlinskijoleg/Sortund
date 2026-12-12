"""Size and permission report of a built APK (used by .github/workflows/pipeline.yml, job android-build).

Usage: apk-report.py <apk> [<previous release size in bytes>]

Prints a Markdown report (and appends it to $GITHUB_STEP_SUMMARY): total size and the change
against the previous release, compressed size by part (native libraries, JS bundle, dex, resources,
fonts...), the largest files and the permissions from the manifest (`aapt2 dump permissions`,
taken from the newest Android build-tools in $ANDROID_HOME). A new permission or a jump in size
is then visible on the run page without downloading the APK.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

MB = 1024 * 1024
TOP_FILES = 12
TIMEOUT_S = 120

# First matching prefix names the part (checked in order).
PARTS = (
    ("lib/", "native libraries"),
    ("assets/index.android.bundle", "JS bundle (Hermes)"),
    ("classes", "dex (Java/Kotlin)"),
    ("resources.arsc", "resources.arsc"),
    ("res/", "res/"),
    ("assets/fonts/", "fonts"),
    ("assets/", "other assets"),
    ("META-INF/", "signature, metadata"),
)


def part_of(name: str) -> str:
    for prefix, part in PARTS:
        if name.startswith(prefix):
            return part
    return "other"


def mb(size: int) -> str:
    return f"{size / MB:.2f} MB"


def aapt2() -> str | None:
    home = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if home:
        tools = sorted(
            (Path(home) / "build-tools").glob("*/aapt2*"),
            key=lambda p: [int(n) for n in re.findall(r"\d+", p.parent.name)],
        )
        if tools:
            return str(tools[-1])
    return shutil.which("aapt2")


def permissions(apk: Path) -> list[str]:
    tool = aapt2()
    if tool is None:
        return ["(aapt2 not found)"]
    out = subprocess.run(  # noqa: S603 - fixed argument list, the APK path comes from the workflow
        [tool, "dump", "permissions", str(apk)], capture_output=True, text=True, timeout=TIMEOUT_S, check=False
    ).stdout
    found = re.findall(r"uses-permission(?:-sdk-23)?: name='([^']+)'(?: maxSdkVersion='(\d+)')?", out)
    return sorted(f"{name} (maxSdk {max_sdk})" if max_sdk else name for name, max_sdk in found)


def build(apk: Path, previous: int | None) -> str:
    total = apk.stat().st_size
    with zipfile.ZipFile(apk) as archive:
        entries = [i for i in archive.infolist() if not i.is_dir()]
    by_part: defaultdict[str, int] = defaultdict(int)
    for entry in entries:
        by_part[part_of(entry.filename)] += entry.compress_size

    change = ""
    if previous:
        delta = total - previous
        change = f" ({'+' if delta >= 0 else '-'}{mb(abs(delta))} against the previous release, {mb(previous)})"
    lines = [f"### APK: {apk.name}", "", f"**{mb(total)}**{change}", ""]
    lines += ["| Part | Compressed |", "| --- | ---: |"]
    lines += [f"| {part} | {mb(size)} |" for part, size in sorted(by_part.items(), key=lambda kv: -kv[1])]
    lines += [
        "",
        f"Largest files (of {len(entries)}):",
        "",
        "| File | Compressed | Uncompressed |",
        "| --- | ---: | ---: |",
    ]
    largest = sorted(entries, key=lambda e: -e.compress_size)[:TOP_FILES]
    lines += [f"| `{e.filename}` | {mb(e.compress_size)} | {mb(e.file_size)} |" for e in largest]
    perms = permissions(apk)
    lines += ["", f"| Permissions ({len(perms)}) |", "| --- |"]
    lines += [f"| `{p}` |" for p in perms]
    return "\n".join(lines) + "\n"


def main() -> int:
    args = sys.argv[1:]
    if not args:
        sys.stderr.write(__doc__ or "")
        return 2
    apk = Path(args[0])
    previous = int(args[1]) if args[1:] and args[1].isdigit() else None
    report = build(apk, previous)
    sys.stdout.write(report)
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(path).open("a", encoding="utf-8") as fh:
            fh.write(report + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
