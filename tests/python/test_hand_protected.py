"""Hand-entered ads that are Applied, Saved or Keep go through every paid step of Re-scrape, first (owner decision 2026-12-08). Synthetic ads, temp
files, no model call."""

import json
import sys

import pytest

import enrich_jobs
import jobops_fit
import manual_jobs
import paid_journal
import run_budget
import run_rescrape
from conftest import select_provider

HAND, OTHER = "manual-00000000-0000-0000-0000-000000000001", "manual-00000000-0000-0000-0000-000000000002"
OWNER = {"basicProfile": {"fullName": "Zorana Testovic", "email": "zorana@example.test", "phone": "+381 64 555 0123", "links": []},
         "resume": {"parsedData": {"links": []}}}


def hand(job_id, text="Own the roadmap with engineering."):
    return manual_jobs.sanitize({"jobId": job_id, "title": f"Product Manager {job_id[-1]}", "company": f"Co {job_id[-1]}", "description": text})


def test_the_first_pass_takes_a_hand_entered_protected_ad_even_when_it_already_has_a_score(tmp_path, monkeypatch):
    monkeypatch.setattr(run_rescrape, "ROOT", tmp_path)
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(jobops_fit, "read_store", lambda path: {"k1": {"jobId": HAND}, "k2": {"jobId": "found-scored"}})
    budget = object.__new__(run_rescrape.PaidBudget)
    budget.rb, budget.active_ok, budget.protected = run_budget, True, set()
    budget.active_file, budget.protected_file, budget.first_file = tmp_path / "active.json", tmp_path / "protected.json", tmp_path / "first.json"
    budget.active_file.write_text(json.dumps([
        {"id": HAND, "manualEntry": True, "ownerProtected": True}, {"id": OTHER, "manualEntry": True, "ownerProtected": False},
        {"id": "found-scored", "ownerProtected": True}, {"id": "found-new", "ownerProtected": True}]))
    budget.prepare_protected()
    assert budget.protected == {HAND, "found-new"}


@pytest.fixture
def reading(tmp_path, monkeypatch, open_ai_budget):
    """`run(group)`: Re-scrape's reading pass over two hand-entered ads, only HAND protected. Returns the (jobId, description) pairs sent."""
    data = tmp_path / "data"
    (data / "jobs").mkdir(parents=True)
    (data / "profile").mkdir()
    (data / "profile" / "candidate-profile.json").write_text(json.dumps(OWNER))
    jobs, manual = data / "jobs" / "discovered_jobs.json", data / "jobs" / "manual_jobs.json"
    jobs.write_text(json.dumps({"jobs": []}))
    manual_jobs.save([hand(HAND, "Own the roadmap. Write to recruiter@acme.example."), hand(OTHER)], manual)
    files = {"intel": {}, "protected": [HAND], "only": [HAND, OTHER], "scored": {"jobs": []}}
    for name, value in files.items():
        (tmp_path / f"{name}.json").write_text(json.dumps(value))
    select_provider(tmp_path, monkeypatch, "claude-code")
    monkeypatch.setattr(enrich_jobs, "preflight", lambda *a, **k: type("D", (), {"allowed": True, "reason": ""})())
    monkeypatch.setattr(enrich_jobs, "make_guard", lambda *a, **k: None)
    sent = []

    def extract(job, *a, **k):
        sent.append((job["jobId"], job["description"]))
        return {"workMode": "remote", "roleTrack": "product", "seniority": "senior", "yearsRequired": None, "requirements": [],
                "_fingerprint": enrich_jobs._fingerprint(job)}

    monkeypatch.setattr(enrich_jobs, "extract", extract)

    def run(group="protected"):
        sent.clear()
        monkeypatch.setattr(sys, "argv", [
            "enrich_jobs.py", "--rescrape", "--manual", "--group", group, "--jobs", str(jobs), "--ledger", str(tmp_path / "ledger.json"),
            "--intelligence", str(tmp_path / "intel.json"), "--scored", str(tmp_path / "scored.json"), "--protected-ids", str(tmp_path / "protected.json"),
            "--only-ids", str(tmp_path / "only.json"), "--workers", "1", "--max-usd", "1", "--max-ads", "10"])
        assert enrich_jobs.main() == 0
        return list(sent)

    run.manual, run.jobs = manual, jobs
    run.stored = lambda: {j["jobId"]: j.get("llmFacts") for j in manual_jobs.load(manual)}
    return run


def test_only_the_protected_one_is_read_once_in_the_first_pass_with_contacts_masked(reading):
    for group in ("new", "existing", "backlog"):
        assert reading(group) == []
    [(job_id, text)] = reading()
    assert job_id == HAND and "recruiter@acme.example" not in text
    assert reading.stored()[HAND] and not reading.stored()[OTHER]
    assert json.loads(reading.jobs.read_text()) == {"jobs": []}, "a hand-entered ad never enters the job list"
    assert reading() == [], "paid once"


def test_an_ad_holding_the_owners_own_name_is_not_sent(reading):
    manual_jobs.save([hand(HAND, "Dear Zorana Testovic, own the roadmap.")], reading.manual)
    assert reading() == []


def test_facts_of_a_killed_run_are_recovered_and_not_paid_again(reading):
    [row] = [j for j in manual_jobs.load(reading.manual) if j["jobId"] == HAND]
    facts = {"requirements": [], "_fingerprint": enrich_jobs._fingerprint(row)}
    paid_journal.append(paid_journal.reading_path(reading.jobs), {"jobId": HAND, "facts": facts})
    assert reading() == [] and reading.stored()[HAND] == facts


def test_an_edit_keeps_the_paid_facts_only_while_the_ad_text_is_the_same():
    stored = [{**hand(HAND), "llmFacts": {"_fingerprint": "x"}}]
    assert manual_jobs.upsert([{**hand(HAND), "location": "Berlin"}], stored)[0]["llmFacts"]
    assert "llmFacts" not in manual_jobs.upsert([hand(HAND, "Another ad text.")], stored)[0]
    assert "llmFacts" not in manual_jobs.sanitize({**hand(HAND), "llmFacts": {"_fingerprint": "from the browser"}})
