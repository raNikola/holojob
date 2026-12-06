"""A confirmed duplicate is paid for once, in every paid step (owner decision 2026-12-06). Synthetic ads, temp files, no model call."""

import json
import sys

import pytest

import classify_new
import enrich_jobs
import jobops_fit
import same_posting
from conftest import select_provider
from match_engine import fit3
from test_engine_shadow import Fake, engine, job

TEXT = "Own the fraud product roadmap with engineering, data and operations every single day. " * 4


def ad(job_id, city="London", text=TEXT, **extra):
    return {"jobId": job_id, "title": "Lead Product Owner (Fraud)", "company": "Revolut", "location": city, "description": text,
            "jobUrl": f"https://example.com/jobs/{job_id}", **extra}


class Context:
    model_key = "test/m"
    cv = {"sha256": "cv"}

    def ad(self, row):
        return {"hash": f"{row['jobId']}|{len(row['description'])}"}

    def key(self, row):
        return f"{self.ad(row)['hash']}|{row['title']}"


def test_one_each_keeps_one_of_a_posting_and_never_merges_different_texts():
    rows = [ad("a"), ad("b"), ad("c", text=TEXT + " Based in Chicago.")]
    first, copies = same_posting.one_each(rows, lambda r: r)
    assert [r["jobId"] for r in first] == ["a", "c"] and [(o["jobId"], c["jobId"]) for o, c in copies] == [("a", "b")]


def test_copies_share_a_paid_answer_only_in_the_same_location():
    """Owner decision 2026-12-06 (task 3): the same posting in another city is paid for separately. Rows are never merged."""
    rows = [ad("a"), ad("b"), ad("c", "Madrid"), ad("d", "madrid ")]
    first, copies = same_posting.one_each(rows, lambda r: r)
    assert [r["jobId"] for r in first] == ["a", "c"] and [(o["jobId"], c["jobId"]) for o, c in copies] == [("a", "b"), ("c", "d")]
    assert [r["jobId"] for r in same_posting.Index(rows).siblings(rows[0])] == ["b"]


def test_jobops_asks_one_copy_and_gives_the_others_its_answer():
    ctx, rows = Context(), [ad("a"), ad("b", text=f"<p>{TEXT}</p>")]
    assert [r["jobId"] for _, r in jobops_fit.plan(rows, {}, ctx, None)["todo"]] == ["a"]
    paid = {ctx.key(rows[0]): {"score": 76, "jobId": "a", "model": "test/m", "cvSha": "cv", "promptHash": jobops_fit.prompt_hash("cv"),
                               "rawHash": jobops_fit.raw_hash(rows[0]), "at": "2026-12-06"}}
    shared = jobops_fit.share_answers(rows, paid, ctx, same_posting.Index(rows))
    assert [e["jobId"] for e in shared.values()] == ["b"]
    entries = {**paid, **shared}
    assert jobops_fit.plan(rows, entries, ctx, None)["todo"] == []
    stamped = [dict(r) for r in rows]
    jobops_fit.stamp(stamped, ctx, entries)
    assert [(r["jobopsScore"], r["jobopsCurrent"]) for r in stamped] == [(76, True), (76, True)]


def test_classification_asks_one_copy_and_gives_the_others_its_reply():
    rows = [ad("a"), ad("b", text=f"<p>{TEXT}</p>")]  # the same words in other markup: another class key
    with fit3.production_candidate():
        roles, comps = fit3.load_roles(), fit3.closed_competencies("product")
        assert [r["jobId"] for _, r in classify_new.plan(rows, {}, roles, comps)["todo"]] == ["a"]
        entries = {fit3.classification_key(rows[0], roles, comps): {"reply": {}}}
        shared, replaced = classify_new.share_classes(rows, entries, roles, comps, same_posting.Index(rows))
        assert list(shared) == [fit3.classification_key(rows[1], roles, comps)] and not replaced
        assert classify_new.plan(rows, {**entries, **shared}, roles, comps)["todo"] == []


@pytest.mark.usefixtures("open_ai_budget")
def test_reading_reads_one_copy_and_gives_the_others_its_facts(tmp_path, monkeypatch):
    jobs, intel = tmp_path / "jobs.json", tmp_path / "intel.json"
    jobs.write_text(json.dumps({"jobs": [ad("a"), ad("b"), ad("c", text=TEXT + " Another team entirely.")]}), encoding="utf-8")
    intel.write_text("{}", encoding="utf-8")
    select_provider(tmp_path, monkeypatch, "claude-code")
    asked = []

    def extract(job_, *args, **kwargs):
        asked.append(job_["jobId"])
        return {"_fingerprint": enrich_jobs._fingerprint(job_), "workMode": "remote", "roleTrack": "product_management", "seniority": "lead",
                "yearsRequired": 5, "requirements": []}

    monkeypatch.setattr(enrich_jobs, "extract", extract)
    monkeypatch.setattr(enrich_jobs.requirement_frames, "save", lambda frames: None)
    monkeypatch.setattr(sys, "argv", ["enrich_jobs.py", "--jobs", str(jobs), "--intelligence", str(intel), "--ledger", str(tmp_path / "ledger.json")])
    assert enrich_jobs.main() == 0
    assert sorted(asked) == ["a", "c"]
    stored = {j["jobId"]: j["llmFacts"] for j in json.loads(jobs.read_text(encoding="utf-8"))["jobs"]}
    assert stored["b"]["workMode"] == "remote" and stored["b"]["_fingerprint"] == enrich_jobs._fingerprint(ad("b"))
    asked.clear()
    assert enrich_jobs.main() == 0 and asked == []


def test_the_engine_asks_one_copy_and_the_others_read_its_answer(tmp_path):
    def copy(job_id, score, markup="{}"):
        return job(job_id, score, title="Lead Product Owner (Fraud)", description=markup.format(TEXT))

    fake = Fake()
    first = engine(tmp_path, judge=True, fake=fake)
    out = first.apply([copy("a", 60), copy("b", 70, "<p>{}</p>")])
    first.save()
    assert fake.calls == 1 and out[0]["engineShadow"]["cacheKey"] == out[1]["engineShadow"]["cacheKey"]
    size = (tmp_path / "engine.json").stat().st_size
    later = engine(tmp_path, judge=True, fake=fake).apply([copy("a", 60), copy("b", 70, "<p>{}</p>"), copy("c", 80, "<div>{}</div>")])
    assert fake.calls == 1 and all("engineShadow" in j for j in later)
    assert (tmp_path / "engine.json").stat().st_size == size, "no copy adds a cache entry"
