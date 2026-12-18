"""Cutover of one store to the database (SQLITE_MIGRATION_PLAN section 7, steps 4 and 5). Owner-run: `scripts/store_cutover.py`.

cutover: pipeline lock taken (a run in progress refuses) -> source file(s) fingerprinted -> database opened (a brand-new one is created; an existing
one is snapshotted first) -> in ONE write transaction the store's tables are emptied, imported afresh from the JSON and verified (a failed verification
rolls the transaction back, nothing changed) -> the flag is set -> the fingerprint is taken again: if a writer changed the source meanwhile the flag is
put back and the cutover reports failure -> the master store is read back through its own reader. The JSON files are never modified.

Refused when the store is already master: re-importing the frozen JSON would discard everything written since.
"""

from __future__ import annotations

import hashlib
import os
import shutil
from pathlib import Path

from job_scoring import pipeline_lock

from . import candidate_repo, master, porting, storage_config, wal_guard
from .connect import connect
from .snapshot import create_snapshot
from .tx import tx

# store flag name -> porting store. The master tables are emptied through the store's own `clear()`, children first.
STORES = {
    "job_state": porting.BY_NAME["job_state"],
    "ai_ledger": porting.BY_NAME["ledger"],
    "filtered_ads": porting.BY_NAME["filtered"],
    "job_history": porting.BY_NAME["history"],
    "scored_jobs": porting.BY_NAME["scored"],
    "manual_jobs": porting.BY_NAME["manual"],
    "paid_fit3": porting.BY_NAME["paid_fit3"],
    "paid_jobops": porting.BY_NAME["paid_jobops"],
    "paid_qualification": porting.BY_NAME["paid_qualification"],
    "applications": porting.BY_NAME["applications"],
    "application_settings": porting.BY_NAME["application_settings"],
}


class CutoverRefused(Exception):
    pass


def _fingerprint(store: porting.Store, data_dir: Path) -> str:
    path = store.source_path(data_dir)
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else "absent"


def lock_file(data_dir: Path) -> Path:
    return Path(os.environ.get("HOLOJOB_PIPELINE_LOCK") or Path(data_dir) / "jobs" / ".pipeline.lock")


def _has_rows(data_dir: Path, store: porting.Store) -> bool:
    if not storage_config.database_path(data_dir).exists():
        return False
    conn = connect(storage_config.database_path(data_dir), read_only=True)
    try:
        return any(conn.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() for table in store.tables)
    finally:
        conn.close()


def cutover(data_dir: Path, name: str, *, allow_missing: bool = False) -> dict:
    data_dir = Path(data_dir)
    if name not in STORES:
        raise CutoverRefused(f"unknown store: {name}")
    store = STORES[name]
    if storage_config.backend(data_dir, name) == "sqlite":
        raise CutoverRefused(f"{name} is already master in the database; a second cutover would replace it with the frozen JSON")
    if name in storage_config.RETIRED and storage_config.is_master(data_dir, name) and _has_rows(data_dir, store):
        raise CutoverRefused(f"{name} is already held by the database and there is no file to import; a cutover would empty it")
    lock = pipeline_lock.acquire(path=lock_file(data_dir))
    if lock is None:
        raise CutoverRefused(pipeline_lock.BUSY_MESSAGE)
    try:
        journal = store.source_path(data_dir).with_name(store.source_path(data_dir).name + ".journal")
        if name.startswith("paid_") and journal.exists():
            raise CutoverRefused(f"{journal.name} is a journal of paid answers left by a run that was stopped: finish that step (it folds the journal into the store) before the cutover, so no answer is lost")
        before = _fingerprint(store, data_dir)
        doc, problems = store.read(data_dir)
        if problems:
            raise CutoverRefused("the source does not fit: " + "; ".join(problems[:10]))
        if doc is None and not allow_missing:
            raise CutoverRefused(f"no {store.name} file under {data_dir}: nothing to verify against (check the data dir; --allow-missing for a store that is really empty)")
        db_file = storage_config.database_path(data_dir)
        existed = db_file.exists()
        conn = connect(db_file)  # a new file is migrated; an existing out-of-date one is snapshotted first by connect()
        try:
            snapshot = create_snapshot(conn, db_file.parent / "snapshots", "cutover") if existed else None
            with tx(conn, "write"):
                store.clear(conn)  # whatever a shadow refresh left is never reused: the master is imported afresh from the file, under the lock
                conn.execute("DELETE FROM store_docs WHERE store = 'shadow' AND key = ?", (f"{store.name}.fingerprint",))
                if doc is not None:
                    store.insert(conn, doc)
                if name in master.FLAG_STORE:
                    master._bump(conn, name)
                result = porting.verify(conn, data_dir, [store.name], allow_missing=[store.name] if allow_missing else (), allow_nothing=allow_missing)
                if not result["stores"] or not result["stores"][0]["ok"]:
                    raise CutoverRefused("verification failed; nothing was changed: " + str(result["stores"]))
            integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
            if integrity != ["ok"]:
                raise CutoverRefused("integrity_check is not ok after the import")
        finally:
            conn.close()
        storage_config.set_backend(data_dir, name, "sqlite")
        after = _fingerprint(store, data_dir)
        if after != before:
            storage_config.set_backend(data_dir, name, "json")
            raise CutoverRefused("the source changed during the cutover (a writer was running): the flag was put back to json; stop the server and try again")
        check = porting.verify(connect(db_file, read_only=True), data_dir, [store.name], allow_missing=[store.name] if allow_missing else (), allow_nothing=allow_missing)
        if not check["ok"]:
            storage_config.set_backend(data_dir, name, "json")
            raise CutoverRefused("verification after the flag failed: the flag was put back to json")
        return {"store": name, "rows": result["stores"][0].get("db_rows"), "checksum": result["stores"][0].get("db_checksum"),
                "snapshot": snapshot["path"].name if snapshot else None, "flag": "sqlite", "data_dir": str(data_dir.resolve())}
    finally:
        lock.release()


