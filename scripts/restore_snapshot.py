"""Owner-run: put a database snapshot back as the live database (docs/redesign/SQLITE_MIGRATION_PLAN.md section 19). Counts only.

    HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/restore_snapshot.py data/db/snapshots/recalculate-<stamp>.db --confirm

Stop the server first and let any run finish (the pipeline lock is taken and refuses while a run holds it). The snapshot is verified before anything moves; the live
database is kept beside it as holojob.db.pre-restore-<UTC>, never deleted. Without --confirm it only says what it would do.
"""

import argparse
import json
import os
import resource
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from storage import restore  # noqa: E402

START = time.monotonic()


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("snapshot", type=Path)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--confirm", action="store_true")
    a = p.parse_args(argv)
    print(f"data dir: {a.data_dir.resolve()}", file=sys.stderr)
    if not a.confirm:
        print(json.dumps({"would": "restore", "snapshot": a.snapshot.name, "needs": "--confirm, server stopped, no run in progress"}))
        return 0
    try:
        report = restore.restore(a.data_dir, a.snapshot)
    except restore.RestoreRefused as err:
        print(f"refused: {err}", file=sys.stderr)
        return 1
    report["wall_seconds"] = round(time.monotonic() - START, 2)
    report["peak_rss_mb"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
