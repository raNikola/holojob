"""The filtered ads live in the database (`filtered_ads`, stage 7).

Invariants: the cutover imports from the file and flips the flag only after a verified import; the file is never read or written after it; the rollback
restores a verified file, keeps the frozen one, and flips the flag last."""

import json
import os
from pathlib import Path

import pytest

import filtered_ads
from storage import cutover, master, storage_config as sc
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]


def _ads(*ids, reason="title_not_matched"):
    return [{"jobId": i, "source": "p", "title": f"T {i}", "company": "Acme", "location": "Niš", "url": f"https://x/{i}", "externalId": i, "reason": reason} for i in ids]


def _apply(root, run_id, moment, ids):
    store = filtered_ads.load(root)
    filtered_ads.apply_run(store, run_id, moment, "k", _ads(*ids))
    return filtered_ads.save(root, store)


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "data" / "jobs" / ".pipeline.lock"))
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)
    (tmp_path / "data" / "jobs").mkdir(parents=True)
    return tmp_path


def _seed(root):
    """The file as an install before the cutover has it: two counted runs."""
    store = filtered_ads.empty()
    filtered_ads.apply_run(store, "r1", "2026-12-01T10:00:00+00:00", "k", _ads("a", "b", "c"))
    filtered_ads.apply_run(store, "r2", "2026-12-02T10:00:00+00:00", "k", _ads("b", "d"))
    (root / "data" / "jobs" / "filtered_ads.json").write_text(json.dumps(store, indent=1) + "\n")


def _master(root):
    return cutover.cutover(root / "data", "filtered_ads")


def test_the_cutover_imports_the_file(root):
    _seed(root)
    data = root / "data"
    from_file = json.loads((data / "jobs" / "filtered_ads.json").read_text())
    out = _master(root)
    assert out["flag"] == "sqlite" and out["rows"] == len(from_file["ads"])
    assert filtered_ads.load(root) == from_file


def test_in_master_mode_the_frozen_file_is_neither_read_nor_written(root):
    _seed(root)
    _master(root)
    file = root / "data" / "jobs" / "filtered_ads.json"
    frozen = file.read_bytes()
    assert _apply(root, "r3", "2026-12-03T10:00:00+00:00", ["new1"])
    assert file.read_bytes() == frozen and "new1" in filtered_ads.load(root)["ads"]
    file.write_text("{ not json")  # a damaged frozen file does not matter any more
    assert "new1" in filtered_ads.load(root)["ads"]


def test_a_missing_or_unready_database_is_an_error_never_an_empty_store(root):
    _seed(root)
    _master(root)
    sc.database_path(root / "data").rename(root / "data" / "db" / "moved.db")
    with pytest.raises(sc.StorageNotReady):
        filtered_ads.load(root)
    with pytest.raises(sc.StorageNotReady):
        filtered_ads.save(root, filtered_ads.empty())
    (root / "data" / "config" / "storage.json").write_text("{broken")
    with pytest.raises(sc.StorageConfigError):
        filtered_ads.load(root)


def test_the_revision_moves_only_when_the_store_changes(root):
    _seed(root)
    data = root / "data"
    _master(root)

    def revision():
        conn = connect(sc.database_path(data), read_only=True)
        try:
            return master.revision(conn, "filtered_ads")
        finally:
            conn.close()
    start = revision()
    assert not _apply(root, "r2", "2026-12-02T10:00:00+00:00", ["b", "d"]) and revision() == start
    assert _apply(root, "r3", "2026-12-03T10:00:00+00:00", ["e"]) and revision() == start + 1


def test_a_cutover_is_refused_when_already_master_and_when_the_source_does_not_fit(root):
    _seed(root)
    _master(root)
    with pytest.raises(cutover.CutoverRefused):
        _master(root)
    sc.set_backend(root / "data", "filtered_ads", "json")
    (root / "data" / "jobs" / "filtered_ads.json").write_text(json.dumps({"version": 1, "appliedRuns": [], "ads": {"x": "not an object"}}))
    with pytest.raises(cutover.CutoverRefused):
        _master(root)
    assert sc.backend(root / "data", "filtered_ads") == "json"


def test_the_rollback_restores_a_verified_file_keeps_the_frozen_one_and_flips_last(root):
    _seed(root)
    data = root / "data"
    file = data / "jobs" / "filtered_ads.json"
    owner_import = Path(str(file) + ".from-db")
    owner_import.write_text("the owner's stage 1 import")
    _master(root)
    frozen = file.read_bytes()
    _apply(root, "r3", "2026-12-03T10:00:00+00:00", ["new1"])
    check = cutover.rollback_check(data, "filtered_ads")
    assert check["verified"]["ok"] and owner_import.read_text() == "the owner's stage 1 import"  # the stage 1 export is never overwritten
    assert file.read_bytes() == frozen and sc.backend(data, "filtered_ads") == "sqlite"
    in_db = filtered_ads.load(root)
    out = cutover.rollback(data, "filtered_ads")
    assert out["flag"] == "json" and sc.backend(data, "filtered_ads") == "json"
    assert Path(str(file) + ".pre-cutover").read_bytes() == frozen
    assert json.loads(file.read_text()) == in_db and "new1" in in_db["ads"]
    with pytest.raises(sc.StorageNotReady):
        filtered_ads.load(root)  # after a rollback only the previous image reads the file
    with pytest.raises(cutover.CutoverRefused):
        cutover.rollback(data, "filtered_ads")  # not master any more


def test_a_rollback_never_overwrites_an_earlier_frozen_file(root):
    _seed(root)
    data = root / "data"
    _master(root)
    pre = Path(str(data / "jobs" / "filtered_ads.json") + ".pre-cutover")
    pre.write_text("an earlier frozen file")
    with pytest.raises(cutover.CutoverRefused):
        cutover.rollback(data, "filtered_ads")
    assert pre.read_text() == "an earlier frozen file" and sc.backend(data, "filtered_ads") == "sqlite"
    assert filtered_ads.load(root)["ads"]  # still master, still readable
