"""Which store is master: `<data>/config/storage.json` = {"job_state": "json"|"sqlite", "ai_ledger": ..., "job_history": "json"|"shadow", ...} (SQLITE_MIGRATION_PLAN section 7, step 4c).

A small JSON file, not an environment variable, so a cutover needs no container recreate. Missing file or missing key = "json" (nothing moves until the
owner's cutover command writes the flag). An unreadable file or an unknown value FAILS (never falls back to json: that would split the truth in two).
Twin of scripts/db/storage-config.js.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from job_scoring.atomic_write import write_private_text

MASTER_ONLY_STORES = ("job_state", "ai_ledger", "paid_fit3", "paid_jobops", "paid_qualification", "applications", "application_settings", "ad_owner_data", "candidate_data", "ai_memory")  # ai_memory: json = the browser holds AI Memory, sqlite = the server does; candidate_data: TD-02, the profile and the intelligence (table candidate_docs; the JSON files are a derived projection while it is sqlite); ad_owner_data: TD-02, the owner's per-ad data (notes, outreach, ...), json = the browser holds it, sqlite = the server does; the last three: the paid-answer caches, stage 5  # json or sqlite (the database is master): stage 2
MASTER_SHADOW_STORES = ("filtered_ads", "job_history", "scored_jobs", "manual_jobs")  # json, shadow (JSON master, the database follows it) or sqlite (master): stage 3
SHADOW_ONLY_STORES = ("discovered_jobs", "runs")  # json or shadow only. discovered_jobs.json stays the derived file the pipeline steps pass between them; the run records stay files (owner, 2026-12-15); the scored and manual jobs are shadow only until their own cutover (stage 4a)
MASTER_STORES = MASTER_ONLY_STORES + MASTER_SHADOW_STORES  # may be "sqlite"
SHADOW_STORES = MASTER_SHADOW_STORES + SHADOW_ONLY_STORES  # may be "shadow"
STORES = MASTER_ONLY_STORES + MASTER_SHADOW_STORES + SHADOW_ONLY_STORES
BACKENDS = ("json", "sqlite", "shadow")


def allowed(store: str) -> tuple[str, ...]:
    return tuple(b for b in ("json", "shadow", "sqlite") if (b != "sqlite" or store in MASTER_STORES) and (b != "shadow" or store in SHADOW_STORES))


class StorageConfigError(Exception):
    """storage.json cannot be trusted; nothing is read from or written to either store until it is fixed."""


class StorageNotReady(Exception):
    """The flag says sqlite but the database is missing or its schema is not current. Nothing is read or written (fail closed)."""


def config_path(data_dir: Path) -> Path:
    return Path(data_dir) / "config" / "storage.json"


def database_path(data_dir: Path) -> Path:
    return Path(data_dir) / "db" / "holojob.db"


def read_config(data_dir: Path) -> dict:
    path = config_path(data_dir)
    if not path.exists():
        return {}
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise StorageConfigError("storage.json is unreadable; refusing to guess which store is master") from err
    if not isinstance(doc, dict):
        raise StorageConfigError("storage.json is not an object")
    for key, value in doc.items():
        if key not in STORES or value not in allowed(key):
            raise StorageConfigError(f"storage.json has an unknown store or backend: {key}")
    return doc


def backend(data_dir: Path, store: str) -> str:
    if store not in STORES:
        raise ValueError(f"unknown store: {store}")
    return read_config(data_dir).get(store, "json")


def set_backend(data_dir: Path, store: str, value: str) -> None:
    if store not in STORES or value not in allowed(store):
        raise ValueError(f"unknown store or backend (allowed for {store}: {', '.join(allowed(store)) if store in STORES else 'none'})")
    if value == "shadow" and store in RETIRED:
        raise ValueError(f"{store} lives in the database only (stage 7): it is never shadowed")
    doc = read_config(data_dir)
    doc[store] = value
    write_private_text(config_path(data_dir), json.dumps(doc, indent=2) + "\n")


# Stage 7 (docs/plans/sqlite-stage7.md): these stores have no JSON read or write path left. The file named here is only what `porting` reads and writes.
RETIRED = {"job_state": "jobs/job-state.json", "ai_ledger": "ai/usage-ledger.jsonl", "application_settings": "applications/settings.json", "applications": "applications/applications.json", "paid_fit3": "cache/fit3.json", "paid_jobops": "cache/jobops-fit.json", "paid_qualification": "cache/qualification.json", "manual_jobs": "jobs/manual_jobs.json", "scored_jobs": "jobs/scored_jobs.json", "filtered_ads": "jobs/filtered_ads.json", "job_history": "jobs/job_history.json"}


def is_master(data_dir: Path, store: str) -> bool:
    """The flag says sqlite, or the store is retired and has no JSON file to move (a fresh instance)."""
    if backend(data_dir, store) == "sqlite":
        return True
    return store in RETIRED and not (Path(data_dir) / RETIRED[store]).exists()


def unwritten(data_dir: Path, store: str) -> bool:
    """A fresh instance that has written nothing: a read finds the store empty without creating the database."""
    return backend(data_dir, store) != "sqlite" and is_master(data_dir, store) and not database_path(data_dir).exists()


def is_data_dir(folder: Path) -> bool:
    """Is `folder` a data folder, as opposed to a scratch copy with the same sub-folder names? For the readers that are handed a file path."""
    folder = Path(folder)
    own = os.environ.get("HOLOJOB_DATA_DIR")
    return folder.name == "data" or bool(own) and folder == Path(own) or config_path(folder).exists() or database_path(folder).exists()


def not_cut_over(store: str) -> str:
    return f"{store} is still in its JSON file ({RETIRED[store]}): stop the server and run scripts/store_cutover.py cutover {store} --confirm"


def holds(data_dir: Path, store: str) -> bool:
    """Is the database this store's home? A retired store has no other home, so this is True or a refusal (never "false": that would mean reading the frozen file)."""
    if store not in RETIRED:
        return backend(data_dir, store) == "sqlite"
    if not is_master(data_dir, store):
        raise StorageNotReady(not_cut_over(store))
    return True


