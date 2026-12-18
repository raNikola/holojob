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

FLAG_STORE = {"job_history": "history", "filtered_ads": "filtered", "scored_jobs": "scored", "manual_jobs": "manual",
              "paid_fit3": "paid_fit3", "paid_jobops": "paid_jobops", "paid_qualification": "paid_qualification", "applications": "applications", "application_settings": "application_settings"}  # flag -> porting store (the masters of stages 3 and 4)


def is_master(data_dir: Path, flag: str) -> bool:
    """True when the database is this store's home (`storage_config.holds`): a bad storage.json or a retired store still in its file raises."""
    return storage_config.holds(Path(data_dir), flag)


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
    conn = storage_config.open_read_db(Path(data_dir), flag)
    try:
        with tx(conn, "read"):
            return store.compose_slim(conn) if slim and hasattr(store, "compose_slim") else store.compose(conn)
    finally:
        conn.close()


def write(data_dir: Path, flag: str, doc: dict) -> bool:
    """Replace the store with `doc`. False (and nothing written, no revision change) when the database already holds exactly this document."""
    store = porting.BY_NAME[FLAG_STORE[flag]]
    conn = storage_config.open_db(Path(data_dir), flag)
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


# --- the job history ledger, addressed by its file path ---------------------------------------------------------------------------------------------
# Everything that used to open `<data>/jobs/job_history.json` goes through these when the store is master. Only the canonical path counts: a ledger given
# by `--ledger`, or a temp copy outside a data folder's `jobs/`, is a plain file whatever the flags say.

LEDGER_NAME = "job_history.json"


def ledger_dir(path) -> Path | None:
    """The data folder when `path` is `<data>/jobs/job_history.json` and that folder's `job_history` flag is `sqlite`, else None. A bad storage.json raises."""
    p = Path(path)
    if p.name != LEDGER_NAME or p.parent.name != "jobs":
        return None
    data_dir = p.parent.parent
    if "job_history" not in storage_config.RETIRED and not storage_config.config_path(data_dir).exists():
        return None
    return data_dir if is_master(data_dir, "job_history") else None


def ledger_state(data_dir: Path) -> tuple[bool, int | None]:
    """(the ledger exists in the database, its generation). One read transaction. A ledger with no rows and no meta does not exist."""
    conn = storage_config.open_read_db(Path(data_dir), "job_history")
    try:
        with tx(conn, "read"):
            rows = conn.execute("SELECT EXISTS (SELECT 1 FROM job_history) OR EXISTS (SELECT 1 FROM history_meta)").fetchone()[0]
            row = conn.execute("SELECT value_json FROM history_meta WHERE key = 'generation'").fetchone()
            gen = json.loads(row[0]) if row else None
            return bool(rows), gen if isinstance(gen, int) and not isinstance(gen, bool) else None
    finally:
        conn.close()


def ledger_sha(path) -> str:
    """What stands for the ledger's bytes in a check that the ledger did not change between two steps: `db:<revision>` in master mode (it moves with every write), else the file's sha256."""
    import hashlib  # noqa: PLC0415
    data_dir = ledger_dir(path)
    if data_dir is not None:
        conn = storage_config.open_read_db(data_dir, "job_history")
        try:
            return f"db:{revision(conn, 'job_history')}"
        finally:
            conn.close()
    p = Path(path)
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else "none"


def read_ledger_raw(path) -> dict:
    """For readers that parsed the file themselves: the ledger document, from the database when it is master there. Behaves like reading the file:
    FileNotFoundError when there is no ledger, ValueError when it is not a ledger (a database trouble raises its own error and is never swallowed into "no ledger")."""
    data_dir = ledger_dir(path)
    if data_dir is None:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    exists, _ = ledger_state(data_dir)
    if not exists:
        raise FileNotFoundError(str(path))
    doc = read(data_dir, "job_history")
    if not isinstance(doc.get("jobs"), dict):
        raise ValueError("the ledger in the database holds no jobs")
    return doc


