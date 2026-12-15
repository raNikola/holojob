"""The migration runner. Twin of scripts/db/migrate.js: the same db/migrations/NNNN_name.sql files, the same checksums (sha256 of the bytes).

All pending files run in ONE write transaction, so a half-applied schema cannot exist and two runtimes starting together serialise on the
write lock. An applied file that was edited, or a database whose highest version the code does not know, is refused.
"""

from __future__ import annotations

import hashlib
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .tx import tx

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = ROOT / "db" / "migrations"
_FILE = re.compile(r"^(\d{4})_([a-z0-9_]+)\.sql$")
MIGRATIONS_TABLE_SQL = (
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL, checksum TEXT NOT NULL) STRICT"
)


class SchemaTooNew(Exception):
    """The database records a migration this code does not have."""


def load_migrations(directory: Path = MIGRATIONS_DIR) -> list[dict]:
    """The migration files in order: [{version, name, sql, checksum}]. Raises on a gap or a malformed name."""
    result = []
    for path in sorted(Path(directory).glob("*.sql")):
        match = _FILE.match(path.name)
        if not match:
            raise ValueError(f"migration file name must be NNNN_name.sql: {path.name}")
        data = path.read_bytes()
        result.append({"version": int(match[1]), "name": match[2], "sql": data.decode("utf-8"), "checksum": hashlib.sha256(data).hexdigest()})
    for index, item in enumerate(result):
        if item["version"] != index + 1:
            raise ValueError(f"migrations must be numbered 0001, 0002, ... without a gap (found {item['version']} at position {index + 1})")
    return result


def _has_table(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


def is_empty_database(conn: sqlite3.Connection) -> bool:
    """No table of its own (a brand-new file; `schema_migrations` alone does not count). Reads only."""
    return conn.execute(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'"
    ).fetchone()[0] == 0


def pending_versions(conn: sqlite3.Connection, migrations: list[dict]) -> list[int]:
    applied = {r[0] for r in conn.execute("SELECT version FROM schema_migrations")} if _has_table(conn, "schema_migrations") else set()
    return [m["version"] for m in migrations if m["version"] not in applied]


def check_schema_not_newer(conn: sqlite3.Connection, migrations: list[dict]) -> None:
    """Refuses a database whose recorded versions the code does not have, or whose applied file changed. Writes nothing."""
    if not _has_table(conn, "schema_migrations"):
        return
    known = {m["version"]: m for m in migrations}
    for version, name, checksum in conn.execute("SELECT version, name, checksum FROM schema_migrations ORDER BY version"):
        mine = known.get(version)
        if mine is None:
            raise SchemaTooNew(
                f"The database is at schema {version} ({name}), newer than this code knows ({len(migrations)}). Update the application, do not open it with an older one."
            )
        if mine["checksum"] != checksum:
            raise ValueError(f"Migration {version} ({name}) was changed after it was applied (checksum differs). Add a new migration instead.")


def split_statements(sql: str) -> list[str]:
    """One statement at a time, so the whole file runs inside our transaction (executescript would commit first)."""
    statements, current = [], ""
    for line in sql.splitlines(keepends=True):
        current += line
        if sqlite3.complete_statement(current):
            if current.strip():
                statements.append(current.strip())
            current = ""
    if current.strip() and not all(part.strip().startswith("--") for part in current.strip().splitlines() if part.strip()):
        statements.append(current.strip())
    return statements


def migrate(conn: sqlite3.Connection, directory: Path = MIGRATIONS_DIR, now=None) -> list[int]:
    """Applies every pending migration in one write transaction. Returns the versions applied (empty when the schema is current)."""
    migrations = load_migrations(directory)
    stamp = now or (lambda: datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"))
    with tx(conn, "write"):
        conn.execute(MIGRATIONS_TABLE_SQL)
        check_schema_not_newer(conn, migrations)
        applied = {row[0] for row in conn.execute("SELECT version FROM schema_migrations")}
        done = []
        for item in migrations:
            if item["version"] in applied:
                continue
            for statement in split_statements(item["sql"]):
                conn.execute(statement)
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)",
                (item["version"], item["name"], stamp(), item["checksum"]),
            )
            done.append(item["version"])
        return done