# Stage 7: the profile with the intelligence is the server's from the start (twin of scripts/db/storage.js serverStoreOn). Files without the flag are an install
# that was never cut over: refused until scripts/candidate_cutover.py copies them in.
CANDIDATE_FILES = ("profile/candidate-profile.json", "intelligence/candidate-intelligence.json")


def candidate_on(data_dir: Path) -> bool:
    """True when the database holds the profile and the intelligence; False in DEMO_MODE (the demo keeps them in the page); raises on an install never cut over."""
    if backend(data_dir, "candidate_data") == "sqlite":
        return True
    if os.environ.get("DEMO_MODE", "").lower() in ("1", "true"):
        return False
    if any((Path(data_dir) / name).exists() for name in CANDIDATE_FILES):
        raise StorageNotReady("the profile is still in its JSON files: stop the server and run scripts/candidate_cutover.py --confirm")
    return True


def open_db(data_dir: Path, store: str):
    return open_master_db(data_dir, store) if store in RETIRED else open_store_db(data_dir)


def open_read_db(data_dir: Path, store: str):
    """For a read: a fresh instance that has written nothing answers from an empty in-memory database, so a read creates no file."""
    if store in RETIRED and unwritten(data_dir, store):
        from .connect import connect
        return connect(":memory:")
    return open_db(data_dir, store)


def open_master_db(data_dir: Path, store: str):
    """The database for a retired store. A JSON file that was never cut over is refused (never read, never ignored); a fresh instance gets its database here."""
    data_dir = Path(data_dir)
    if not is_master(data_dir, store):
        raise StorageNotReady(not_cut_over(store))
    if backend(data_dir, store) != "sqlite" and not database_path(data_dir).exists():
        from .connect import connect
        connect(database_path(data_dir)).close()
    return open_store_db(data_dir)


def open_store_db(data_dir: Path):
    """The master database for a store whose flag is sqlite: must exist and be current (no migration here, no snapshot: `scripts/migrate_sqlite.py` does that)."""
    from .connect import connect
    from .migrate import load_migrations, pending_versions
    file = database_path(data_dir)
    if not file.exists():
        raise StorageNotReady("storage.json says sqlite but data/db/holojob.db does not exist")
    conn = connect(file, run_migrations=False)
    try:
        if pending_versions(conn, load_migrations()):
            raise StorageNotReady("the database schema is older than this code: run scripts/migrate_sqlite.py")
    except BaseException:
        conn.close()
        raise
    return conn
