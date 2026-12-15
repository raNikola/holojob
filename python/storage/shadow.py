"""Shadow mode of stage 3 (SQLITE_MIGRATION_PLAN section 7, step 3): the JSON file stays the master, the database follows it.

Flags `job_history`, `discovered_jobs`, `filtered_ads`, `runs` = "shadow" in `<data>/config/storage.json`. After a run that changed a file the database is
refreshed (`refresh`, called when the outermost pipeline lock is released, or by `scripts/shadow_refresh.py`): a store whose source changed since the
last refresh is emptied and imported afresh in ONE transaction, and the source's fingerprint (inode, size and time of each file) is recorded in the same
transaction. A reader (`read_if_fresh`) uses the database only while the recorded fingerprint is the file's fingerprint now; any other case, and any
trouble at all, returns None and the caller reads the file as before. So a failed or missing refresh costs time, never correctness, and rolling back is
setting the flag to json (or deleting holojob.db).
"""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

from . import porting, storage_config
from .tx import tx

FORMAT = 2  # the layout of the shadow rows (2: history ad text in history_text, posting_key); part of the recorded fingerprint, so a layout change refreshes every store once

# flag name -> porting store
FLAGS = {"job_history": "history", "discovered_jobs": "discovered", "filtered_ads": "filtered", "runs": "runs", "scored_jobs": "scored", "manual_jobs": "manual"}


def fingerprint(store: porting.Store, data_dir: Path) -> str | None:
    """Inode, size and mtime of the source (of every run record for `runs`); None when it is absent. Reads no content."""
    path = store.source_path(data_dir)
    try:
        return f"f{FORMAT}:" + _stat_fingerprint(path)
    except FileNotFoundError:
        return None


def _stat_fingerprint(path: Path) -> str:
    if path.is_dir():
        parts = []
        for f in sorted(path.glob("*.json")):
            st = f.stat()
            parts.append([f.name, st.st_ino, st.st_size, st.st_mtime_ns])
        return json.dumps(parts)
    st = path.stat()
    return json.dumps([st.st_ino, st.st_size, st.st_mtime_ns])


def _recorded(conn, name: str) -> str | None:
    row = conn.execute("SELECT value_json FROM store_docs WHERE store = 'shadow' AND key = ?", (f"{name}.fingerprint",)).fetchone()
    return json.loads(row[0]) if row else None


def _record(conn, name: str, value) -> None:
    conn.execute("INSERT INTO store_docs (store, key, value_json) VALUES ('shadow', ?, ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json",
                 (f"{name}.fingerprint", json.dumps(value)))


def enabled(data_dir: Path) -> list[str]:
    try:
        config = storage_config.read_config(data_dir)
    except storage_config.StorageConfigError:
        return []
    return [flag for flag in FLAGS if config.get(flag) == "shadow"]


def refresh(data_dir: Path, flags=None) -> list[dict]:
    """Bring the shadow tables up to date for the enabled stores (or `flags`). Returns one entry per store: refreshed, unchanged or failed (a reason code,
    never a value). The database must exist and be current (a brand-new file is created and migrated; an older one is refused, `migrate_sqlite.py` does that)."""
    data_dir = Path(data_dir)
    todo = [f for f in (flags or enabled(data_dir)) if f in FLAGS]
    masters = [f for f in todo if storage_config.backend(data_dir, f) == "sqlite"]
    if masters:  # the database IS the store there: refreshing it from the frozen file would erase everything written since the cutover
        raise storage_config.StorageConfigError("refusing to refresh a store that is master in the database: " + ", ".join(masters))
    if not todo:
        return []
    from .connect import connect
    from .migrate import load_migrations, pending_versions
    file = storage_config.database_path(data_dir)
    conn = connect(file, run_migrations=not file.exists())
    results = []
    try:
        if pending_versions(conn, load_migrations()):
            raise storage_config.StorageNotReady("the database schema is older than this code: run scripts/migrate_sqlite.py")
        for flag in todo:
            store = porting.BY_NAME[FLAGS[flag]]
            started = time.monotonic()
            before = fingerprint(store, data_dir)
            noted = before if before is not None else "absent"  # a store that has no file yet is also something to remember: it is not refilled at every run
            if noted == _recorded(conn, store.name):
                results.append({"store": flag, "result": "unchanged"})
                continue
            doc, problems = store.read(data_dir)
            if problems:
                results.append({"store": flag, "result": "failed", "reason": "source does not fit", "problems": problems[:5]})
                continue
            with tx(conn, "write"):
                store.clear(conn)
                if doc is not None:
                    store.insert(conn, doc)
                _record(conn, store.name, noted)
            if fingerprint(store, data_dir) != before:  # the source moved while it was read: the recorded fingerprint no longer matches, so readers fall back until the next refresh
                results.append({"store": flag, "result": "changed-while-reading"})
                continue
            results.append({"store": flag, "result": "refreshed", "rows": len(store.units(doc)[0]) if doc else 0, "seconds": round(time.monotonic() - started, 2)})
    finally:
        conn.close()
    return results


def _note_refresh(data_dir: Path, results: list[dict], seconds: float) -> None:
    """What the last refresh did, kept in the database (`store_docs` shadow/lastRefresh): when, how long, and per store the result and its row count. No values."""
    conn = storage_config.open_store_db(Path(data_dir))
    try:
        note = {"at": datetime.now(timezone.utc).isoformat(), "seconds": round(seconds, 3), "stores": {r["store"]: {k: r[k] for k in ("result", "rows", "seconds") if k in r} for r in results}}
        with tx(conn, "write"):
            conn.execute("INSERT INTO store_docs (store, key, value_json) VALUES ('shadow', 'lastRefresh', ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json",
                         (json.dumps(note),))
    finally:
        conn.close()


def refresh_quietly(data_dir: Path) -> None:
    """For the lock release of a run: never raises, never blocks the run's end on the database. A failure leaves the readers on the file."""
    try:
        if not storage_config.config_path(Path(data_dir)).exists() or not enabled(Path(data_dir)):
            return
        started = time.monotonic()
        results = refresh(data_dir)
        if any(r["result"] != "unchanged" for r in results):  # a refresh that found nothing to do writes nothing
            _note_refresh(data_dir, results, time.monotonic() - started)
    except Exception as err:  # noqa: BLE001 - the file is the master; a stale shadow is only slower
        try:
            conn = storage_config.open_store_db(Path(data_dir))
            try:
                with tx(conn, "write"):
                    conn.execute("INSERT INTO store_docs (store, key, value_json) VALUES ('shadow', 'lastError', ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json",
                                 (json.dumps({"at": datetime.now(timezone.utc).isoformat(), "error": type(err).__name__}),))
            finally:
                conn.close()
        except Exception:  # noqa: BLE001, S110
            pass


def read_if_fresh(data_dir: Path, flag: str, *, slim: bool = False):
    """The store's document from the database when its flag is shadow and the database was refreshed from the file as it is now; else None (read the file)."""
    try:
        data_dir = Path(data_dir)
        if storage_config.backend(data_dir, flag) != "shadow":
            return None
        store = porting.BY_NAME[FLAGS[flag]]
        current = fingerprint(store, data_dir)
        db_file = storage_config.database_path(data_dir)
        if current is None or not db_file.exists():
            return None
        from .connect import connect
        conn = connect(db_file, read_only=True)
        try:
            with tx(conn, "read"):
                if _recorded(conn, store.name) != current:
                    return None
                return store.compose_slim(conn) if slim and hasattr(store, "compose_slim") else store.compose(conn)
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - any trouble: the caller reads the file
        return None
