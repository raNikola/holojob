"""Transactions. Twin of scripts/db/tx.js: `with tx(conn, 'write'):` is BEGIN IMMEDIATE (the write lock first, so a conflict is a wait, never a
failure halfway through a read-then-write upgrade); `with tx(conn, 'read'):` is one snapshot. The body is short: no model call, no network,
no subprocess, no file write. Only taking the lock is retried, so a retry never repeats a side effect of the body.
"""

from __future__ import annotations

import contextlib
import sqlite3

DEFAULT_RETRIES = 2  # extra attempts to take the lock after the busy timeout ran out (3 tries in all)


class BusyError(Exception):
    """Another connection held the lock for longer than the busy timeout (after the retries)."""


def _is_busy(err: sqlite3.OperationalError) -> bool:
    code = getattr(err, "sqlite_errorcode", None)
    if code is not None:
        return (code & 0xFF) in (5, 6)
    return "locked" in str(err).lower() or "busy" in str(err).lower()


@contextlib.contextmanager
def tx(conn: sqlite3.Connection, mode: str, retries: int = DEFAULT_RETRIES):
    if mode not in ("read", "write"):
        raise ValueError(f"tx mode must be 'read' or 'write', got {mode}")
    if conn.in_transaction:
        raise RuntimeError("tx: a transaction is already open on this connection (no nesting)")
    sql = "BEGIN IMMEDIATE" if mode == "write" else "BEGIN"
    attempts = (retries if mode == "write" else 0) + 1
    for attempt in range(attempts):
        try:
            conn.execute(sql)
            break
        except sqlite3.OperationalError as err:
            if not _is_busy(err):
                raise
            if attempt == attempts - 1:
                raise BusyError(str(err)) from err
    try:
        yield conn
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    else:
        try:
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
