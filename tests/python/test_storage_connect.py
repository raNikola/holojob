"""python/storage: connect, pragmas, the shared migrations, transactions, row revision, test isolation. Temp databases only."""

import os
import sqlite3
import stat

import pytest

import storage
from storage import BusyError, RealDatabaseRefused, SchemaTooNew, connect, load_migrations, migrate, tx, update_with_rev
from storage.isolation import isolation_active

TABLES = [
    "accounts", "ad_owner_data", "ai_ledger", "ai_memory", "application_events", "application_settings", "applications", "auth_events", "candidate_docs", "db_writers", "discovered_jobs", "filtered_ads", "history_meta", "history_text", "job_facts", "job_history", "job_state", "job_text", "job_text_derived", "jobs",
    "manual_jobs", "paid_answers", "runs", "schema_migrations", "server_imports", "sessions", "store_docs",
]


def mode(path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def test_connect_creates_private_folder_and_file_and_applies_pragmas_and_schema(tmp_path):
    file = tmp_path / "db" / "holojob.db"
    conn = connect(file)
    try:
        assert mode(file.parent) == 0o700 and mode(file) == 0o600
        pragma = lambda name: conn.execute(f"PRAGMA {name}").fetchone()[0]  # noqa: E731
        assert pragma("journal_mode") == "wal"
        assert pragma("foreign_keys") == 1
        assert pragma("synchronous") == 2
        assert pragma("busy_timeout") == 30000
        names = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        assert names == TABLES
        with pytest.raises(sqlite3.Error, match="INTEGER"):  # STRICT: the engine enforces the column type
            conn.execute("INSERT INTO job_state (match_key, job_id, status, rev) VALUES ('k', 'j', 'new', 'not a number')")
        assert mode(f"{file}-wal") == 0o600
    finally:
        conn.close()


def test_migrations_are_idempotent_and_record_the_checksum(tmp_path):
    file = tmp_path / "holojob.db"
    connect(file).close()
    conn = connect(file)
    try:
        assert migrate(conn) == []
        rows = conn.execute("SELECT version, checksum FROM schema_migrations").fetchall()
        assert len(rows) == len(load_migrations()) and rows[0]["checksum"] == load_migrations()[0]["checksum"]
    finally:
        conn.close()


def test_refuses_a_newer_schema_and_an_edited_applied_migration(tmp_path):
    file = tmp_path / "holojob.db"
    conn = connect(file)
    conn.execute("INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (99, 'future', 'now', 'x')")
    conn.close()
    with pytest.raises(SchemaTooNew):
        connect(file)

    migrations = tmp_path / "migrations"
    migrations.mkdir()
    (migrations / "0001_a.sql").write_text("CREATE TABLE a (x INTEGER) STRICT;")
    edited = tmp_path / "edited.db"
    connect(edited, migrations_dir=migrations).close()
    (migrations / "0001_a.sql").write_text("CREATE TABLE a (x INTEGER, y INTEGER) STRICT;")
    with pytest.raises(ValueError, match="changed after it was applied"):
        connect(edited, migrations_dir=migrations)


def test_pending_migrations_apply_all_or_nothing_with_comments_and_semicolons(tmp_path):
    migrations = tmp_path / "migrations"
    migrations.mkdir()
    (migrations / "0001_a.sql").write_text("CREATE TABLE a (x INTEGER) STRICT;\n-- a comment; with a semicolon\nINSERT INTO a VALUES (1);\n-- trailing comment")
    (migrations / "0002_b.sql").write_text("CREATE TABLE b (x INTEGER) STRICT; THIS IS NOT SQL;")
    file = tmp_path / "holojob.db"
    with pytest.raises(sqlite3.Error):
        connect(file, migrations_dir=migrations)
    check = connect(file, run_migrations=False)
    assert check.execute("SELECT count(*) FROM sqlite_master WHERE name IN ('a', 'b', 'schema_migrations')").fetchone()[0] == 0  # nothing half-applied
    check.close()
    (migrations / "0002_b.sql").write_text("CREATE TABLE b (x INTEGER) STRICT;")
    ok = connect(file, migrations_dir=migrations)
    assert [r[0] for r in ok.execute("SELECT version FROM schema_migrations ORDER BY version")] == [1, 2]
    assert ok.execute("SELECT x FROM a").fetchone()[0] == 1
    ok.close()


def test_migration_files_with_a_gap_or_a_bad_name_are_refused(tmp_path):
    (tmp_path / "0002_b.sql").write_text("SELECT 1;")
    with pytest.raises(ValueError, match="gap"):
        load_migrations(tmp_path)
    (tmp_path / "x.sql").write_text("SELECT 1;")
    with pytest.raises(ValueError, match="NNNN_name"):
        load_migrations(tmp_path)


def test_read_only_open_creates_and_migrates_nothing(tmp_path):
    with pytest.raises(sqlite3.OperationalError):
        connect(tmp_path / "missing.db", read_only=True)
    assert not (tmp_path / "missing.db").exists()
    file = tmp_path / "holojob.db"
    connect(file).close()
    ro = connect(file, read_only=True)
    try:
        assert ro.execute("SELECT count(*) FROM jobs").fetchone()[0] == 0
        with pytest.raises(sqlite3.OperationalError):
            ro.execute("INSERT INTO runs VALUES ('a', 'b', 'c', NULL, NULL, 'd')")
    finally:
        ro.close()


def _run(conn, run_id):
    conn.execute("INSERT INTO runs (run_id, kind, started_at, record_json) VALUES (?, 'k', 't', '{}')", (run_id,))


def _count(conn):
    return conn.execute("SELECT count(*) FROM runs").fetchone()[0]


def test_tx_commits_and_rolls_back_everything_on_an_error(tmp_path):
    conn = connect(tmp_path / "holojob.db")
    with tx(conn, "write"):
        _run(conn, "a")
    assert _count(conn) == 1
    with pytest.raises(RuntimeError, match="boom"):
        with tx(conn, "write"):
            _run(conn, "b")
            _run(conn, "c")
            raise RuntimeError("boom")
    assert _count(conn) == 1 and not conn.in_transaction
    with pytest.raises(sqlite3.IntegrityError):
        with tx(conn, "write"):
            _run(conn, "d")
            _run(conn, "a")  # duplicate key: the first insert goes too
    assert _count(conn) == 1
    with pytest.raises(RuntimeError, match="no nesting"):
        with tx(conn, "write"):
            with tx(conn, "write"):
                pass
    assert _count(conn) == 1
    conn.close()


def test_a_read_transaction_is_one_snapshot(tmp_path):
    file = tmp_path / "holojob.db"
    reader, writer = connect(file), connect(file)
    with tx(reader, "read"):
        assert _count(reader) == 0
        with tx(writer, "write"):
            _run(writer, "a")
        assert _count(reader) == 0  # still the old snapshot
    assert _count(reader) == 1
    reader.close()
    writer.close()


def test_a_writer_waits_for_the_busy_timeout_then_fails_with_busy_error(tmp_path):
    import time

    file = tmp_path / "holojob.db"
    holder, waiter = connect(file), connect(file, busy_timeout_ms=60)
    holder.execute("BEGIN IMMEDIATE")
    started = time.monotonic()
    with pytest.raises(BusyError):
        with tx(waiter, "write", retries=0):
            _run(waiter, "a")
    assert time.monotonic() - started >= 0.05
    started = time.monotonic()
    ran = []
    with pytest.raises(BusyError):
        with tx(waiter, "write", retries=2):
            ran.append(1)
    assert time.monotonic() - started >= 0.15 and not ran  # three tries; the body never ran without the lock
    holder.execute("ROLLBACK")
    with tx(waiter, "write"):
        _run(waiter, "a")
    assert _count(waiter) == 1
    holder.close()
    waiter.close()


def test_update_with_rev_only_updates_a_row_still_at_the_revision_read(tmp_path):
    conn = connect(tmp_path / "holojob.db")
    conn.execute("INSERT INTO job_state (match_key, job_id, status) VALUES ('k', 'j', 'new')")
    assert update_with_rev(conn, "job_state", "match_key", "k", 0, {"status": "saved"}) is True
    assert update_with_rev(conn, "job_state", "match_key", "k", 0, {"status": "rejected"}) is False  # stale
    assert update_with_rev(conn, "job_state", "match_key", "missing", 0, {"status": "saved"}) is False
    row = conn.execute("SELECT status, rev FROM job_state WHERE match_key = 'k'").fetchone()
    assert (row["status"], row["rev"]) == ("saved", 1)
    with pytest.raises(ValueError, match="unsafe"):
        update_with_rev(conn, "job_state; DROP TABLE jobs", "match_key", "k", 1, {"status": "x"})
    conn.close()


# --- test isolation: connect() refuses the real data folder ------------------------------------------------------------------------------


def test_connect_refuses_the_genuine_real_paths_and_creates_nothing():
    """The genuine paths are only handed to connect(), which must raise before any file access (nothing under the real folder is opened)."""
    from pathlib import Path

    repo = Path(storage.__file__).resolve().parents[2]
    for target in (
        repo / "data" / "db" / "holojob.db",
        "/mnt/storage/apps/holojob/data/db/holojob.db",
        os.path.relpath(repo / "data" / "db" / "holojob.db"),
        repo / "data" / "jobs" / ".." / "db" / "holojob.db",
    ):
        with pytest.raises(RealDatabaseRefused):
            connect(target)
        with pytest.raises(RealDatabaseRefused):
            connect(target, read_only=True)


def test_connect_refuses_a_symlink_into_a_real_folder_and_creates_nothing(tmp_path, monkeypatch):
    pretend_real = tmp_path / "pretend-real"
    (pretend_real / "db").mkdir(parents=True)
    monkeypatch.setenv("HOLOJOB_REAL_DATA_DIRS", str(pretend_real))
    link = tmp_path / "link"
    link.symlink_to(pretend_real / "db")
    for target in (link / "holojob.db", pretend_real / "db" / "holojob.db", pretend_real / "db" / "sub" / ".." / "holojob.db"):
        with pytest.raises(RealDatabaseRefused):
            connect(target)
    assert list((pretend_real / "db").iterdir()) == []  # no file, no -wal, no folder


def test_temp_paths_and_memory_are_allowed_and_the_switch_follows_the_environment(tmp_path, monkeypatch):
    connect(tmp_path / "holojob.db").close()
    connect(":memory:", run_migrations=False).close()
    assert isolation_active()  # under pytest
    monkeypatch.delenv("PYTEST_CURRENT_TEST")
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(tmp_path))
    assert isolation_active()  # a test data folder alone is enough
    pretend_real = tmp_path / "pretend-real"
    pretend_real.mkdir()
    monkeypatch.setenv("HOLOJOB_REAL_DATA_DIRS", str(pretend_real))
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(pretend_real))
    assert not isolation_active()  # production pointing at its own folder is not "a test"
    monkeypatch.delenv("HOLOJOB_DATA_DIR")
    assert not isolation_active()


