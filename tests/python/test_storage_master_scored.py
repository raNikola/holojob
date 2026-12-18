"""Stage 4a, master mode of the scored list and the hand-entered jobs (`scored_jobs` / `manual_jobs` = sqlite): the database is the store and the JSON file is frozen.

Invariants: a Recalculate gives the same list in both modes and writes the database in one transaction, never the file; the access layer reads and writes the
database for the canonical path only; every writer that merges one row (URL import, re-score of a kept ad, tailoring, manual jobs) lands in the database;
the cutover imports afresh, the rollback restores a verified file, and a shadow refresh never overwrites a master."""

import json
import sys

import pytest

import import_job_url
import manual_jobs
import run_scoring
import scored_store
from match_engine import shadow as engine_shadow
from storage import cutover, master, porting, shadow, storage_config as sc
from storage.connect import connect
from test_eligibility import ad, prefs


@pytest.fixture(autouse=True)
def _lock(monkeypatch):
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)


def _data(tmp_path, monkeypatch):
    data = tmp_path / "data"
    (data / "jobs").mkdir(parents=True)
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(data / "jobs" / ".pipeline.lock"))
    (tmp_path / "intel.json").write_text(json.dumps({"jobFitPreferences": prefs(), "roleFamily": "product", "skillsMap": {"p": ["roadmap"]}}))
    (data / "jobs" / "discovered_jobs.json").write_text(json.dumps({"meta": {"sourceRunId": "run"}, "jobs": [ad(), {**ad("Berlin, Germany"), "jobId": "second", "title": "Other PM", "jobUrl": "https://x.example/2"}]}))
    (data / "jobs" / "job_history.json").write_text(json.dumps({"version": 1, "updatedAt": None, "jobs": {}}))
    (tmp_path / "profile.json").write_text(json.dumps({}))
    monkeypatch.setattr(run_scoring, "PROFILE_PATH", tmp_path / "profile.json")
    monkeypatch.setattr(run_scoring, "FIT_CACHE_PATH", tmp_path / "llm_fit.json")
    monkeypatch.setattr(engine_shadow, "CACHE_PATH", tmp_path / "engine.json")
    monkeypatch.setattr("confirmed_facts.load", lambda *a, **k: [])
    monkeypatch.setattr(engine_shadow, "load_remap", lambda: {})
    return data


def _recalculate(tmp_path, monkeypatch, data):
    monkeypatch.setattr(sys, "argv", ["run_scoring.py", "--intelligence", str(tmp_path / "intel.json"), "--jobs", str(data / "jobs" / "discovered_jobs.json"),
                                      "--manual", str(data / "jobs" / "manual_jobs.json"), "--output", str(data / "jobs" / "scored_jobs.json"),
                                      "--record-run", "abc123"])  # the route the app uses: a run record, and a snapshot first when a store is master
    assert run_scoring.main() == 0


def _stable(doc):
    doc = json.loads(json.dumps(doc))
    for key in ("generatedAt", "sourceRunId"):  # a time and a fresh id per run
        doc["meta"].pop(key, None)
    return doc


def _make_master(data, *flags):
    for flag in flags:
        if not (flag in sc.RETIRED and sc.is_master(data, flag)):  # a retired store with no file is already in the database
            cutover.cutover(data, flag, allow_missing=True)


def test_recalculate_gives_the_same_list_in_both_modes_and_writes_only_the_database_when_master(tmp_path, monkeypatch):
    plain, mastered = tmp_path / "plain", tmp_path / "mastered"
    results = {}
    for root in (plain, mastered):
        root.mkdir()
        data = _data(root, monkeypatch)
        manual_jobs.save([{"jobId": "hand1", "title": "Hand entered", "company": "Me", "location": "Remote", "description": "Own the roadmap. " * 20, "manualEntry": True}], data / "jobs" / "manual_jobs.json")
        if root is mastered:
            _make_master(data, "scored_jobs", "manual_jobs")
        _recalculate(root, monkeypatch, data)
        file = data / "jobs" / "scored_jobs.json"
        results[root.name] = (file, data)
    plain_file, _ = results["plain"]
    master_file, master_data = results["mastered"]
    assert not master_file.exists(), "a master Recalculate must not write the frozen file"
    in_db = scored_store.read(master_file)
    expected = _stable(json.loads(plain_file.read_text()))
    got = _stable(in_db)
    assert got["jobs"] == expected["jobs"]
    assert {k: v for k, v in got["meta"].items() if got["meta"][k] != expected["meta"].get(k)} == {}, "the list in the database is the list the file way gives"
    assert [j["jobId"] for j in in_db["jobs"]].count("hand1") == 1  # the hand-entered job came back from the database store of manual jobs
    snapshots = sorted((sc.database_path(master_data).parent / "snapshots").glob("*recalculate*"))
    assert snapshots, "a master Recalculate starts with a verified snapshot: it replaces the file backup before a re-score"
    conn = connect(sc.database_path(master_data), read_only=True)
    assert master.revision(conn, "scored_jobs") >= 1
    conn.close()