def _remove_check_output(path: Path) -> str:
    if not path.name.endswith(porting.ROLLBACK_SUFFIX):  # never anything but this check's own output
        raise CutoverRefused(f"{path.name} is not a rollback-check file; nothing further was removed")
    shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
    return path.name


def cutover_retired(data_dir: Path, image: str | None = None) -> dict:
    """Every retired store brought to `sqlite`, whatever state it is in (the deploy step of stage 7). One already there is skipped; one with a file is
    cut over; one without a file holds nothing to import, so only its flag is set (the database, migrated here if it is new, keeps what it has)."""
    data_dir = Path(data_dir)
    done = {}
    for name in storage_config.RETIRED:
        if storage_config.backend(data_dir, name) == "sqlite":
            done[name] = "already master"
        elif STORES[name].source_path(data_dir).exists():
            wal_guard.check(data_dir, image or wal_guard.DEFAULT_IMAGE)
            done[name] = f"cut over, {cutover(data_dir, name)['rows']} rows"
        else:
            connect(storage_config.database_path(data_dir)).close()
            storage_config.set_backend(data_dir, name, "sqlite")
            done[name] = "no file: flag set"
    for name in ("ad_owner_data", "candidate_data"):  # no JSON master file: the owner's data lived in the browser, the profile's files stay as its projection
        if storage_config.backend(data_dir, name) == "sqlite":
            done[name] = "already master"
            continue
        connect(storage_config.database_path(data_dir)).close()
        if name == "candidate_data":
            lock = pipeline_lock.acquire(path=lock_file(data_dir))
            if lock is None:
                raise CutoverRefused(pipeline_lock.BUSY_MESSAGE)
            try:
                if not candidate_repo.seed(data_dir)["verified"]:
                    raise CutoverRefused("the profile read back from the database did not match; its flag was not set")
            finally:
                lock.release()
        storage_config.set_backend(data_dir, name, "sqlite")
        done[name] = "flag set"
    return {"stores": done}


def rollback_check(data_dir: Path, name: str) -> dict:
    """Step 5, first half: write the store's JSON from the database as `.rollback-check` files (never over the originals, and not over the stage 1
    `.from-db` files, which are the owner's) and verify them against the database. Flips nothing and moves nothing. The files are removed again after a successful verify (`removed` in the
    report); after a failed one they stay, to be looked at."""
    data_dir = Path(data_dir)
    if name not in STORES:
        raise CutoverRefused(f"unknown store: {name}")
    store = STORES[name]
    if not storage_config.is_master(data_dir, name):
        raise CutoverRefused(f"{name} is not master in the database; nothing to roll back")
    lock = pipeline_lock.acquire(path=lock_file(data_dir))
    if lock is None:
        raise CutoverRefused(pipeline_lock.BUSY_MESSAGE)
    try:
        conn = connect(storage_config.database_path(data_dir), read_only=True)
        try:
            with porting.export_suffix(porting.ROLLBACK_SUFFIX):
                report = porting.export_all(conn, data_dir, [store.name])
            if (report.get("verified") or {}).get("ok"):  # the check is the answer; its files are only removed when they proved right
                report["removed"] = [_remove_check_output(Path(item["path"])) for item in report.get("written", [])]
            return report
        finally:
            conn.close()
    finally:
        lock.release()


PRE_CUTOVER = ".pre-cutover"


def rollback(data_dir: Path, name: str) -> dict:
    """Step 5: back to the JSON file. Under the pipeline lock: the store is exported from the database and the export verified; the frozen original is moved
    to `<file>.pre-cutover` (refused when that exists: nothing is ever overwritten), the verified export takes its place, and the flag goes back to `json`
    LAST. A stop between the moves leaves the flag at `sqlite`, the database still the master, and a repeat finishes the job."""
    data_dir = Path(data_dir)
    if name not in STORES:
        raise CutoverRefused(f"unknown store: {name}")
    store = STORES[name]
    if not storage_config.is_master(data_dir, name):
        raise CutoverRefused(f"{name} is not master in the database; nothing to roll back")
    lock = pipeline_lock.acquire(path=lock_file(data_dir))
    if lock is None:
        raise CutoverRefused(pipeline_lock.BUSY_MESSAGE)
    try:
        conn = connect(storage_config.database_path(data_dir), read_only=True)
        try:
            with porting.export_suffix(porting.ROLLBACK_SUFFIX):
                report = porting.export_all(conn, data_dir, [store.name])
                export = store.exported_path(data_dir)
        finally:
            conn.close()
        if not (report.get("verified") or {}).get("ok"):
            raise CutoverRefused("the export from the database did not verify; nothing was moved and the database is still the master: " + str(report.get("verified")))
        original = store.source_path(data_dir)
        pre = original.with_name(original.name + PRE_CUTOVER)
        if original.exists():
            if pre.exists():
                raise CutoverRefused(f"{pre.name} already exists: it holds an earlier frozen file and is never overwritten; move it away and run the rollback again")
            os.replace(original, pre)
        if not export.exists():
            raise CutoverRefused("the verified export is missing; the database is still the master")
        os.replace(export, original)
        storage_config.set_backend(data_dir, name, "json")
        return {"store": name, "flag": "json", "restored": original.name, "frozen_file_kept_as": pre.name if pre.exists() else None, "verified": report["verified"]}
    finally:
        lock.release()