# --- the scored list and the hand-entered jobs, addressed by their file paths (stage 4a, master) ------------------------------------------------------------
# Everything that used to open `<data>/jobs/scored_jobs.json` or `manual_jobs.json` goes through these. Only the canonical path counts (a scratch scoring beside the
# real one, a `--scored` temp copy, a fixture outside a data folder's `jobs/` are plain files whatever the flags say).

JOBS_FILES = {"scored_jobs": "scored_jobs.json", "manual_jobs": "manual_jobs.json"}


def jobs_dir(path, flag: str) -> Path | None:
    """The data folder when `path` is that store's canonical file and the store's flag is `sqlite`, else None. A bad storage.json raises."""
    p = Path(path)
    if p.name != JOBS_FILES[flag] or p.parent.name != "jobs":
        return None
    data_dir = p.parent.parent
    if flag not in storage_config.RETIRED and not storage_config.config_path(data_dir).exists():
        return None
    return data_dir if is_master(data_dir, flag) else None


def jobs_exist(data_dir: Path, flag: str) -> bool:
    """The store holds a document in the database (rows or document parts). A store with neither is as good as an absent file."""
    table = {"scored_jobs": "jobs", "manual_jobs": "manual_jobs"}[flag]
    doc_store = FLAG_STORE[flag]
    conn = storage_config.open_read_db(Path(data_dir), flag)
    try:
        with tx(conn, "read"):
            return bool(conn.execute(f"SELECT EXISTS (SELECT 1 FROM {table}) OR EXISTS (SELECT 1 FROM store_docs WHERE store = ?)", (doc_store,)).fetchone()[0])
    finally:
        conn.close()


def read_jobs_file(path, flag: str) -> dict:
    """The document of `path`: from the database when the store is master there, else parsed from the file. Behaves like reading the file: FileNotFoundError when
    there is none, ValueError when it is not JSON (a database trouble raises its own error and is never taken for "no file")."""
    data_dir = jobs_dir(path, flag)
    if data_dir is None:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    if not jobs_exist(data_dir, flag):
        raise FileNotFoundError(str(path))
    return read(data_dir, flag)


def jobs_file_exists(path, flag: str) -> bool:
    data_dir = jobs_dir(path, flag)
    return Path(path).exists() if data_dir is None else jobs_exist(data_dir, flag)


def write_jobs_file(path, flag: str, doc: dict) -> bool:
    """Master: replace the store with `doc` in one transaction and return True (the frozen file is never touched). Not master: return False, the caller writes the file."""
    data_dir = jobs_dir(path, flag)
    if data_dir is None:
        return False
    write(data_dir, flag, doc)
    return True


def jobs_stamp(path, flag: str) -> str:
    """What stands for the store's bytes in a check that it did not change between two steps: `db:<revision>` when master, else the file's mtime and size."""
    data_dir = jobs_dir(path, flag)
    if data_dir is not None:
        conn = storage_config.open_read_db(data_dir, flag)
        try:
            return f"db:{revision(conn, flag)}"
        finally:
            conn.close()
    p = Path(path)
    if not p.exists():
        return "none"
    st = p.stat()
    return f"{st.st_mtime_ns}:{st.st_size}"


# --- the paid-answer caches, addressed by their file paths (stage 5, master) --------------------------------------------------------------------------------
# `<data>/cache/fit3.json`, `jobops-fit.json`, `qualification.json`. A paid answer is committed in ONE write transaction (synchronous FULL) the moment it arrives, which is
# what the append-only journal did for the file stores. Only the canonical path counts.

ANSWER_FILES = {"fit3.json": "paid_fit3", "jobops-fit.json": "paid_jobops", "qualification.json": "paid_qualification"}


