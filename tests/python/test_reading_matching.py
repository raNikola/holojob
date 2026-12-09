"""Re-scrape's reading step with matching (owner spec 2026-12-08): candidate data leaves only with --qualify, a stored answer is never bought again, and
the walk stops at the target. Synthetic profile and ads, temp files, no model call."""

import json
import sys

import enrich_jobs
import pytest
import qualification
from conftest import select_provider

OWNER = {"basicProfile": {"fullName": "Zorana Testovic", "email": "zorana@example.test", "phone": "+381 64 555 0123", "links": []},
         "resume": {"parsedData": {"links": []}}}
BLOCK = {"text": "W1 Product work", "sha256": "p1", "ids": ["W1"], "noneIds": [], "years": 8}


def ad(job_id: str) -> dict:
    return {"jobId": job_id, "title": f"Product Manager {job_id}", "company": f"Co {job_id}", "location": "Remote", "description": f"Own the roadmap of {job_id}."}


@pytest.fixture
def reading(tmp_path, monkeypatch, open_ai_budget, capsys):
    """`run(*flags)` -> (ads read, ads matched, the step's summary) over three ranked ads."""
    data = tmp_path / "data"
    (data / "jobs").mkdir(parents=True)
    (data / "profile").mkdir()
    (data / "profile" / "candidate-profile.json").write_text(json.dumps(OWNER))
    jobs = data / "jobs" / "discovered_jobs.json"
    jobs.write_text(json.dumps({"jobs": [ad("a"), ad("b"), ad("c")]}))
    for name, value in {"intel": {}, "only": ["a", "b", "c"], "rank": ["a", "b", "c"], "scored": {"jobs": []}}.items():
        (tmp_path / f"{name}.json").write_text(json.dumps(value))
    select_provider(tmp_path, monkeypatch, "claude-code")
    monkeypatch.setattr(enrich_jobs, "preflight", lambda *a, **k: type("D", (), {"allowed": True, "reason": ""})())
    monkeypatch.setattr(enrich_jobs, "make_guard", lambda *a, **k: None)
    read, matched = [], []

    def extract(job, *a, **k):
        read.append(job["jobId"])
        return {"workMode": "remote", "roleTrack": "product", "seniority": "senior", "yearsRequired": None, "_fingerprint": enrich_jobs._fingerprint(job),
                "requirements": [{"importance": "must", "kind": "skill", "text": f"Roadmap ownership of {job['jobId']}", "postingQuote": "Own the roadmap"}]}

    def answer(prompt, job_id, *a, **k):
        matched.append(job_id)
        return [{"id": "r1", "tier": "core", "status": "met", "evidence": ["W1"]}]

    monkeypatch.setattr(enrich_jobs, "extract", extract)
    monkeypatch.setattr(qualification, "context", lambda *a, **k: (BLOCK, "claude-code/test"))
    monkeypatch.setattr(qualification, "ask", answer)

    def run(*flags):
        read.clear(), matched.clear()
        monkeypatch.setattr(sys, "argv", [
            "enrich_jobs.py", "--rescrape", "--manual", "--group", "rank", "--jobs", str(jobs), "--ledger", str(tmp_path / "ledger.json"),
            "--intelligence", str(tmp_path / "intel.json"), "--scored", str(tmp_path / "scored.json"), "--only-ids", str(tmp_path / "only.json"),
            "--rank-ids", str(tmp_path / "rank.json"), "--workers", "1", "--max-usd", "1", "--max-ads", "10", *flags])
        assert enrich_jobs.main() == 0
        summary = json.loads(next(line for line in reversed(capsys.readouterr().out.splitlines()) if line.startswith("{")))
        return list(read), list(matched), summary

    run.profile = data / "profile" / "candidate-profile.json"
    return run


def test_without_the_switch_no_candidate_data_is_sent(reading):
    read, matched, summary = reading("--target", "5")
    assert read == ["a", "b", "c"] and matched == [] and summary["matchingOff"] == 1


def test_it_stops_at_the_target_and_never_buys_an_answer_twice(reading):
    read, matched, summary = reading("--qualify", "--target", "2")
    assert read == ["a", "b"] and matched == ["a", "b"] and summary["inList"] == 2
    assert reading("--qualify", "--target", "2")[:2] == ([], []), "both are there already"
    assert reading("--qualify", "--target", "3")[:2] == (["c"], ["c"])


def test_facts_read_before_matching_was_on_are_matched_without_reading_again(reading):
    reading("--target", "3")
    read, matched, _ = reading("--qualify", "--target", "2")
    assert read == [] and matched == ["a", "b"]


def test_the_walk_counts_by_the_threshold_set_on_the_jobs_page(reading, monkeypatch):
    import ai_gate

    assert ai_gate.save_settings({"matchHighPercent": 100, "matchMainPercent": 100})["ok"]
    monkeypatch.setattr(qualification, "ask", lambda prompt, job_id, *a, **k: [{"id": "r1", "tier": "core", "status": "partial", "evidence": ["W1"]}])
    read, _, summary = reading("--qualify", "--target", "1")
    assert read == ["a", "b", "c"] and summary["inList"] == 0, "a 50% match is under the threshold: the walk goes on"


def test_without_a_profile_nothing_is_sent_and_the_step_says_so(reading):
    reading.profile.unlink()
    _, matched, summary = reading("--qualify", "--target", "3")
    assert matched == [] and summary["stopped"] == "not_sent"
