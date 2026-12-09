"""Recalculate scores leaves a minimal run record (owner brief 2026-12-09): a log only, never a change to the scoring or its result."""

import json
import sys
from argparse import Namespace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import run_scoring  # noqa: E402
from job_discovery import run_log  # noqa: E402


def _args(tmp_path, count=None):
    out = tmp_path / "scored.json"
    if count is not None:
        out.write_text(json.dumps({"meta": {"jobCount": count}, "jobs": []}))
    return Namespace(output=out)


def test_a_good_recalculation_leaves_one_minimal_record(monkeypatch, tmp_path):
    monkeypatch.setattr(run_scoring, "score", lambda args: 0)
    assert run_scoring._record_recalculation("rec1", _args(tmp_path, 42)) == 0
    record = run_log.find_record("rec1")
    assert record["runType"] == "recalculate" and record["status"] == "ok" and record["finishedAt"]
    assert record["scoring"] == {"jobs": 42} and "orchestrator" not in record, "nothing here can be cancelled"
    assert record["sources"] == [] and record["steps"] == [{"name": "scoring", "status": "ok", "exitCode": 0}]


def test_a_failed_recalculation_is_a_failed_record_and_the_exit_code_stands(monkeypatch, tmp_path):
    monkeypatch.setattr(run_scoring, "score", lambda args: 1)
    assert run_scoring._record_recalculation("rec2", _args(tmp_path)) == 1
    record = run_log.find_record("rec2")
    assert record["status"] == "failed" and record["issues"]


def test_a_record_that_cannot_be_written_never_changes_the_scoring(monkeypatch, tmp_path):
    monkeypatch.setattr(run_scoring, "score", lambda args: 0)
    monkeypatch.setattr(run_log, "save", lambda record: None)
    assert run_scoring._record_recalculation("rec3", _args(tmp_path, 1)) == 0


class _Lock:
    def release(self):
        pass


def _main_with(monkeypatch, argv):
    """`main()` with scoring and the lock faked: which entry did it take, the recorded recalculation or the plain scoring?"""
    taken = []
    monkeypatch.setattr(sys, "argv", ["run_scoring.py", *argv])
    monkeypatch.setattr(run_scoring.pipeline_lock, "acquire", lambda: _Lock())
    monkeypatch.setattr(run_scoring, "score", lambda args: taken.append("plain") or 0)
    monkeypatch.setattr(run_scoring, "_record_recalculation", lambda run_id, args: taken.append("recorded") or 0)
    assert run_scoring.main() == 0
    return taken


def test_only_a_plain_recalculation_is_recorded_never_a_judged_run(monkeypatch):
    assert _main_with(monkeypatch, ["--record-run", "abc123"]) == ["recorded"]
    assert _main_with(monkeypatch, ["--judge", "--record-run", "abc123"]) == ["plain"], "a judged run is not a Recalculate scores run"
    assert _main_with(monkeypatch, ["--record-run", "bad id!"]) == ["plain"], "a run id that is not plain letters and digits is ignored"