def test_each_writer_that_merges_a_row_lands_in_the_database_and_never_in_the_frozen_file(tmp_path, monkeypatch):
    data = _data(tmp_path, monkeypatch)
    file, manual = data / "jobs" / "scored_jobs.json", data / "jobs" / "manual_jobs.json"
    file.write_text(json.dumps({"meta": {"generatedAt": "2026-12-01T00:00:00Z", "jobCount": 1}, "jobs": [{"jobId": "a", "title": "A", "tailoredAssets": {"x": 1}}]}))
    manual.write_text(json.dumps({"jobs": [{"jobId": "m", "title": "M"}], "deleted": ["gone"]}))
    frozen = (file.read_bytes(), manual.read_bytes())
    _make_master(data, "scored_jobs", "manual_jobs")
    import_job_url.merge_into_scored([{"jobId": "b", "title": "B"}, {"jobId": "a", "title": "A2"}], file)
    doc = scored_store.read(file)
    assert [j["jobId"] for j in doc["jobs"]] == ["a", "b"] and doc["jobs"][0]["tailoredAssets"] == {"x": 1} and doc["meta"]["jobCount"] == 2
    manual_jobs.save(manual_jobs.upsert([{"jobId": "m2", "title": "M2"}], manual_jobs.load(manual)), manual)
    assert [j["jobId"] for j in manual_jobs.load(manual)] == ["m", "m2"] and manual_jobs.load_deleted(manual) == {"gone"}
    assert (file.read_bytes(), manual.read_bytes()) == frozen, "the frozen files are never touched"


def test_only_the_canonical_path_is_the_database_and_a_scratch_copy_stays_a_file(tmp_path, monkeypatch):
    data = _data(tmp_path, monkeypatch)
    (data / "jobs" / "scored_jobs.json").write_text(json.dumps({"meta": {}, "jobs": []}))
    _make_master(data, "scored_jobs")
    scratch = tmp_path / "scratch" / "scored_jobs.json"
    scratch.parent.mkdir()
    assert not scored_store.is_master(scratch) and scored_store.write(scratch, {"meta": {}, "jobs": []}) is False
    assert scored_store.is_master(data / "jobs" / "scored_jobs.json")


def test_an_unreadable_database_raises_and_is_never_taken_for_no_file(tmp_path, monkeypatch):
    data = _data(tmp_path, monkeypatch)
    (data / "jobs" / "scored_jobs.json").write_text(json.dumps({"meta": {}, "jobs": [{"jobId": "a"}]}))
    _make_master(data, "scored_jobs")
    sc.database_path(data).write_bytes(b"not a database")
    with pytest.raises(Exception) as caught:
        scored_store.read(data / "jobs" / "scored_jobs.json")
    assert not isinstance(caught.value, FileNotFoundError)


def test_cutover_imports_afresh_and_rollback_gives_back_a_verified_file_and_a_shadow_refresh_refuses_a_master(tmp_path, monkeypatch):
    data = _data(tmp_path, monkeypatch)
    file = data / "jobs" / "scored_jobs.json"
    original = {"meta": {"generatedAt": "2026-12-01T00:00:00Z", "jobCount": 2}, "jobs": [{"jobId": "a", "title": "A", "description": "text a", "llmFacts": {"workMode": "remote", "_fingerprint": "f"}}, {"jobId": "b", "title": "B"}]}
    file.write_text(json.dumps(original))
    (data / "config").mkdir()
    (data / "config" / "storage.json").write_text(json.dumps({"scored_jobs": "shadow"}))
    shadow.refresh(data)
    file.write_text(json.dumps({**original, "jobs": original["jobs"][:1], "meta": {**original["meta"], "jobCount": 1}}))  # the file moved after the shadow was filled
    cutover.cutover(data, "scored_jobs")
    assert [j["jobId"] for j in scored_store.read(file)["jobs"]] == ["a"], "the cutover never reuses the shadow copy"
    with pytest.raises(sc.StorageConfigError):
        shadow.refresh(data, ["scored_jobs"])
    scored_store.write(file, {**original})
    check = cutover.rollback_check(data, "scored_jobs")
    assert check["verified"]["ok"] is True
    cutover.rollback(data, "scored_jobs")
    assert json.loads(file.read_text()) == original and sc.backend(data, "scored_jobs") == "json"
    assert (data / "jobs" / "scored_jobs.json.pre-cutover").exists()
