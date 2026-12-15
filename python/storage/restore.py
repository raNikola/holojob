"""The database snapshot as the regular backup (owner decision 2026-12-15): taken before a Recalculate while any store is master in the database, and restored
by a command of its own that verifies before it moves anything.

`snapshot_before_recalculate`: nothing to do (None) while no store is master in the database; otherwise a verified `recalculate` snapshot (last 3 kept) or
SnapshotFailed, and the Recalculate does not start.

`restore`: pipeline lock taken -> the snapshot must open read-only with `integrity_check` ok, no foreign key violations and a schema this code can use ->
copied beside the live database and verified there (same counts as the snapshot) -> the live database (and its -wal/-shm) moved to `holojob.db.pre-restore-<UTC>`
(never over an existing file) -> the copy renamed into place. The old database is kept, never deleted. A stop at any step leaves either the old database in place
or the old one under its new name with the verified copy already beside it, and says which.
"""

from __future__ import annotations

import os
import shutil
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from job_scoring import pipeline_lock

from . import storage_config
from .connect import connect
from .snapshot import SnapshotFailed, _counts, _open_copy, create_snapshot, verify_snapshot


def database_is_master(data_dir: Path) -> bool:
    try:
        config = storage_config.read_config(Path(data_dir))
    except storage_config.StorageConfigError:
        return True  # an unreadable flag file: assume the worst and snapshot
    return any(value == "sqlite" for value in config.values())


def snapshot_before_recalculate(data_dir: Path) -> dict | None:
    data_dir = Path(data_dir)
    if not storage_config.database_path(data_dir).exists() or not database_is_master(data_dir):
        return None
    conn = storage_config.open_store_db(data_dir)
    try:
        return create_snapshot(conn, storage_config.database_path(data_dir).parent / "snapshots", "recalculate")
    finally:
        conn.close()


class RestoreRefused(Exception):
    pass


def _check_snapshot(path: Path) -> dict:
    try:
        conn = _open_copy(path)
    except Exception as err:  # noqa: BLE001
        raise RestoreRefused(f"the snapshot cannot be opened read-only ({type(err).__name__})") from err
    try:
        if [r[0] for r in conn.execute("PRAGMA integrity_check")] != ["ok"]:
            raise RestoreRefused("the snapshot's integrity_check is not ok")
        if conn.execute("PRAGMA foreign_key_check").fetchall():
            raise RestoreRefused("the snapshot has foreign key violations")
        from .migrate import load_migrations  # noqa: PLC0415
        have = {r[0] for r in conn.execute("SELECT version FROM schema_migrations")} if conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").fetchone() else set()
        known = {m["version"] for m in load_migrations()}
        if not have <= known:
            raise RestoreRefused("the snapshot has a newer schema than this code knows: restore it only with the matching version")
        return _counts(conn)
    except sqlite3.DatabaseError as err:
        raise RestoreRefused(f"the snapshot cannot be read ({type(err).__name__})") from err
    finally:
        conn.close()


def restore(data_dir: Path, snapshot: Path) -> dict:
    data_dir, snapshot = Path(data_dir), Path(snapshot)
    if not snapshot.is_file():
        raise RestoreRefused("no such snapshot file")
    live = storage_config.database_path(data_dir)
    lock = pipeline_lock.acquire(path=Path(os.environ.get("HOLOJOB_PIPELINE_LOCK") or data_dir / "jobs" / ".pipeline.lock"))
    if lock is None:
        raise RestoreRefused(pipeline_lock.BUSY_MESSAGE.replace("nothing started", "nothing restored"))
    try:
        counts = _check_snapshot(snapshot)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        incoming = live.with_name(f".{live.name}.restoring-{stamp}")
        shutil.copyfile(snapshot, incoming)
        os.chmod(incoming, 0o600)
        problem = verify_snapshot(incoming, counts)
        if problem:
            incoming.unlink(missing_ok=True)
            raise RestoreRefused(f"the copy beside the live database does not verify ({problem}); nothing was moved")
        kept = None
        if live.exists():
            kept = live.with_name(f"{live.name}.pre-restore-{stamp}")
            if kept.exists():
                incoming.unlink(missing_ok=True)
                raise RestoreRefused(f"{kept.name} already exists; nothing was moved")
            # the live database may hold WAL pages not yet checkpointed: move all three files together so the old database stays whole
            for suffix in ("", "-wal", "-shm"):
                part = live.with_name(live.name + suffix)
                if part.exists():
                    os.replace(part, kept.with_name(kept.name + suffix))
        os.replace(incoming, live)
        conn = connect(live, read_only=True)
        try:
            after = _counts(conn)
        finally:
            conn.close()
        if after != counts:
            raise RestoreRefused(f"after the move the database counts differ from the snapshot; the old database is kept as {kept.name if kept else 'none'}")
        return {"restored_from": snapshot.name, "tables": len(counts), "rows": sum(counts.values()), "old_database_kept_as": kept.name if kept else None}
    finally:
        lock.release()


__all__ = ["RestoreRefused", "SnapshotFailed", "restore", "snapshot_before_recalculate"]
