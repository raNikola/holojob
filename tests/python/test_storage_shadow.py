"""Stage 3, shadow mode: the JSON files stay master, the database follows them and is read only while it matches the file as it is now.

Invariants: a stale, missing or broken shadow is never served (the reader gets None and reads the file); a refresh is one transaction per store;
the shadow equals the source (the stage 1 verifier says so); the same answer comes with and without the shadow; a flag that is not allowed fails."""

import io
import json
import os
import sys
from contextlib import redirect_stdout
from pathlib import Path

import pytest

from job_scoring import pipeline_lock
from storage import porting, shadow, storage_config as sc
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]


def _write(path, doc):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")


LEDGER = {"version": 1, "updatedAt": "2026-12-01", "lastImport": {"runId": "r1", "meta": {"providers": ["p"]}}, "jobs": {
    "a": {"firstSeen": "2026-11-01T00:00:00+00:00", "lastSeen": "2026-12-01T00:00:00+00:00", "closedAt": None, "lastRunId": "r1", "seenUnder": "k", "provider": "p",
          "job": {"jobId": "a", "title": "Product Manager", "company": "Acme", "location": "Niš", "jobUrl": "https://x/a", "description": "text"}},
    "b": {"firstSeen": "2026-10-01T00:00:00+00:00", "lastSeen": "2026-11-01T00:00:00+00:00", "closedAt": "2026-11-05T00:00:00+00:00", "provider": "p",
          "job": {"jobId": "b", "title": "Other", "company": "Beta", "jobUrl": "https://x/b"}}}}
FILTERED = {"version": 1, "appliedRuns": ["r1"], "ads": {"f1": {"reason": "title_not_matched", "title": "T", "url": "https://x/f", "source": "p", "lastRunId": "r1"}}}


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "jobs" / ".pipeline.lock"))
    _write(tmp_path / "jobs" / "job_history.json", LEDGER)
    _write(tmp_path / "jobs" / "discovered_jobs.json", {"meta": {"runId": "r1"}, "jobs": [{"jobId": "a", "title": "Product Manager"}]})
    _write(tmp_path / "jobs" / "filtered_ads.json", FILTERED)
    _write(tmp_path / "analytics" / "runs" / "2026-12-01-r1.json", {"runId": "r1", "status": "ok", "startedAt": "2026-12-01T00:00:00Z", "trigger": "manual"})
    for flag in shadow.FLAGS:
        sc.set_backend(tmp_path, flag, "shadow")
    return tmp_path


def test_a_flag_value_that_the_store_cannot_have_is_refused(tmp_path):
    with pytest.raises(ValueError):
        sc.set_backend(tmp_path, "discovered_jobs", "sqlite")  # the derived view and the run records stay files (owner, 2026-12-15)
    with pytest.raises(ValueError):
        sc.set_backend(tmp_path, "job_state", "shadow")
    (tmp_path / "config").mkdir(exist_ok=True)
    (tmp_path / "config" / "storage.json").write_text('{"runs": "sqlite"}')
    with pytest.raises(sc.StorageConfigError):
        sc.read_config(tmp_path)


def test_refresh_fills_the_shadow_and_the_stage_1_verifier_says_it_equals_the_files(data):
    results = shadow.refresh(data)
    assert {r["store"]: r["result"] for r in results} == {f: "refreshed" for f in shadow.FLAGS}
    conn = connect(sc.database_path(data), read_only=True)
    try:
        report = porting.verify(conn, data, ["history", "discovered", "filtered", "runs"])
    finally:
        conn.close()
    assert report["ok"], report
    assert {r["result"] for r in shadow.refresh(data)} == {"unchanged"}


def test_the_shadow_is_served_only_while_it_matches_the_file(data):
    shadow.refresh(data)
    served = shadow.read_if_fresh(data, "job_history")
    assert served is not None and sorted(served["jobs"]) == ["a", "b"] and served["lastImport"]["runId"] == "r1"
    _write(data / "jobs" / "job_history.json", {**LEDGER, "jobs": {"a": LEDGER["jobs"]["a"]}})  # a run changed the file; no refresh yet
    assert shadow.read_if_fresh(data, "job_history") is None
    shadow.refresh(data)
    assert sorted(shadow.read_if_fresh(data, "job_history")["jobs"]) == ["a"]


def test_a_source_that_does_not_fit_leaves_the_old_shadow_unserved_and_untouched(data):
    shadow.refresh(data)
    (data / "jobs" / "job_history.json").write_text("{broken")
    out = {r["store"]: r for r in shadow.refresh(data)}
    assert out["job_history"]["result"] == "failed" and shadow.read_if_fresh(data, "job_history") is None
    conn = connect(sc.database_path(data), read_only=True)
    try:
        assert conn.execute("SELECT count(*) FROM job_history").fetchone()[0] == 2  # not emptied by the failed refresh
    finally:
        conn.close()


def test_no_flag_no_shadow_and_no_database_is_created(tmp_path):
    _write(tmp_path / "jobs" / "job_history.json", LEDGER)
    assert shadow.refresh(tmp_path) == [] and shadow.read_if_fresh(tmp_path, "job_history") is None
    shadow.refresh_quietly(tmp_path)
    assert not (tmp_path / "db").exists()


def test_a_broken_database_or_flag_file_never_serves_and_never_raises(data):
    shadow.refresh(data)
    sc.database_path(data).write_bytes(b"not a database")
    assert shadow.read_if_fresh(data, "job_history") is None
    shadow.refresh_quietly(data)  # never raises
    (data / "config" / "storage.json").write_text("{x")
    assert shadow.read_if_fresh(data, "job_history") is None and shadow.enabled(data) == []


