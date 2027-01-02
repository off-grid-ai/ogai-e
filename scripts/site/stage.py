#!/usr/bin/env python3
"""Gather the repo's own docs into .site-src/ for mkdocs, unchanged.

The copy stays where it is written (README.md, docs/, benchmarks/, packages/*/README.md); this only copies it into
one folder so mkdocs can build it. benchmarks/README.md becomes benchmarks/results.md because benchmarks/index.html,
the interactive dashboard, is served as it is at /benchmarks/. Link fixes happen at build time in hooks.py.
"""

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".site-src"
SKIP_SUFFIXES = {".py", ".pyc"}


def copy(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dest)


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    copy(ROOT / "README.md", OUT / "index.md")
    for f in sorted((ROOT / "docs").rglob("*.md")):
        copy(f, OUT / f.relative_to(ROOT))
    for f in sorted((ROOT / "docs/media/build").glob("*.webp")):
        copy(f, OUT / f.relative_to(ROOT))
    for f in sorted((ROOT / "benchmarks").rglob("*")):
        if f.is_dir() or f.suffix in SKIP_SUFFIXES or "__pycache__" in f.parts:
            continue
        rel = f.relative_to(ROOT)
        if rel.as_posix() == "benchmarks/README.md":
            rel = Path("benchmarks/results.md")
        copy(f, OUT / rel)
    # Only the package READMEs: RUNTIMES.md is a routing plan, not reader docs.
    for f in sorted((ROOT / "packages").glob("*/README.md")):
        copy(f, OUT / f.relative_to(ROOT))
    copy(ROOT / "scripts/site/extra.css", OUT / "assets/extra.css")
    # Brand files: logo tiles, favicon and the Geist fonts (OFL, licence alongside).
    shutil.copytree(ROOT / "scripts/site/assets", OUT / "assets", dirs_exist_ok=True)


if __name__ == "__main__":
    main()
