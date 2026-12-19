"""Owner-run switch of AI Memory to the server (docs/plans/ai-memory-server.md). Counts only; nothing is printed from the document.

    env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/ai_memory_cutover.py             # what it would do (writes nothing)
    env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/ai_memory_cutover.py --confirm   # set the flag: the server holds AI Memory from now on
    ... ai_memory_cutover.py --rollback-check                                                          # writes data/ai/ai-memory.json.rollback-check, verifies it, removes it when it verified; flips nothing
    ... ai_memory_cutover.py --rollback --confirm                                                      # writes data/ai/ai-memory.json.from-db, verifies it, flag back to json

There is no file to import: the browser holds AI Memory until now, and each browser's copy comes in through Settings > Data & backups > Data migration.
Run scripts/migrate_sqlite.py first. Stop the server first, and let any run finish: the pipeline lock is taken.
"""

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
from job_scoring import pipeline_lock  # noqa: E402
from storage import ai_memory_repo, cutover, storage_config  # noqa: E402

ROLLBACK_CHECK = ".rollback-check"
FROM_DB = ".from-db"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--confirm", action="store_true")
    g = p.add_mutually_exclusive_group()
    g.add_argument("--rollback", action="store_true")
    g.add_argument("--rollback-check", action="store_true")
    a = p.parse_args(argv)
    print(f"data dir: {a.data_dir.resolve()}", file=sys.stderr)
    try:
        flag = storage_config.backend(a.data_dir, "ai_memory")
        if not a.confirm and not a.rollback_check:
            what = "export AI Memory, verify it and set the flag back to json" if a.rollback else "set the flag: the server holds AI Memory"
            print(json.dumps({"would": what, "flag_now": flag, "needs": "--confirm, server stopped, no run in progress"}))
            return 0
        lock = pipeline_lock.acquire(path=cutover.lock_file(a.data_dir))
        if lock is None:
            print(f"refused: {pipeline_lock.BUSY_MESSAGE}", file=sys.stderr)
            return 1
        try:
            if a.rollback or a.rollback_check:
                if flag != "sqlite":
                    print("refused: the server does not hold AI Memory; nothing to roll back", file=sys.stderr)
                    return 1
                report = ai_memory_repo.export(a.data_dir, ROLLBACK_CHECK if a.rollback_check else FROM_DB)
                if not report["verified"]:
                    print("refused: the export did not match the database; the flag was not changed", file=sys.stderr)
                    return 1
                if a.rollback_check and report["file"]:  # the check is the answer; its file is removed once it has proved right
                    (a.data_dir / "ai" / report["file"]).unlink()
                    report["removed"] = report["file"]
                if a.rollback:
                    storage_config.set_backend(a.data_dir, "ai_memory", "json")
                    report["flag"] = "json"
                print(json.dumps(report, indent=2))
                return 0
            try:
                ai_memory_repo.read_row(a.data_dir)  # the database and its table exist and are current
            except Exception as err:  # a missing database, an old schema or an SQLite error: all refusals
                print(f"refused: {err} (run scripts/migrate_sqlite.py first)", file=sys.stderr)
                return 1
            storage_config.set_backend(a.data_dir, "ai_memory", "sqlite")
            print(json.dumps({"flag": "sqlite"}))
            return 0
        finally:
            lock.release()
    except storage_config.StorageConfigError as err:
        print(f"refused: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