def test_releasing_the_outermost_pipeline_lock_refreshes_the_shadow_a_handed_down_one_does_not(data):
    lock = pipeline_lock.acquire(path=data / "jobs" / ".pipeline.lock")
    _write(data / "jobs" / "job_history.json", {**LEDGER, "jobs": {"b": LEDGER["jobs"]["b"]}})
    lock.release()
    assert sorted(shadow.read_if_fresh(data, "job_history")["jobs"]) == ["b"]
    lock = pipeline_lock.acquire(path=data / "jobs" / ".pipeline.lock")
    lock.data_dir = None  # what a lock handed down to a step looks like
    _write(data / "jobs" / "job_history.json", LEDGER)
    lock.release()
    assert shadow.read_if_fresh(data, "job_history") is None  # not refreshed by the step; the outermost holder does it


def test_the_all_ads_answer_is_the_same_with_and_without_the_shadow(data, monkeypatch):
    sys.path.insert(0, str(ROOT / "python" / "job_discovery"))
    import all_ads

    root = data.parent / "root"
    root.mkdir()
    os.symlink(data, root / "data")  # the app root whose data folder is the test's

    def answer():
        out = io.StringIO()
        with redirect_stdout(out):
            assert all_ads.main(["--root", str(root)]) == 0
        return json.loads(out.getvalue())

    from_files = answer()  # flags are shadow, nothing refreshed yet: the files are read
    assert shadow.read_if_fresh(data, "job_history") is None
    shadow.refresh(data)
    assert shadow.read_if_fresh(data, "job_history") is not None
    used = []
    real = shadow.read_if_fresh
    monkeypatch.setattr(shadow, "read_if_fresh", lambda d, f, **kw: used.append((f, kw.get("slim", False))) or real(d, f, **kw))
    assert answer() == from_files and from_files["rows"]
    assert used == [("job_history", True), ("filtered_ads", False)]


def test_the_slim_read_has_no_ad_text_and_the_stored_posting_key_of_every_entry(data):
    long_text = "word " * 200
    ledger = json.loads(json.dumps(LEDGER))
    ledger["jobs"]["a"]["job"]["description"] = long_text
    _write(data / "jobs" / "job_history.json", ledger)
    shadow.refresh(data, ["job_history"])
    slim = shadow.read_if_fresh(data, "job_history", slim=True)
    full = shadow.read_if_fresh(data, "job_history")
    assert "description" not in slim["jobs"]["a"]["job"] and full["jobs"]["a"]["job"]["description"] == long_text
    keys = {i: porting.posting_key(e["job"]) for i, e in ledger["jobs"].items()}
    assert {i: e["job"]["_postingKey"] for i, e in slim["jobs"].items()} == keys and keys["a"] is not None  # the text is long enough to confirm a posting
    assert {i: {k: v for k, v in e["job"].items() if k != "_postingKey"} for i, e in slim["jobs"].items()}["b"] == ledger["jobs"]["b"]["job"]
    conn = connect(sc.database_path(data), read_only=True)
    try:
        report = porting.verify(conn, data, ["history"])
    finally:
        conn.close()
    assert report["ok"], report  # the split and the rebuild round-trip exactly


def test_the_scored_and_manual_jobs_are_shadowed_with_their_text_and_facts_split_and_rebuilt_exactly(tmp_path):
    scored = {"meta": {"generatedAt": "2026-12-15T10:00:00+00:00", "jobCount": 2}, "jobs": [
        {"jobId": "a", "title": "Product Manager", "company": "Acme", "jobUrl": "https://x/a", "description": "the ad text", "matchScore": 71.5,
         "llmFacts": {"_fingerprint": "f1", "requirements": [{"text": "r", "id": 1}]}},
        {"jobId": "b", "title": "Other", "company": "Beta", "jobUrl": "https://x/b", "description": "", "matchScore": 40}]}
    manual = {"version": 1, "jobs": [{"jobId": "m1", "title": "Mine", "company": "Me", "manualEntry": True, "notes": "owner only"}]}
    _write(tmp_path / "jobs" / "scored_jobs.json", scored)
    _write(tmp_path / "jobs" / "manual_jobs.json", manual)
    for flag in ("scored_jobs", "manual_jobs"):
        sc.set_backend(tmp_path, flag, "shadow")
    assert {r["store"]: r["result"] for r in shadow.refresh(tmp_path)} == {"scored_jobs": "refreshed", "manual_jobs": "refreshed"}
    assert shadow.read_if_fresh(tmp_path, "scored_jobs") == scored and shadow.read_if_fresh(tmp_path, "manual_jobs") == manual
    conn = connect(sc.database_path(tmp_path), read_only=True)
    try:
        assert porting.verify(conn, tmp_path, ["scored", "manual"])["ok"]
        assert conn.execute("SELECT count(*) FROM job_text").fetchone()[0] == 2 and conn.execute("SELECT count(*) FROM job_facts").fetchone()[0] == 1
    finally:
        conn.close()
    assert {r["result"] for r in shadow.refresh(tmp_path)} == {"unchanged"}
    _write(tmp_path / "jobs" / "scored_jobs.json", {**scored, "meta": {**scored["meta"], "jobCount": 3}})  # the file moved: the copy is not served
    assert shadow.read_if_fresh(tmp_path, "scored_jobs") is None and shadow.read_if_fresh(tmp_path, "manual_jobs") == manual
