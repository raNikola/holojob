"""connect(): the only place that opens the database for the Python side. Twin of scripts/db/connect.js; same order and same pragmas.

Refuse the real data folder when tests or the isolation guard are active; create the folder 700 and an empty file 600 before SQLite sees it;
open; set the pragmas (busy_timeout first, WAL, foreign_keys, synchronous FULL); check the SQLite version and that the schema is not newer
than this code; apply pending migrations. The connection is in autocommit mode: transactions are explicit (tx.py), never implicit.
"""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path

from job_scoring.atomic_write import PRIVATE_FILE_MODE, make_private_dirs

from .isolation import assert_not_real_database
from .migrate import MIGRATIONS_DIR, check_schema_not_newer, load_migrations, migrate

MIN_SQLITE_VERSION = (3, 37, 0)  # STRICT tables; the runtime image has 3.40.1, Node 26 bundles 3.54.1
BUSY_TIMEOUT_MS = 30000


def _ensure_private_file(path: Path) -> None:
    make_private_dirs(path.parent)
    try:
        os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, PRIVATE_FILE_MODE))
    except FileExistsError:
        pass  # an existing file keeps its mode


def connect(
    file: str | os.PathLike,
    read_only: bool = False,
    run_migrations: bool = True,
    busy_timeout_ms: int = BUSY_TIMEOUT_MS,
    migrations_dir: Path = MIGRATIONS_DIR,
) -> sqlite3.Connection:
    assert_not_real_database(file)
    name = os.fspath(file)
    if name != ":memory:" and not read_only:
        _ensure_private_file(Path(name))
    target = f"file:{Path(name).resolve()}?mode=ro" if read_only and name != ":memory:" else name
    conn = sqlite3.connect(target, uri=read_only and name != ":memory:", isolation_level=None, timeout=busy_timeout_ms / 1000, check_same_thread=False)
    try:
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout = {int(busy_timeout_ms)}")
        if not read_only:
            conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA synchronous = FULL")
        if tuple(int(p) for p in sqlite3.sqlite_version.split(".")) < MIN_SQLITE_VERSION:
            raise RuntimeError(f"SQLite {sqlite3.sqlite_version} is older than {'.'.join(map(str, MIN_SQLITE_VERSION))} (STRICT tables)")
        check_schema_not_newer(conn, load_migrations(migrations_dir))
        if run_migrations and not read_only:
            migrate(conn, migrations_dir)
        return conn
    except BaseException:
        conn.close()
        raise
