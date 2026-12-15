"""Every process that writes to the database records which SQLite library it runs on, once per process start (not per connect()): one row per runtime, origin
and version in `db_writers`, one line in the log. `store_cutover.py` reads the rows before a new master cutover (python/storage/wal_guard.py)."""

from __future__ import annotations

import logging
import os
import sqlite3
import sys
from datetime import datetime, timezone

from .sqlite_guard import describe, is_affected

log = logging.getLogger("holojob.storage")
_recorded = False


def origin() -> str:
    return "container" if os.path.exists("/run/.containerenv") or os.path.exists("/.dockerenv") else "host"


def record_once(conn: sqlite3.Connection) -> None:
    """Best effort and never an error of the caller: a writer that cannot record itself still works (the cutover then has the image's own check)."""
    global _recorded
    if _recorded:
        return
    try:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_writers'").fetchone():
            return  # not migrated yet: a later connect of this process records
        version = sqlite3.sqlite_version
        now = datetime.now(timezone.utc).isoformat()
        busy = conn.execute("PRAGMA busy_timeout").fetchone()[0]
        conn.execute("PRAGMA busy_timeout = 1000")
        try:
            conn.execute(
                "INSERT INTO db_writers (runtime, origin, sqlite_version, affected, first_seen, last_seen, starts, last_process) VALUES ('python', ?, ?, ?, ?, ?, 1, ?)"
                " ON CONFLICT (runtime, origin, sqlite_version) DO UPDATE SET last_seen = excluded.last_seen, starts = starts + 1, last_process = excluded.last_process",
                (origin(), version, int(is_affected(version)), now, now, os.path.basename(sys.argv[0] or "python")[:80]))
        finally:
            conn.execute(f"PRAGMA busy_timeout = {int(busy)}")
        _recorded = True
        (log.warning if is_affected(version) else log.info)("python writer on %s: %s", origin(), describe(version))
        if is_affected(version):
            print(f"warning: {describe(version)}; this process writes to the database (python, {origin()})", file=sys.stderr)
    except Exception:  # noqa: BLE001, S110
        pass


def rows(conn: sqlite3.Connection) -> list[dict]:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_writers'").fetchone():
        return []
    return [dict(r) for r in conn.execute("SELECT runtime, origin, sqlite_version, affected, first_seen, last_seen, starts FROM db_writers ORDER BY runtime, origin, sqlite_version")]
