"""Stage 2 of the SQLite migration: the AI ledger and the job-state store behind the storage flag (`<data>/config/storage.json`).

Invariants: the flag decides where the ledger lives and nothing else changes (the same totals and recent calls from the same rows); one writer at a
time across processes with no file lock (a budget cap cannot be oversubscribed); a flag that cannot be honoured FAILS and spends nothing; the JSON file
is not written once the table is master."""

import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

import ai_gate
from conftest import permissive_ai_budget
from storage import porting
from storage import storage_config as sc

ROOT = Path(__file__).resolve().parents[2]
NOON = datetime(2026, 10, 15, 12, 0, tzinfo=timezone.utc)


def _gate_rows(tmp_path, monkeypatch, **budget):
    permissive_ai_budget(tmp_path, monkeypatch, **budget)


def _use_gate(now=NOON):
    allowed = ai_gate.reserve("openai", "m", 4000, feature="enrichment", job_id="j1", now=now)
    allowed.finish(True, input_tokens=1000, output_tokens=200, now=now)
    ai_gate.record_cache_hit("openai", "m", feature="enrichment", job_id="j2", now=now)
    ai_gate.refuse("openai", "m", "no selection", feature="x")


def _flip(tmp_path, store="ai_ledger"):
    """Import the JSONL ledger into a new live database (what the cutover command does) and set the flag."""
    conn, target = porting.open_new_database(tmp_path, "holojob.db")
    porting.import_all(conn, tmp_path, ["ledger"])
    conn.close()
    sc.set_backend(tmp_path, store, "sqlite")
    return target


def test_the_same_rows_give_the_same_totals_and_recent_calls_from_the_table(tmp_path, monkeypatch):
    _gate_rows(tmp_path, monkeypatch)
    _use_gate()
    file = tmp_path / "ai" / "usage-ledger.jsonl"
    before_rows, before_totals, before_recent = ai_gate.read_ledger(), ai_gate.totals(NOON), ai_gate.recent_rows()
    _flip(tmp_path)
    assert ai_gate.read_ledger() == before_rows
    assert ai_gate.totals(NOON) == before_totals and ai_gate.recent_rows() == before_recent
    frozen = file.read_bytes()
    _use_gate()  # new calls go to the table; the JSON file is frozen
    assert file.read_bytes() == frozen
    assert len(ai_gate.read_ledger()) == len(before_rows) * 2
    assert ai_gate.totals(NOON)["today"]["calls"] == 2 * before_totals["today"]["calls"]


def test_a_result_row_keeps_the_feature_of_its_call_in_the_table(tmp_path, monkeypatch):
    _gate_rows(tmp_path, monkeypatch)
    _flip(tmp_path)
    ai_gate.reserve("openai", "m", 400, feature="reading", now=NOON).finish(True, input_tokens=10, output_tokens=5, now=NOON)
    conn = sc.open_store_db(tmp_path)
    try:
        rows = conn.execute("SELECT feature, outcome, class FROM ai_ledger ORDER BY id").fetchall()
    finally:
        conn.close()
    assert [tuple(r) for r in rows] == [("reading", "allowed", "paid"), ("reading", "ok", "paid")]


def test_a_flag_that_cannot_be_honoured_fails_and_spends_nothing(tmp_path, monkeypatch):
    _gate_rows(tmp_path, monkeypatch)
    sc.set_backend(tmp_path, "ai_ledger", "sqlite")  # flag on, no database
    with pytest.raises(sc.StorageNotReady):
        ai_gate.reserve("openai", "m", 400, feature="x", now=NOON)
    assert not (tmp_path / "ai" / "usage-ledger.jsonl").exists()
    (tmp_path / "config" / "storage.json").write_text("{not json")
    with pytest.raises(sc.StorageConfigError):
        ai_gate.reserve("openai", "m", 400, feature="x", now=NOON)
    (tmp_path / "config" / "storage.json").write_text('{"ai_ledger": "postgres"}')
    with pytest.raises(sc.StorageConfigError):
        ai_gate.read_ledger()


def test_no_flag_means_json_and_nothing_else_changes(tmp_path, monkeypatch):
    _gate_rows(tmp_path, monkeypatch)
    assert sc.backend(tmp_path, "ai_ledger") == "json" == sc.backend(tmp_path, "job_state")
    _use_gate()
    assert (tmp_path / "ai" / "usage-ledger.jsonl").exists() and not (tmp_path / "db").exists()


