"""The owner's switch of AI Memory to the server, on synthetic data dirs only: cutover, rollback-check and rollback (docs/plans/ai-memory-server.md)."""

import hashlib
import json
import stat
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import ai_memory_cutover as script  # noqa: E402

from storage import ai_memory_repo, porting, storage_config  # noqa: E402


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "pipeline.lock"))
    d = tmp_path / "data"
    (d / "db").mkdir(parents=True)
    from storage.connect import connect
    connect(storage_config.database_path(d)).close()
    return d


def put(data_dir, doc):
    conn = storage_config.open_store_db(data_dir)
    body = json.dumps(doc)
    conn.execute("INSERT INTO ai_memory (id, body, rev, sha256, updated_at) VALUES ('memory', ?, 3, ?, 'x')", (body, hashlib.sha256(body.encode()).hexdigest()))
    conn.commit()
    conn.close()
    return body


def run(data_dir, *args):
    return script.main(["--data-dir", str(data_dir), *args])


def test_without_confirm_nothing_is_written(data):
    assert run(data) == 0
    assert storage_config.backend(data, "ai_memory") == "json"
    assert not storage_config.config_path(data).exists()


def test_cutover_rollback_check_and_rollback(data):
    assert run(data, "--rollback-check") == 1  # nothing to roll back before the cutover
    assert run(data, "--confirm") == 0
    assert storage_config.backend(data, "ai_memory") == "sqlite"
    body = put(data, {"careerGoals": ["a synthetic goal"]})
    assert run(data, "--rollback-check") == 0
    check = data / "ai" / "ai-memory.json.rollback-check"
    assert not check.exists()  # it verified, so the check removed its own output
    assert storage_config.backend(data, "ai_memory") == "sqlite"
    assert run(data, "--rollback") == 0 and storage_config.backend(data, "ai_memory") == "sqlite"  # no --confirm
    assert run(data, "--rollback", "--confirm") == 0
    assert storage_config.backend(data, "ai_memory") == "json"
    assert (data / "ai" / "ai-memory.json.from-db").read_text() == body


def test_cutover_refuses_without_a_database(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "pipeline.lock"))
    d = tmp_path / "data"
    d.mkdir()
    assert script.main(["--data-dir", str(d), "--confirm"]) == 1
    assert storage_config.backend(d, "ai_memory") == "json"


def test_a_rollback_check_that_does_not_verify_keeps_its_file(data, monkeypatch):
    assert run(data, "--confirm") == 0
    put(data, {"careerGoals": ["a synthetic goal"]})
    real = ai_memory_repo.export
    monkeypatch.setattr(ai_memory_repo, "export", lambda *a: {**real(*a), "verified": False})
    assert run(data, "--rollback-check") == 1
    assert (data / "ai" / "ai-memory.json.rollback-check").exists()
