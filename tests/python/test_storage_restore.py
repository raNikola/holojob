"""The database snapshot as the regular backup: taken before a Recalculate while a store is master in the database, restored by a command that verifies first.

Invariants: nothing is snapshotted while every store is a file; with a master store a verified `recalculate` snapshot is made (last 3 kept) and a failure stops
the Recalculate; a restore never moves anything before the snapshot verifies, keeps the old database, and gives back exactly the snapshot's rows."""

import json
import sqlite3
from pathlib import Path

import pytest

import filtered_ads
from storage import cutover, master, restore, snapshot, storage_config as sc
from storage.connect import connect
from storage.snapshot import list_snapshots


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "data" / "jobs" / ".pipeline.lock"))
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)
    (tmp_path / "data" / "jobs").mkdir(parents=True)
    store = filtered_ads.empty()
    filtered_ads.apply_run(store, "r1", "2026-12-01T10:00:00+00:00", "k", [{"jobId": "a", "source": "p", "title": "T", "company": "C", "reason": "x"}])
    filtered_ads.save(tmp_path, store)
    return tmp_path / "data"


def test_nothing_is_snapshotted_while_every_store_is_a_file(data):
    assert restore.snapshot_before_recalculate(data) is None
    assert not (data / "db").exists()


def test_a_master_store_gets_a_verified_snapshot_before_a_recalculate_and_the_last_three_are_kept(data):
    cutover.cutover(data, "filtered_ads")
    for _ in range(5):
        out = restore.snapshot_before_recalculate(data)
        assert out and out["path"].name.startswith("recalculate-")
    assert len(list_snapshots(data / "db" / "snapshots", "recalculate")) == 3


def test_a_snapshot_that_cannot_be_made_stops_the_recalculate(data, monkeypatch):
    import run_scoring
    cutover.cutover(data, "filtered_ads")

    class Args:
        output = data / "jobs" / "scored_jobs.json"
    with monkeypatch.context() as patch:
        patch.setattr(restore, "create_snapshot", lambda *a, **k: (_ for _ in ()).throw(snapshot.SnapshotFailed("disk full")))
        assert run_scoring._snapshot_before_recalculate(Args) is False
    assert run_scoring._snapshot_before_recalculate(Args) is True


def test_a_restore_gives_back_exactly_the_snapshot_and_keeps_the_old_database(data):
    cutover.cutover(data, "filtered_ads")
    snap = restore.snapshot_before_recalculate(data)["path"]
    before = master.read(data, "filtered_ads")
    store = filtered_ads.load(data.parent)
    filtered_ads.apply_run(store, "r2", "2026-12-02T10:00:00+00:00", "k", [{"jobId": "b", "source": "p", "title": "U", "company": "C", "reason": "x"}])
    filtered_ads.save(data.parent, store)
    assert master.read(data, "filtered_ads") != before
    out = restore.restore(data, snap)
    assert out["old_database_kept_as"].startswith("holojob.db.pre-restore-")
    assert master.read(data, "filtered_ads") == before
    kept = data / "db" / out["old_database_kept_as"]
    old = sqlite3.connect(f"file:{kept}?mode=ro", uri=True)
    try:
        assert old.execute("SELECT count(*) FROM filtered_ads").fetchone()[0] == 2  # the database as it was before the restore is still there
    finally:
        old.close()


def test_a_snapshot_that_does_not_verify_moves_nothing(data, tmp_path):
    cutover.cutover(data, "filtered_ads")
    live = sc.database_path(data)
    before = live.read_bytes()
    bad = tmp_path / "bad.db"
    bad.write_bytes(b"this is not a database")
    with pytest.raises(restore.RestoreRefused):
        restore.restore(data, bad)
    with pytest.raises(restore.RestoreRefused):
        restore.restore(data, tmp_path / "missing.db")
    assert live.read_bytes() == before and not list((data / "db").glob("*.pre-restore-*"))


def _auth_db(data, *, username="owner", password_hash="scrypt$1024$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", sessions=("live-1",)):
    conn = connect(sc.database_path(data))
    try:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM accounts")
        conn.execute("INSERT INTO accounts (id, username, password_hash, password_changed_at, created_at) VALUES (1, ?, ?, '2026-12-16T10:00:00Z', '2026-12-01T10:00:00Z')", (username, password_hash))
        for token in sessions:
            conn.execute("INSERT INTO sessions (token_hash, created_at, last_seen_at, idle_expires_at, expires_at, device) VALUES (?, 'a', 'a', '2099', '2099', 'Test')", (token,))
    finally:
        conn.close()


def _rows(data, sql):
    conn = sqlite3.connect(f"file:{sc.database_path(data)}?mode=ro", uri=True)
    try:
        return conn.execute(sql).fetchall()
    finally:
        conn.close()


def test_a_restore_keeps_the_live_account_and_ends_every_session(data):
    cutover.cutover(data, "filtered_ads")
    _auth_db(data, password_hash="OLD-HASH-AT-SNAPSHOT-TIME", sessions=("old-session",))
    snap = restore.snapshot_before_recalculate(data)["path"]
    _auth_db(data, password_hash="NEW-HASH-AFTER-A-PASSWORD-CHANGE", sessions=("live-1", "live-2"))  # the password changed and two devices signed in after the snapshot
    before_tables = {t: n for t, n in restore._counts(sqlite3.connect(f"file:{snap}?mode=ro", uri=True)).items() if t not in restore.AUTH_TABLES}
    restore.restore(data, snap)
    assert _rows(data, "SELECT password_hash FROM accounts") == [("NEW-HASH-AFTER-A-PASSWORD-CHANGE",)]  # not rolled back
    assert _rows(data, "SELECT count(*) FROM sessions") == [(0,)]  # every device signs in again; the snapshot's session is not revived either
    assert ("sessions_revoked",) in _rows(data, "SELECT kind FROM auth_events")
    after = {t: n for t, n in restore._counts(sqlite3.connect(f"file:{sc.database_path(data)}?mode=ro", uri=True)).items() if t not in restore.AUTH_TABLES}
    assert after == before_tables  # every other table is the snapshot's


def test_a_snapshot_from_before_the_auth_tables_is_migrated_and_still_gets_the_live_account(data):
    cutover.cutover(data, "filtered_ads")
    snap = restore.snapshot_before_recalculate(data)["path"]
    old = sqlite3.connect(snap)
    old.executescript("DROP TABLE sessions; DROP TABLE accounts; DROP TABLE auth_events; DELETE FROM schema_migrations WHERE version = 9;")
    old.close()
    _auth_db(data)
    restore.restore(data, snap)
    assert _rows(data, "SELECT username FROM accounts") == [("owner",)]
    assert _rows(data, "SELECT count(*) FROM sessions") == [(0,)]
    assert _rows(data, "SELECT version FROM schema_migrations WHERE version = 9") == [(9,)]


def test_with_no_live_account_the_restored_database_has_none_either(data):
    cutover.cutover(data, "filtered_ads")
    _auth_db(data)
    snap = restore.snapshot_before_recalculate(data)["path"]
    conn = connect(sc.database_path(data))
    conn.execute("DELETE FROM sessions")
    conn.execute("DELETE FROM accounts")
    conn.close()
    restore.restore(data, snap)
    assert _rows(data, "SELECT count(*) FROM accounts") == [(0,)]