def test_separate_processes_cannot_oversubscribe_a_call_cap_without_the_file_lock(tmp_path, monkeypatch):
    _gate_rows(tmp_path, monkeypatch, maxCallsDaily=3)
    _flip(tmp_path)
    env = {**os.environ, "HOLOJOB_AI_DIR": str(tmp_path / "ai"), "HOLOJOB_AI_PRICING": str(tmp_path / "pricing.json"), "HOLOJOB_AI_TRIGGER": "manual",
           "PYTEST_CURRENT_TEST": "", "HOLOJOB_DB_ISOLATION": "1"}
    payload = json.dumps({"provider": "openai", "model": "m", "promptChars": 400, "feature": "x", "trigger": "manual"})
    procs = [subprocess.Popen([sys.executable, str(ROOT / "python" / "llm" / "ai_gate.py"), "reserve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, env=env) for _ in range(8)]
    answers = []
    for p in procs:
        out, err = p.communicate(payload, timeout=60)
        assert p.returncode == 0, err
        answers.append(json.loads(out)["allowed"])
    assert answers.count(True) == 3 and answers.count(False) == 5
    assert not (tmp_path / "ai" / ".ledger.lock").exists()  # the ledger no longer takes the file lock
    assert len([r for r in ai_gate.read_ledger() if r["decision"] == "allowed"]) == 3


# --- the cutover command ----------------------------------------------------------------------------------------------------------------------

from storage import cutover, job_state_repo  # noqa: E402
from job_scoring import pipeline_lock  # noqa: E402

STATE = {"version": 1, "updatedAt": "2026-12-01T00:00:00Z", "jobs": {
    "url:https://a/1": {"jobId": "j1", "status": "saved", "statusAt": "2026-12-01T00:00:00Z", "keep": True},
    "tcl:t|c|l": {"jobId": "j2", "status": "new", "statusAt": None, "keep": False}}}


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "jobs" / ".pipeline.lock"))
    (tmp_path / "jobs").mkdir()
    (tmp_path / "jobs" / "job-state.json").write_text(json.dumps(STATE, indent=2))
    return tmp_path


def test_cutover_moves_job_state_leaves_the_json_alone_and_the_reader_follows_the_flag(data):
    file = data / "jobs" / "job-state.json"
    before = file.read_bytes()
    report = cutover.cutover(data, "job_state")
    assert report["flag"] == "sqlite" and report["rows"] == 2 and report["snapshot"] is None  # a brand-new database needs no snapshot
    assert file.read_bytes() == before
    assert sc.backend(data, "job_state") == "sqlite" and job_state_repo.load(data) == STATE
    with pytest.raises(cutover.CutoverRefused, match="already master"):  # a second run would throw away what was written since
        cutover.cutover(data, "job_state")


def test_the_next_store_is_snapshotted_first_and_both_stay_consistent(data, tmp_path, monkeypatch):
    permissive_ai_budget(tmp_path, monkeypatch)
    _use_gate()
    cutover.cutover(data, "job_state")
    report = cutover.cutover(data, "ai_ledger")
    assert report["snapshot"].startswith("cutover-") and report["rows"] == 4
    assert len(ai_gate.read_ledger()) == 4 and job_state_repo.load(data) == STATE


def test_a_run_in_progress_refuses_the_cutover_and_changes_nothing(data):
    held = pipeline_lock.acquire(path=data / "jobs" / ".pipeline.lock")
    try:
        with pytest.raises(cutover.CutoverRefused, match="run is in progress"):
            cutover.cutover(data, "job_state")
    finally:
        held.release()
    assert sc.backend(data, "job_state") == "json" and not (data / "db").exists()


def test_a_source_that_changes_during_the_cutover_puts_the_flag_back(data, monkeypatch):
    seen = iter(["one", "two"])
    monkeypatch.setattr(cutover, "_fingerprint", lambda store, d: next(seen))
    with pytest.raises(cutover.CutoverRefused, match="changed during the cutover"):
        cutover.cutover(data, "job_state")
    assert sc.backend(data, "job_state") == "json"


def test_a_failed_verification_rolls_the_import_back(data, monkeypatch):
    store = cutover.STORES["job_state"]
    real = store.insert
    monkeypatch.setattr(store, "insert", lambda conn, doc: real(conn, {**doc, "jobs": {k: v for k, v in list(doc["jobs"].items())[:1]}}))
    with pytest.raises(cutover.CutoverRefused, match="verification failed"):
        cutover.cutover(data, "job_state")
    conn = sc.open_store_db(data)
    try:
        assert conn.execute("SELECT count(*) FROM job_state").fetchone()[0] == 0
    finally:
        conn.close()
    assert sc.backend(data, "job_state") == "json"


def test_a_missing_source_file_refuses_unless_the_store_is_allowed_to_be_empty(data):
    (data / "jobs" / "job-state.json").unlink()
    with pytest.raises(cutover.CutoverRefused, match="nothing to verify against"):
        cutover.cutover(data, "job_state")
    assert cutover.cutover(data, "job_state", allow_missing=True)["rows"] == 0


def test_rollback_check_exports_and_verifies_but_flips_nothing(data):
    cutover.cutover(data, "job_state")
    out = cutover.rollback_check(data, "job_state")
    assert out["verified"]["ok"] and out["removed"] == ["job-state.json.rollback-check"]
    assert sc.backend(data, "job_state") == "sqlite"
    assert not (data / "jobs" / "job-state.json.rollback-check").exists()


def test_a_rollback_check_that_does_not_verify_keeps_its_files(data, monkeypatch):
    cutover.cutover(data, "job_state")
    real = cutover.porting.export_all

    def failing(*args, **kwargs):
        report = real(*args, **kwargs)
        report["verified"]["ok"] = False
        return report

    monkeypatch.setattr(cutover.porting, "export_all", failing)
    out = cutover.rollback_check(data, "job_state")
    assert "removed" not in out and json.loads((data / "jobs" / "job-state.json.rollback-check").read_text()) == STATE
