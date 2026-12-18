#!/usr/bin/env python3
"""Leftovers of the SQLite migration in a data folder: counts, sizes and file names only (nothing is opened).

    list-cutover-leftovers.py --data-dir DIR                              # read only
    list-cutover-leftovers.py --data-dir DIR --delete CATEGORY --confirm  # removes that category only
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FOLDERS = ("db", "jobs", "cache", "applications", "ai", "analytics")  # direct children only: db/snapshots is never looked into

CATEGORIES = {
    "import-database": (lambda n: n == "holojob.db.new" or n.startswith("holojob.db.new-"), "the trial database of import_to_sqlite.py; nothing reads it once the stores are cut over"),
    "from-db": (lambda n: n.endswith(".from-db"), "copies written by export_from_sqlite.py for comparison; nothing reads them"),
    "pre-cutover": (lambda n: n.endswith(".pre-cutover"), "the frozen JSON a rollback moved aside (rollback refuses while one exists); keep until stage 7 is deployed"),
    "rollback-check": (lambda n: n.endswith(".rollback-check"), "output of a rollback check that did not verify, or from before the check removed its own"),
}


def size_of(path: Path) -> int:
    if not path.is_dir():
        return path.lstat().st_size
    return sum((Path(folder) / name).lstat().st_size for folder, _, names in os.walk(path) for name in names)


def find(data_dir: Path) -> dict[str, list[Path]]:
    found: dict[str, list[Path]] = {name: [] for name in CATEGORIES}
    for folder in FOLDERS:
        base = data_dir / folder
        if base.is_symlink() or not base.is_dir():
            continue
        for path in sorted(base.iterdir()):
            if path.is_symlink():
                continue
            for name, (matches, _) in CATEGORIES.items():
                if matches(path.name):
                    found[name].append(path)
                    break
    return found


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--delete", choices=sorted(CATEGORIES), help="remove this category only")
    p.add_argument("--confirm", action="store_true", help="required with --delete")
    a = p.parse_args(argv)
    if not a.data_dir.is_dir():
        print(f"no such data folder: {a.data_dir}", file=sys.stderr)
        return 2
    found = find(a.data_dir)
    print(f"data dir: {a.data_dir.resolve()}")
    if a.delete:
        if not a.confirm:
            print(f"refused: --delete {a.delete} removes {len(found[a.delete])} item(s); add --confirm", file=sys.stderr)
            return 2
        for path in found[a.delete]:
            bytes_ = size_of(path)
            shutil.rmtree(path) if path.is_dir() else path.unlink()
            print(f"removed {path.relative_to(a.data_dir)} ({bytes_} bytes)")
        print(f"{a.delete}: removed {len(found[a.delete])} item(s)")
        return 0
    for name, (_, note) in CATEGORIES.items():
        sizes = [(path, size_of(path)) for path in found[name]]
        print(f"\n{name}: {len(sizes)} item(s), {sum(s for _, s in sizes)} bytes - {note}")
        for path, bytes_ in sizes:
            print(f"  {bytes_:>12}  {path.relative_to(a.data_dir)}{'/' if path.is_dir() else ''}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
