"""A paid answer is on disk the moment it arrives (owner decision 2026-12-08): a run that is killed never pays for it again. A kill is a BaseException no step
catches, so nothing after the failing call runs, as with SIGKILL. Synthetic ads, temp files, no model call."""

import json
import stat
import sys

import pytest

import classify_new
import enrich_jobs
import jobops_fit
import paid_journal
import role_class
from conftest import select_provider
from match_engine import fit3
from test_classify_new import PROFILE, AD, Guard, good_reply, row
from test_jobops_fit import PROFILE as JOBOPS_PROFILE, ctx, row as jobops_row


class Killed(BaseException):
    pass


def test_a_cut_last_line_costs_only_itself_and_the_file_is_private(tmp_path):
    journal = tmp_path / "s.journal"
    paid_journal.append(journal, {"n": 1})
    journal.write_bytes(journal.read_bytes() + b'{"n": 2, "cut')
    paid_journal.append(journal, {"n": 3})
    assert [r["n"] for r in paid_journal.records(journal)] == [1, 3]
    assert stat.S_IMODE(journal.stat().st_mode) == 0o600


def test_job_ops_does_not_ask_again_for_an_answer_a_killed_run_received(tmp_path):
    store = tmp_path / "jobops-fit.json"
    context, rows = ctx(), [jobops_row("a"), jobops_row("b")]
    todo = jobops_fit.plan(rows, {}, context, None)["todo"]
    requests = {key: {"system": None, "user": r["jobId"], "schema": None} for key, r in todo}

    def complete(user, **kw):
        if user == "b":
            raise Killed
        return json.dumps({"score": 81, "reason": "fits"})

    with pytest.raises(Killed):
        jobops_fit.run(todo, requests, context, JOBOPS_PROFILE, FreeGuard(), "openai", "gpt-6-luna", tier="standard", reask=False, workers=1,
                       complete=complete, journal=paid_journal.path_for(store))
    assert not store.exists()
    again = jobops_fit.plan(rows, jobops_fit.read_store(store), context, None)["todo"]
    assert [r["jobId"] for _, r in again] == ["b"]
    jobops_fit.merge_into_store(store, {})
    assert not paid_journal.path_for(store).exists() and [e["score"] for e in jobops_fit.read_store(store).values()] == [81]


class FreeGuard:
    def reserve(self, text):
        return 0.0

    def release(self, worst):
        pass


def test_classification_keeps_the_class_and_the_retry_count_of_a_killed_run(tmp_path):
    store = tmp_path / "fit3.json"
    with fit3.production_candidate():
        roles, comps = fit3.load_roles(), fit3.closed_competencies("product")
        rows = [row("n1"), row("n2", description=AD + " two")]
        todo = classify_new.plan(rows, {}, roles, comps)["todo"]
        answered = []

        def complete(prompt, **kw):
            if answered:
                raise Killed
            answered.append(1)
            return good_reply()

        def save(key, ad_row, entry):
            paid_journal.append(paid_journal.path_for(store), {"key": key, "entry": entry, "replace": False})

        with pytest.raises(Killed):
            classify_new.run(todo, PROFILE, roles, comps, Guard(), None, None, complete=complete, on_answer=save)
        entries = classify_new.read_store(store)[1]
        assert [r["jobId"] for _, r in classify_new.plan(rows, entries, roles, comps)["todo"]] == ["n2"]
        seen = [row("n1")]
        role_class.label(seen, path=store)
        assert seen[0]["roleClass"] == "target", "scoring reads it before any later step folds it in"
        assert classify_new.merge_into_store(store, {}) == 0
        assert not paid_journal.path_for(store).exists() and list(classify_new.read_store(store)[1]) == list(entries)


@pytest.mark.usefixtures("open_ai_budget")
def test_reading_does_not_read_again_what_a_killed_run_had_read(tmp_path, monkeypatch):
    def ad(job_id):
        return {"jobId": job_id, "title": f"Product Manager {job_id}", "company": f"Co {job_id}", "location": "Berlin, Germany", "description": f"Own roadmap {job_id}."}

    jobs, intel, ledger = tmp_path / "jobs.json", tmp_path / "intel.json", tmp_path / "ledger.json"
    jobs.write_text(json.dumps({"jobs": [ad("a"), ad("b")]}), encoding="utf-8")
    intel.write_text("{}", encoding="utf-8")
    select_provider(tmp_path, monkeypatch, "claude-code")
    monkeypatch.setattr(sys, "argv", ["enrich_jobs.py", "--jobs", str(jobs), "--intelligence", str(intel), "--ledger", str(ledger), "--workers", "1", "--manual"])
    monkeypatch.setattr(enrich_jobs, "preflight", lambda *a, **k: type("D", (), {"allowed": True, "reason": ""})())
    asked, die_on = [], {"b"}

    def extract(job, *a, **k):
        if job["jobId"] in die_on:
            raise Killed
        asked.append(job["jobId"])
        return {"workMode": "remote", "roleTrack": "product", "seniority": "senior", "yearsRequired": None, "requirements": [],
                "_fingerprint": enrich_jobs._fingerprint(job)}

    monkeypatch.setattr(enrich_jobs, "extract", extract)
    with pytest.raises(Killed):
        enrich_jobs.main()
    assert "llmFacts" not in json.loads(jobs.read_text())["jobs"][0], "the list itself was not written: only the journal holds the paid answer"
    die_on.clear()
    assert enrich_jobs.main() == 0
    assert asked == ["a", "b"], "the first ad is not paid for twice"
    assert all(j["llmFacts"] for j in json.loads(jobs.read_text())["jobs"])
    assert not paid_journal.reading_path(jobs).exists()
