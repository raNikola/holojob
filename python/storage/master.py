"""A store that is master in the database (flag `sqlite`, stage 3): the one place the pipeline's readers and writers go through.

`read` gives the store's whole document from ONE read transaction (meta and rows of the same moment). `write` replaces the whole store in ONE write
transaction and bumps `master/<flag>.revision` in the same transaction, which is what the list cache and the Node side use to see a change now that the
frozen JSON file no longer moves. No fallback to the frozen file here: a database that is missing, old or unreadable raises (StorageNotReady, sqlite3
errors); a caller that swallowed it would start from nothing and write that over the master.
"""

from __future__ import annotations

import json
from pathlib import Path

from . import porting, storage_config
from .tx import tx

REVISION_STORE = "master"

FLAG_STORE = {"job_history": "history", "filtered_ads": "filtered"}  # flag -> porting store (the masters of stage 3)


def is_master(data_dir: Path, flag: str) -> bool:
    """True when this store's flag is `sqlite`. A bad storage.json raises StorageConfigError (never "false": that would read the frozen file)."""
    return storage_config.backend(Path(data_dir), flag) == "sqlite"


def revision_key(flag: str) -> str:
    return f"{flag}.revision"


def _bump(conn, flag: str) -> int:
    row = conn.execute("SELECT value_json FROM store_docs WHERE store = ? AND key = ?", (REVISION_STORE, revision_key(flag))).fetchone()
    value = (json.loads(row[0]) if row else 0) + 1
    conn.execute("INSERT INTO store_docs (store, key, value_json) VALUES (?, ?, ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json",
                 (REVISION_STORE, revision_key(flag), json.dumps(value)))
    return value


def revision(conn, flag: str) -> int:
    row = conn.execute("SELECT value_json FROM store_docs WHERE store = ? AND key = ?", (REVISION_STORE, revision_key(flag))).fetchone()
    return json.loads(row[0]) if row else 0


def read(data_dir: Path, flag: str, *, slim: bool = False) -> dict:
    store = porting.BY_NAME[FLAG_STORE[flag]]
    conn = storage_config.open_store_db(Path(data_dir))
    try:
        with tx(conn, "read"):
            return store.compose_slim(conn) if slim and hasattr(store, "compose_slim") else store.compose(conn)
    finally:
        conn.close()


def write(data_dir: Path, flag: str, doc: dict) -> bool:
    """Replace the store with `doc`. False (and nothing written, no revision change) when the database already holds exactly this document."""
    store = porting.BY_NAME[FLAG_STORE[flag]]
    conn = storage_config.open_store_db(Path(data_dir))
    try:
        with tx(conn, "write"):
            if store.compose(conn) == doc:
                return False
            store.clear(conn)
            store.insert(conn, doc)
            _bump(conn, flag)
            return True
    finally:
        conn.close()


def read_file_or_master(data_dir: Path, flag: str, path: Path) -> dict:
    """For the owner's report scripts that used to open the store's JSON file: the database's document when the store is master, else the file (raises as `json.loads` does)."""
    if is_master(data_dir, flag):
        return read(data_dir, flag)
    return json.loads(Path(path).read_text(encoding="utf-8"))
