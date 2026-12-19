"""Refresh the shadow tables of stage 3 from the JSON files now (SQLITE_MIGRATION_PLAN section 7, step 3). Owner-run; also done after every run once a flag says shadow.

    HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/shadow_refresh.py [--store job_history ...]
    .venv/bin/python scripts/store_cutover.py flag job_history shadow --confirm     # turn the shadow on for a store (json turns it off)

Takes the pipeline lock (a run in progress refuses). Prints counts, seconds, peak memory and the data dir; never a value.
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

from job_scoring import pipeline_lock  # noqa: E402
from storage import shadow, storage_config  # noqa: E402
from storage.cutover import lock_file  # noqa: E402

START = time.monotonic()

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--store", action="append", choices=sorted(shadow.FLAGS), help="default: every store whose flag is shadow")
    a = p.parse_args()
    print(f"data dir: {a.data_dir.resolve()}", file=sys.stderr)
    lock = pipeline_lock.acquire(path=lock_file(a.data_dir))
    if lock is None:
        print(f"refused: {pipeline_lock.BUSY_MESSAGE}", file=sys.stderr)
        sys.exit(1)
    lock.data_dir = None  # this command refreshes itself; its release must not do it a second time
    try:
        flags = a.store or shadow.enabled(a.data_dir)
        off = [f for f in flags if storage_config.backend(a.data_dir, f) != "shadow"]
        if off:
            print(f"refused: the flag of {', '.join(off)} is not shadow (store_cutover.py flag STORE shadow --confirm)", file=sys.stderr)
            sys.exit(1)
        results = shadow.refresh(a.data_dir, flags)
    finally:
        lock.release()
    print(json.dumps({"results": results, "wall_seconds": round(time.monotonic() - START, 2), "peak_rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)}, indent=2))
    sys.exit(0 if all(r["result"] in ("refreshed", "unchanged") for r in results) and results else 1)
