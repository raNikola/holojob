"""Bring a database up to the current schema (the only migration path: Node refuses an out-of-date database). A non-empty database gets a
verified snapshot first (data/db/snapshots/); if that fails, nothing is migrated. Prints versions and counts only.

    .venv/bin/python scripts/migrate_sqlite.py [--db data/db/holojob.db]
"""

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from storage import MigrationBlocked, connect  # noqa: E402
from storage.migrate import load_migrations, pending_versions  # noqa: E402

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data") / "db" / "holojob.db")
    args = parser.parse_args()
    if not args.db.exists():
        print(f"no database at {args.db.name}: nothing to migrate")
        sys.exit(0)
    conn = connect(args.db, run_migrations=False)
    pending = pending_versions(conn, load_migrations())
    conn.close()
    if not pending:
        print("schema is current")
        sys.exit(0)
    try:
        connect(args.db).close()
    except MigrationBlocked as err:
        print(f"refused: {err}", file=sys.stderr)
        sys.exit(1)
    print(f"migrated: {pending}")