def answers_flag(path) -> str | None:
    """The flag of the cache `path` when it is the canonical file of a store whose flag is `sqlite`, else None. A bad storage.json raises."""
    p = Path(path)
    flag = ANSWER_FILES.get(p.name)
    if flag is None or p.parent.name != "cache":
        return None
    if flag not in storage_config.RETIRED and not storage_config.config_path(p.parent.parent).exists():
        return None
    return flag if is_master(p.parent.parent, flag) else None


def answers_read(path, flag: str) -> dict:
    """The cache document (`entries` plus its other top-level keys) from the database."""
    return read(Path(path).parent.parent, flag)


def answers_put(path, flag: str, entries: dict, *, replace: bool = True, extras: dict | None = None) -> int:
    """Commit `entries` (and `extras`, the cache's other top-level keys) in one transaction. With `replace` false an existing key keeps its answer. Returns how many rows changed."""
    store = porting.BY_NAME[FLAG_STORE[flag]]
    conn = storage_config.open_db(Path(path).parent.parent, flag)
    changed = 0
    try:
        with tx(conn, "write"):
            created = porting._now_iso()
            for key, entry in entries.items():
                had = conn.execute("SELECT 1 FROM paid_answers WHERE feature = ? AND answer_key = ?", (store.feature, key)).fetchone()
                if had and not replace:
                    continue
                if had:
                    conn.execute("UPDATE paid_answers SET answer_json = ? WHERE feature = ? AND answer_key = ?", (porting._dumps(entry), store.feature, key))
                else:
                    conn.execute("INSERT INTO paid_answers (feature, answer_key, fingerprint, answer_json, cost_usd, created_at, row_version) VALUES (?, ?, NULL, ?, NULL, ?, ?)",
                                 (store.feature, key, porting._dumps(entry), created, porting.ROW_VERSION))
                changed += 1
            for key, value in (extras or {}).items():
                if key == "entries":
                    continue
                conn.execute("INSERT INTO store_docs (store, key, value_json) VALUES (?, ?, ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json",
                             (store.name, key, porting._dumps(value)))
            if changed or extras:
                _bump(conn, flag)
    finally:
        conn.close()
    return changed


def answers_exist(path, flag: str) -> bool:
    conn = storage_config.open_read_db(Path(path).parent.parent, flag)
    try:
        with tx(conn, "read"):
            return bool(conn.execute("SELECT EXISTS (SELECT 1 FROM paid_answers WHERE feature = ?)", (porting.BY_NAME[FLAG_STORE[flag]].feature,)).fetchone()[0])
    finally:
        conn.close()


# --- any reader that is handed a path -----------------------------------------------------------------------------------------------------------------
# For the owner's measurement and report scripts, which name a file: a canonical `<data>/<folder>/<name>` of a store that lives in the database is read
# from the database, every other path is an ordinary file.

_DB_FILES = {("applications", "applications.json"): "applications", ("applications", "settings.json"): "application_settings",
             ("jobs", "job_history.json"): "job_history", ("jobs", "filtered_ads.json"): "filtered_ads", ("jobs", "scored_jobs.json"): "scored_jobs",
             ("jobs", "manual_jobs.json"): "manual_jobs", ("cache", "fit3.json"): "paid_fit3", ("cache", "jobops-fit.json"): "paid_jobops",
             ("cache", "qualification.json"): "paid_qualification"}


def read_json(path) -> dict:
    """The document a reader of `path` wants (see above). A file that does not exist raises FileNotFoundError, as reading it would; so does a jobs store
    that holds nothing."""
    p = Path(path)
    flag = _DB_FILES.get((p.parent.name, p.name))
    if flag not in storage_config.RETIRED:
        return json.loads(p.read_text(encoding="utf-8"))
    data_dir = p.parent.parent
    if flag == "job_history":
        return read_ledger_raw(p)
    if flag in ("scored_jobs", "manual_jobs"):
        return read_jobs_file(p, flag)
    storage_config.holds(data_dir, flag)
    if storage_config.unwritten(data_dir, flag):
        raise FileNotFoundError(str(p))
    return read(data_dir, flag)
