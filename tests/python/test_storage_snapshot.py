"""python/storage snapshots: VACUUM INTO, verification, and the owner's retention rules (plan section 7). Temp databases only."""

import os
import stat

import pytest

from storage import SnapshotFailed, connect, create_snapshot, list_snapshots, verify_snapshot
from storage import snapshot as snapshot_module
from storage.snapshot import table_counts


@pytest.fixture
def live(tmp_path):
    conn = connect(tmp_path / "live" / "holojob.db")
    for i in range(20):
        conn.execute("INSERT INTO runs (run_id, kind, started_at, record_json) VALUES (?, 'k', 't', ?)", (f"r{i}", "x" * 200))
    yield conn
    conn.close()


def names(folder, group):
    return [p.name for p in list_snapshots(folder, group)]


def test_a_snapshot_is_private_verified_and_equal_to_the_live_counts(live, tmp_path):
    folder = tmp_path / "snapshots"
    result = create_snapshot(live, folder, "cutover")
    path = result["path"]
    assert path.parent == folder and path.name.startswith("cutover-") and path.suffix == ".db"
    assert stat.S_IMODE(os.stat(folder).st_mode) == 0o700 and stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert verify_snapshot(path, table_counts(live)) is None
    assert result["seconds"] >= 0 and result["bytes"] > 0 and result["removed"] == []
    assert not [p for p in folder.iterdir() if p.name.endswith(".partial")]  # no partial file left


def test_cutover_group_keeps_the_last_one_recalculate_group_keeps_the_last_three_and_the_groups_are_separate(live, tmp_path):
    folder = tmp_path / "snapshots"
    cutover = [create_snapshot(live, folder, "cutover")["path"].name for _ in range(3)]
    recalc = [create_snapshot(live, folder, "recalculate")["path"].name for _ in range(5)]
    assert names(folder, "cutover") == [cutover[-1]]
    assert names(folder, "recalculate") == list(reversed(recalc[-3:]))  # newest first
    # a Recalculate snapshot never counts against, and never removes, the cutover one
    assert len(list(folder.iterdir())) == 4


def test_a_snapshot_that_does_not_verify_leaves_every_older_one_alone(live, tmp_path, monkeypatch):
    folder = tmp_path / "snapshots"
    first = create_snapshot(live, folder, "cutover")["path"]
    monkeypatch.setattr(snapshot_module, "verify_snapshot", lambda path, counts: "integrity_check is not ok")
    with pytest.raises(SnapshotFailed, match="older snapshots were kept"):
        create_snapshot(live, folder, "cutover")
    assert names(folder, "cutover") == [first.name]
    assert [p.name for p in folder.iterdir()] == [first.name]  # the failed copy is removed too


def test_a_database_that_keeps_changing_during_the_copy_is_refused_not_trusted(live, tmp_path, monkeypatch):
    folder = tmp_path / "snapshots"
    first = create_snapshot(live, folder, "recalculate")["path"]
    calls = iter(range(100))
    monkeypatch.setattr(snapshot_module, "_counts", lambda conn: {"runs": next(calls)})  # every read differs from the one before
    with pytest.raises(SnapshotFailed, match="changed while it was copied"):
        create_snapshot(live, folder, "recalculate")
    assert names(folder, "recalculate") == [first.name]


def test_an_older_snapshot_that_is_not_valid_is_not_counted_and_not_deleted(live, tmp_path):
    folder = tmp_path / "snapshots"
    good = create_snapshot(live, folder, "recalculate")["path"]
    broken = folder / "recalculate-20200101T000000000000Z.db"
    broken.write_bytes(b"this is not a database" * 100)
    result = create_snapshot(live, folder, "recalculate")
    assert result["unverified_left"] == [broken.name]
    assert broken.exists() and good.exists()  # two valid ones and the broken one are all there; the broken one did not use a place
    assert len(names(folder, "recalculate")) == 3


def test_verify_snapshot_names_the_reason_and_never_row_content(live, tmp_path):
    path = create_snapshot(live, tmp_path / "snapshots", "cutover")["path"]
    wrong = dict(table_counts(live), runs=999)
    assert "table counts differ" in verify_snapshot(path, wrong)
    assert "runs" in verify_snapshot(path, wrong)
    path.write_bytes(b"garbage" * 1000)
    assert verify_snapshot(path, table_counts(live)) is not None
    assert verify_snapshot(tmp_path / "missing.db", {}) is not None


def test_unknown_group_is_refused(live, tmp_path):
    with pytest.raises(ValueError):
        create_snapshot(live, tmp_path / "snapshots", "weekly")
