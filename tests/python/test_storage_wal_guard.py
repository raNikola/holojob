"""The WAL-reset guard: every writing process records its SQLite library once per process start; a new master cutover refuses when any recorded writer, this
process or the image's own Python or Node is affected; the override leaves an Activity warning."""

import importlib.util
import json
import sqlite3
from pathlib import Path

import pytest

from storage import cutover, storage_config as sc, wal_guard, writers
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]


def _cli():
    spec = importlib.util.spec_from_file_location("_store_cutover_cli", ROOT / "scripts" / "store_cutover.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(autouse=True)
def _fresh_record():
    writers._recorded = False
    yield
    writers._recorded = False


def test_a_writer_records_its_library_once_per_process_not_per_connect(tmp_path):
    file = tmp_path / "db" / "holojob.db"
    for _ in range(3):
        connect(file).close()
    conn = connect(file, read_only=True)
    rows = writers.rows(conn)
    conn.close()
    assert [(r["runtime"], r["origin"], r["sqlite_version"], r["starts"]) for r in rows] == [("python", writers.origin(), sqlite3.sqlite_version, 1)]


def test_a_read_only_connection_records_nothing(tmp_path):
    file = tmp_path / "db" / "holojob.db"
    connect(file).close()
    writers._recorded = False
    sqlite_rows = lambda: len(writers.rows(connect(file, read_only=True)))  # noqa: E731
    before = sqlite_rows()
    connect(file, read_only=True).close()
    assert sqlite_rows() == before


FIXED = lambda image: {"python": "3.53.1", "node": "3.54.1"}  # noqa: E731


def test_the_check_passes_with_fixed_libraries_and_names_every_affected_one(tmp_path, monkeypatch):
    connect(tmp_path / "db" / "holojob.db").close()
    assert wal_guard.check(tmp_path, "img", probe=FIXED)["image"] == {"python": "3.53.1", "node": "3.54.1"}
    with pytest.raises(wal_guard.WalGuardRefused, match="image's own python"):
        wal_guard.check(tmp_path, "img", probe=lambda image: {"python": "3.40.1", "node": "3.54.1"})
    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "sqlite_version", "3.46.1")
        with pytest.raises(wal_guard.WalGuardRefused, match="host python"):
            wal_guard.check(tmp_path, "img", probe=FIXED)


def test_a_recorded_affected_writer_blocks_a_cutover_even_when_the_image_is_fixed(tmp_path, monkeypatch):
    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "sqlite_version", "3.40.1")
        connect(tmp_path / "db" / "holojob.db").close()
    with pytest.raises(wal_guard.WalGuardRefused, match="recorded writer python"):
        wal_guard.check(tmp_path, "img", probe=FIXED)


def test_an_image_that_cannot_be_asked_refuses(tmp_path):
    def broken(image):
        raise wal_guard.WalGuardRefused("the image could not be asked")
    with pytest.raises(wal_guard.WalGuardRefused, match="could not be asked"):
        wal_guard.check(tmp_path, "img", probe=broken)
    with pytest.raises(wal_guard.WalGuardRefused, match="no python SQLite version"):
        wal_guard.image_versions("img", run=lambda *a, **k: type("R", (), {"stdout": "oops\n", "returncode": 1})())


def test_the_cutover_command_refuses_on_an_affected_image_and_the_override_leaves_an_activity_warning(tmp_path, monkeypatch, capsys):
    data = tmp_path / "data"
    (data / "jobs").mkdir(parents=True)
    (data / "jobs" / "filtered_ads.json").write_text(json.dumps({"version": 1, "appliedRuns": [], "ads": {}}))
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(data / "jobs" / ".pipeline.lock"))
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)
    monkeypatch.setenv("HOLOJOB_ANALYTICS_DIR", str(data / "analytics"))
    cli = _cli()
    monkeypatch.setattr(wal_guard, "image_versions", lambda image: {"python": "3.40.1", "node": "3.54.1"})
    args = ["cutover", "filtered_ads", "--confirm", "--data-dir", str(data), "--image", "img"]
    assert cli.main(args) == 1 and sc.backend(data, "filtered_ads") == "json" and not sc.database_path(data).exists()
    assert "image's own python" in capsys.readouterr().err
    assert cli.main([*args, "--allow-affected-sqlite", "owner accepted for a test"]) == 0 and sc.backend(data, "filtered_ads") == "sqlite"
    runs = list((data / "analytics" / "runs").glob("*.json"))
    assert len(runs) == 1
    record = json.loads(runs[0].read_text())
    assert record["runType"] == "storage" and record["issues"][0]["level"] == "warning" and "owner override" in record["issues"][0]["message"]
