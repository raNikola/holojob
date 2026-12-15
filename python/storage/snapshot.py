"""App-level database snapshots (SQLITE_MIGRATION_PLAN section 7, "Rules added by the owner").

A snapshot is VACUUM INTO a new file: a consistent copy of a live WAL database (`cp` is not safe). Two groups, kept separately:
  "cutover"     before a schema change or a store cutover, keep the last 1
  "recalculate" before a Recalculate, keep the last 3
An older valid snapshot is never removed until the new one exists and is verified: opened read-only, PRAGMA integrity_check is `ok`, and its
table row counts equal the live database's at the moment of the copy. A failed snapshot leaves every older one alone, removes its own
partial file and raises, so the operation that needed it stops. Files are mode 600 in a 700 folder. Nothing here is wired into the app yet.

"At the moment of the copy": VACUUM INTO cannot run inside a transaction, so the live counts are read before and after; if a writer
committed in between, the copy is retried (up to 3 times) instead of being compared against a number it cannot be equal to.
"""

from __future__ import annotations

import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path

from job_scoring.atomic_write import PRIVATE_FILE_MODE, make_private_dirs


KEEP = {"cutover": 1, "recalculate": 3}
_NAME = re.compile(r"^(cutover|recalculate)-(\d{8}T\d{12}Z)\.db$")
ATTEMPTS = 3


class SnapshotFailed(Exception):
    """The snapshot could not be made or did not verify; older snapshots were left alone."""


def table_counts(conn: sqlite3.Connection) -> dict[str, int]:
    """Row count of every table except SQLite's own, in one read transaction (one consistent state)."""
    names = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    return {name: conn.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0] for name in names}


def _counts(conn: sqlite3.Connection) -> dict[str, int]:
    conn.execute("BEGIN")
    try:
        return table_counts(conn)
    finally:
        conn.execute("COMMIT")


def _open_copy(path: Path) -> sqlite3.Connection:
    """A snapshot is a plain copy: opened read-only without the schema checks of `connect` (it may be older or newer than this code)."""
    conn = sqlite3.connect(f"file:{Path(path).resolve()}?mode=ro", uri=True, isolation_level=None)
    conn.execute("SELECT count(*) FROM sqlite_master")  # a file that is not a database fails here, not later
    return conn


def verify_snapshot(path: Path, expected_counts: dict[str, int]) -> str | None:
    """None when the file is a valid copy with exactly these counts, else the reason (never row content)."""
    try:
        conn = _open_copy(path)
    except Exception as err:  # noqa: BLE001 - any failure to open is "not valid"
        return f"cannot be opened read-only ({type(err).__name__})"
    try:
        result = conn.execute("PRAGMA integrity_check").fetchall()
        if [r[0] for r in result] != ["ok"]:
            return "integrity_check is not ok"
        if conn.execute("PRAGMA foreign_key_check").fetchall():
            return "foreign_key_check is not empty"
        found = _counts(conn)
        if found != expected_counts:
            differing = sorted(k for k in set(found) | set(expected_counts) if found.get(k) != expected_counts.get(k))
            return f"table counts differ from the live database: {', '.join(differing)}"
        return None
    except sqlite3.DatabaseError as err:
        return f"cannot be read ({type(err).__name__})"
    finally:
        conn.close()


def list_snapshots(folder: Path, group: str) -> list[Path]:
    """Snapshot files of one group, newest first (the name carries a UTC timestamp to the microsecond)."""
    if not folder.is_dir():
        return []
    files = [p for p in folder.iterdir() if (m := _NAME.match(p.name)) and m[1] == group]
    return sorted(files, key=lambda p: p.name, reverse=True)


def create_snapshot(conn: sqlite3.Connection, folder: Path, group: str) -> dict:
    """Make, verify and keep a snapshot, then drop the ones beyond the retention. Returns {path, seconds, bytes, removed, unverified_left}."""
    if group not in KEEP:
        raise ValueError(f"unknown snapshot group: {group}")
    folder = Path(folder)
    make_private_dirs(folder)
    started = time.monotonic()
    final = None
    reason = "not attempted"
    for _ in range(ATTEMPTS):
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%f") + "Z"
        final = folder / f"{group}-{stamp}.db"
        partial = folder / f".{final.name}.partial"
        try:
            before = _counts(conn)
            conn.execute("VACUUM INTO ?", (str(partial),))
            after = _counts(conn)
            if before != after:
                reason = "the database changed while it was copied"
                partial.unlink(missing_ok=True)
                continue
            os.chmod(partial, PRIVATE_FILE_MODE)
            reason = verify_snapshot(partial, before)
            if reason is None:
                os.replace(partial, final)  # the new snapshot exists only from here
                break
            partial.unlink(missing_ok=True)
            break  # a copy that does not verify will not verify on a second try
        except sqlite3.Error as err:
            reason = f"VACUUM INTO failed ({type(err).__name__})"
            partial.unlink(missing_ok=True)
            break
    else:
        raise SnapshotFailed(f"snapshot '{group}' failed: {reason}; older snapshots were kept")
    if reason is not None:
        raise SnapshotFailed(f"snapshot '{group}' failed: {reason}; older snapshots were kept")
    seconds = time.monotonic() - started

    # Retention, only now that the new one is verified and in place. Every older snapshot is checked first: one that does not verify is not a
    # valid snapshot, so it is not counted and not deleted (it is reported, the owner decides).
    keep = KEEP[group]
    removed, unverified = [], []
    valid_seen = 1  # the new one
    for older in list_snapshots(folder, group):
        if older == final:
            continue
        problem = _unreadable(older)
        if problem:
            unverified.append(older.name)
            continue
        if valid_seen < keep:
            valid_seen += 1
            continue
        older.unlink()
        removed.append(older.name)
    return {"path": final, "seconds": seconds, "bytes": final.stat().st_size, "removed": removed, "unverified_left": unverified}


def _unreadable(path: Path) -> str | None:
    """Is an older snapshot still a valid database? (Its own counts are the reference: no live database to compare with.)"""
    try:
        conn = _open_copy(path)
    except Exception as err:  # noqa: BLE001
        return type(err).__name__
    try:
        ok = [r[0] for r in conn.execute("PRAGMA integrity_check")] == ["ok"]
        return None if ok else "integrity_check is not ok"
    except sqlite3.DatabaseError as err:
        return type(err).__name__
    finally:
        conn.close()
