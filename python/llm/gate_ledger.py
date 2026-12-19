"""The AI gate's ledger (table ai_ledger): the one-writer lock, append, read, and call rows merged with their results. Nothing here edits or deletes a row."""

from __future__ import annotations

import fcntl
import os
import sys
import threading
from contextlib import contextmanager
from pathlib import Path

import secret_store  # exact-value mask for a resolved API key; read-only, never reads the store here
from gate_base import ROOT, _atomic_module, ai_dir


_thread_lock = threading.RLock()


def _private_opener(path, flags):
    """For open(): a file this creates is 600; an existing file keeps its mode."""
    return os.open(path, flags, _atomic_module.PRIVATE_FILE_MODE)


@contextmanager
def _locked():
    """One writer at a time across threads and processes (Python and the Node server's CLI calls)."""
    directory = ai_dir()
    _atomic_module.make_private_dirs(directory)
    with _thread_lock:
        with open(directory / ".ledger.lock", "a", opener=_private_opener) as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(handle, fcntl.LOCK_UN)


# Where the ledger lives is `<data>/config/storage.json` "ai_ledger" (python/storage/storage_config.py): "json" (the default) is the JSONL file
# under the flock, "sqlite" is the ai_ledger table of data/db/holojob.db, where a write transaction (BEGIN IMMEDIATE) replaces the .ledger.lock for the
# ledger and the check-and-record of reserve() stays one atomic step. The flock stays for settings.json and the pricing overrides.
_local = threading.local()


def _data_dir() -> Path:
    return ai_dir().parent


def _storage():
    path = str(ROOT / "python")
    if path not in sys.path:
        sys.path.append(path)
    import storage.storage_config as config  # noqa: PLC0415 - lazy: this file is also run as a script from python/llm
    return config


def _ledger_conn():
    """This thread's connection to the database (opened once per thread and data folder; fails closed when it is not ready, or when a ledger file was never cut over)."""
    cache = _local.__dict__.setdefault("conns", {})
    key = str(_data_dir())
    if key not in cache:
        cache[key] = _storage().open_master_db(_data_dir(), "ai_ledger")
    return cache[key]


@contextmanager
def _ledger_locked():
    """The one-writer-at-a-time step of every ledger write (and of reserve's check-and-record): one BEGIN IMMEDIATE transaction."""
    conn = _ledger_conn()  # first: _storage() puts python/ on the path when this file runs as a script
    from storage.tx import tx  # noqa: PLC0415
    with tx(conn, "write"):
        _local.tx_conn = conn
        try:
            yield
        finally:
            _local.tx_conn = None


def _append(row: dict, base: dict | None = None) -> None:
    """Append one row; the ledger is never rewritten or truncated. A resolved API key is masked first (secret_store). `base` is the call row of a result row."""
    row = {k: secret_store.mask(v) if isinstance(v, str) else v for k, v in row.items()}
    conn = getattr(_local, "tx_conn", None)
    if conn is None:
        raise RuntimeError("ledger write outside _ledger_locked()")
    from storage import ledger_repo  # noqa: PLC0415
    ledger_repo.append(conn, row, base)


def read_ledger() -> list[dict]:
    conn = getattr(_local, "tx_conn", None)
    if _storage().unwritten(_data_dir(), "ai_ledger") and conn is None:
        return []
    from storage import ledger_repo  # noqa: PLC0415
    from storage.tx import tx  # noqa: PLC0415
    if conn is not None:
        return ledger_repo.read_all(conn)
    conn = _ledger_conn()
    with tx(conn, "read"):
        return ledger_repo.read_all(conn)


def _calls(rows: list[dict]) -> list[dict]:
    """Call rows merged with their result row (actual tokens and cost when known)."""
    results = {r.get("id"): r for r in rows if r.get("type") == "result"}
    merged = []
    for row in rows:
        if row.get("type") != "call":
            continue
        result = results.get(row.get("id"))
        if result:
            row = {**row, **{k: result[k] for k in ("inputTokens", "outputTokens", "tokensAreEstimate", "cost", "cachedInputTokens",
                                  "serviceTierActual", "costTier", "flexUnavailable", "longContextUnpriced",
                                  "httpStatuses", "httpErrors", "notBilled")
                             if k in result and result[k] is not None},
                   "ok": result.get("ok"), "error": result.get("error")}
            if "costTier" in result and result.get("cost") is None:
                # Served at a tier with no price (or beyond the priced context): the pre-call estimate keeps counting
                # against the budget, so unknown spend is never read as zero, and the call is flagged unpriced.
                row = {**row, "costUnpriced": True}
        merged.append(row)
    return merged
