"""Optimistic row revision. Twin of scripts/db/rev.js (SQLITE_MIGRATION_PLAN section 6, rule 6): UPDATE ... SET ..., rev = rev + 1
WHERE <key> = ? AND rev = ?; zero changed rows is a conflict the caller handles. Names are code, never input."""

from __future__ import annotations

import re
import sqlite3

_IDENT = re.compile(r"^[a-z][a-z0-9_]*$")


def _ident(name: str) -> str:
    if not _IDENT.match(name):
        raise ValueError(f"unsafe SQL identifier: {name}")
    return name


def update_with_rev(conn: sqlite3.Connection, table: str, key_column: str, key, expected_rev: int, values: dict) -> bool:
    """True when the row was at `expected_rev` and was updated (its rev is now expected_rev + 1); False on a conflict or a missing row."""
    if not values:
        raise ValueError("update_with_rev: nothing to set")
    assignments = ", ".join(f"{_ident(c)} = ?" for c in values)
    sql = f"UPDATE {_ident(table)} SET {assignments}, rev = rev + 1 WHERE {_ident(key_column)} = ? AND rev = ?"
    cursor = conn.execute(sql, (*values.values(), key, expected_rev))
    return cursor.rowcount == 1
