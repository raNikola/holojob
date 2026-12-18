#!/usr/bin/env python3
"""What grows under a data folder, and the limit each thing has today. Sizes and counts only: nothing is opened, nothing is written, and no file name
is printed (names under profile, applications and resumes can be personal).

    list-data-growth.py --data-dir DIR
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# (path under the data folder, the limit today). A folder is the sum of everything in it; `db/holojob.db` includes its -wal and -shm files.
KNOWN = (
    ("db/holojob.db", "no limit (grows with the stores it holds)"),
    ("db/snapshots", "bounded: last 1 cutover, last 3 recalculate"),
    ("jobs/job_history.json", "closed ads leave after 90 days; frozen once the database is master"),
    ("jobs/scored_jobs.json", "one row per active ad; frozen once the database is master"),
    ("jobs/filtered_ads.json", "frozen once the database is master"),
    ("jobs/discovered_jobs.json", "one row per active ad"),
    ("jobs/staging", "the last three runs"),
    ("analytics/runs", "records and event logs kept 90 days"),
    ("analytics/user-signals.jsonl", "no limit"),
    ("analytics/experiments", "no limit (written by measurement scripts)"),
    ("ai/usage-ledger.jsonl", "no limit; frozen once the database is master"),
    ("ai/findings", "no limit"),
    ("cache/fit3.json", "no limit (paid answers)"),
    ("cache/jobops-fit.json", "no limit (paid answers)"),
    ("cache/qualification.json", "no limit (paid answers)"),
    ("cache/fit-assessments.json", "no limit"),
    ("cache/llm_fit.json", "no limit"),
    ("cache/requirement-frames.json", "no limit"),
    ("cache/engine.json", "no limit"),
    ("cache/repos", "no limit (project scan copies)"),
    ("applications/files", "no limit (attachments the owner added)"),
    ("resumes", "no limit (generated files)"),
    ("profile/cvs", "no limit (uploaded CVs)"),
    ("backups/auto", "bounded: 10 versions per file, 3 for scored_jobs"),
    ("backups", "on request: Settings, Old backups (includes backups/auto above)"),
)


def measure(path: Path) -> tuple[int, int]:
    """(bytes, files); symlinks are not followed."""
    if path.is_symlink() or not path.exists():
        return 0, 0
    if path.is_file():
        return path.stat().st_size, 1
    total = count = 0
    for folder, _, names in os.walk(path):
        for name in names:
            total += (Path(folder) / name).lstat().st_size
            count += 1
    return total, count


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    a = p.parse_args(argv)
    if not a.data_dir.is_dir():
        print(f"no such data folder: {a.data_dir}", file=sys.stderr)
        return 2
    print(f"data dir: {a.data_dir.resolve()}\n\n{'bytes':>14} {'files':>7}  item - limit today")
    for rel, limit in KNOWN:
        bytes_, files = measure(a.data_dir / rel)
        if rel == "db/holojob.db":
            for side in ("-wal", "-shm"):
                extra = measure(a.data_dir / (rel + side))
                bytes_, files = bytes_ + extra[0], files + extra[1]
        if files:
            print(f"{bytes_:>14} {files:>7}  {rel} - {limit}")
    print(f"\n{'bytes':>14} {'files':>7}  folder (everything in it)")
    for child in sorted(a.data_dir.iterdir()):
        if child.is_dir() and not child.is_symlink():
            bytes_, files = measure(child)
            print(f"{bytes_:>14} {files:>7}  {child.name if child.name.isalpha() else '(other folder)'}")
    bytes_, files = measure(a.data_dir)
    print(f"{bytes_:>14} {files:>7}  total")
    return 0


if __name__ == "__main__":
    sys.exit(main())