# Single migration owner (owner decision 2026-12-15): Python migrates, behind a verified snapshot; a brand-new empty database needs none.
_DIR = [None]


def _two_dirs(tmp_path):
    one, two = tmp_path / "m1", tmp_path / "m2"
    for folder in (one, two):
        folder.mkdir()
        (folder / "0001_a.sql").write_text("CREATE TABLE a (x INTEGER) STRICT;")
    (two / "0002_b.sql").write_text("CREATE TABLE b (x INTEGER) STRICT;")
    _DIR[0] = two
    return one, two


def _tables(file, migrations_dir=None):
    conn = connect(file, read_only=True, migrations_dir=migrations_dir or _DIR[0])
    try:
        return sorted(r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")), [r[0] for r in conn.execute("SELECT version FROM schema_migrations")]
    finally:
        conn.close()


def test_a_new_empty_database_migrates_without_a_snapshot(tmp_path):
    _, two = _two_dirs(tmp_path)
    connect(tmp_path / "db" / "holojob.db", migrations_dir=two).close()
    assert not (tmp_path / "db" / "snapshots").exists()


def test_an_existing_database_gets_a_verified_snapshot_before_it_is_migrated(tmp_path):
    one, two = _two_dirs(tmp_path)
    file = tmp_path / "db" / "holojob.db"
    conn = connect(file, migrations_dir=one)
    conn.execute("INSERT INTO a VALUES (7)")
    conn.close()
    connect(file, migrations_dir=two).close()
    snaps = list((tmp_path / "db" / "snapshots").glob("cutover-*.db"))
    assert len(snaps) == 1 and mode(snaps[0]) == 0o600
    old = connect(snaps[0], read_only=True, migrations_dir=one)  # the snapshot is the state BEFORE the migration
    try:
        assert [r[0] for r in old.execute("SELECT version FROM schema_migrations")] == [1] and old.execute("SELECT x FROM a").fetchone()[0] == 7
    finally:
        old.close()
    assert _tables(file)[1] == [1, 2]
    connect(file, migrations_dir=two).close()  # a current database needs nothing
    assert len(list((tmp_path / "db" / "snapshots").glob("cutover-*.db"))) == 1


def test_a_failed_snapshot_blocks_the_migration_and_changes_nothing(tmp_path):
    from storage import MigrationBlocked
    one, two = _two_dirs(tmp_path)
    file = tmp_path / "db" / "holojob.db"
    connect(file, migrations_dir=one).close()
    (tmp_path / "db" / "snapshots").write_text("a file where the snapshot folder should be")
    before = _tables(file)
    with pytest.raises(MigrationBlocked):
        connect(file, migrations_dir=two)
    assert _tables(file) == before == (["a", "schema_migrations"], [1])


def test_a_snapshot_that_does_not_verify_blocks_the_migration(tmp_path, monkeypatch):
    from storage import MigrationBlocked, snapshot
    one, two = _two_dirs(tmp_path)
    file = tmp_path / "db" / "holojob.db"
    connect(file, migrations_dir=one).close()
    monkeypatch.setattr(snapshot, "verify_snapshot", lambda path, counts: "integrity_check failed")
    with pytest.raises(MigrationBlocked):
        connect(file, migrations_dir=two)
    assert _tables(file)[1] == [1]
    assert not list((tmp_path / "db" / "snapshots").glob("cutover-*.db"))  # no unverified snapshot is left behind
