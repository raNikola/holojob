"""Owner-run cutover of one store to the database (docs/redesign/SQLITE_MIGRATION_PLAN.md section 7). Counts and hashes only.

    HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/store_cutover.py cutover job_state --confirm
    ... store_cutover.py rollback-check job_state          # writes <file>.rollback-check, verifies it against the database, removes it when it verified; flips nothing
    ... store_cutover.py rollback job_state --confirm      # verified export becomes the file, the frozen one is kept as <file>.pre-cutover, the flag goes to json
    ... store_cutover.py flag job_state json               # the bare flag (storage.json); sqlite only through `cutover`, except ad_owner_data (no file to import):
    ... store_cutover.py cutover-retired --confirm            # every store not yet in the database, the profile and the owner data included

Stop the server first (a request in flight is not protected), and let any run finish: the pipeline lock is taken. Without --confirm `cutover` only says what it would do.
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

sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
from storage import cutover, storage_config, wal_guard  # noqa: E402

START = time.monotonic()
FLAG_ONLY_STORES = ("ad_owner_data",)  # stores with no JSON master file: the bare flag is the whole switch (after the table exists)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=("cutover", "cutover-retired", "rollback-check", "rollback", "flag"))
    p.add_argument("store", nargs="?", choices=sorted(set(cutover.STORES) | set(storage_config.STORES)))
    p.add_argument("value", nargs="?", choices=("json", "sqlite", "shadow"))
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--confirm", action="store_true")
    p.add_argument("--image", default=os.environ.get("HOLOJOB_IMAGE") or wal_guard.DEFAULT_IMAGE, help="the image whose own SQLite is checked before a cutover")
    p.add_argument("--allow-affected-sqlite", metavar="REASON", help="override the SQLite version guard (leaves an Activity warning; never put this in a deploy block)")
    p.add_argument("--allow-missing", action="store_true", help="the store's file may be absent (the store is really empty)")
    a = p.parse_args(argv)
    print(f"data dir: {a.data_dir.resolve()}", file=sys.stderr)
    if (a.store is None) != (a.command == "cutover-retired"):
        p.error("cutover-retired takes no store; every other command needs one")
    try:
        if a.command == "cutover-retired":
            if not a.confirm:
                print(json.dumps({"would": "cut over every retired store not yet on sqlite", "flags_now": {n: storage_config.backend(a.data_dir, n) for n in storage_config.RETIRED},
                                  "needs": "--confirm, server stopped, no run in progress"}))
                return 0
            report = cutover.cutover_retired(a.data_dir, a.image)
        elif a.command == "cutover":
            if not a.confirm:
                print(json.dumps({"would": f"cutover {a.store}", "flag_now": storage_config.backend(a.data_dir, a.store), "needs": "--confirm, server stopped, no run in progress"}))
                return 0
            report_guard = None
            try:
                report_guard = wal_guard.check(a.data_dir, a.image)
            except wal_guard.WalGuardRefused as err:
                if not a.allow_affected_sqlite:
                    print(f"refused: {err}", file=sys.stderr)
                    return 1
                print(f"warning: overridden: {err}", file=sys.stderr)
                print(f"activity warning recorded: run {wal_guard.record_override(a.data_dir, a.allow_affected_sqlite, str(err))}", file=sys.stderr)
            report = cutover.cutover(a.data_dir, a.store, allow_missing=a.allow_missing)
            report["sqlite_guard"] = report_guard or "overridden"
        elif a.command == "rollback-check":
            report = cutover.rollback_check(a.data_dir, a.store)
        elif a.command == "rollback":
            if not a.confirm:
                print(json.dumps({"would": f"rollback {a.store}", "flag_now": storage_config.backend(a.data_dir, a.store), "needs": "--confirm, server stopped, no run in progress"}))
                return 0
            report = cutover.rollback(a.data_dir, a.store)
        else:
            if a.value is None or not a.confirm:
                print("flag needs a value (json|sqlite) and --confirm", file=sys.stderr)
                return 2
            if a.value == "sqlite" and a.store in FLAG_ONLY_STORES:  # no JSON file to import: the table starts empty and the browser's data comes in through the app's verified import
                from storage.connect import connect
                conn = connect(storage_config.database_path(a.data_dir), run_migrations=False) if storage_config.database_path(a.data_dir).exists() else None
                try:
                    has_table = conn is not None and conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ad_owner_data'").fetchone() is not None
                finally:
                    if conn is not None:
                        conn.close()
                if not has_table:
                    print("refused: the database has no ad_owner_data table: run scripts/migrate_sqlite.py first", file=sys.stderr)
                    return 2
            elif a.value == "sqlite":  # a bare flag would make an empty or stale database the master: only `cutover` (import, verify, flip) may do that
                print("refused: a store becomes master only through `cutover`", file=sys.stderr)
                return 2
            try:
                storage_config.set_backend(a.data_dir, a.store, a.value)
            except ValueError as err:
                print(f"refused: {err}", file=sys.stderr)
                return 2
            report = {"store": a.store, "flag": a.value}
    except (cutover.CutoverRefused, storage_config.StorageConfigError, wal_guard.WalGuardRefused) as err:
        print(f"refused: {err}", file=sys.stderr)
        return 1
    report["wall_seconds"] = round(time.monotonic() - START, 2)
    report["peak_rss_mb"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)
    print(json.dumps(report, indent=2, default=str))
    ok = report.get("verified", {"ok": True}).get("ok", True) if isinstance(report.get("verified", {}), dict) else True
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
