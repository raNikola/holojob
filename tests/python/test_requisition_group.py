"""One paid read and match per Greenhouse requisition (owner decision 2026-12-14). Driven through the real Re-scrape walk (`enrich_jobs.main --rescrape --rank-ids
--qualify`, the paid-step selection `_plan_rescrape` and `reading_walk.walk`); only the two provider calls are replaced. Synthetic ads, temp files, no model call."""

import json
import sys

import enrich_jobs
import pytest
import qualification
import same_posting
from conftest import select_provider

OWNER = {"basicProfile": {"fullName": "Zorana Testovic", "email": "zorana@example.test", "phone": "+381 64 555 0123", "links": []},
         "resume": {"parsedData": {"links": []}}}
BLOCK = {"text": "W1 Product work", "sha256": "p1", "ids": ["W1"], "noneIds": [], "years": 8}
TEXT = "Own the customer agent roadmap with engineering, design and data every single day. " * 4


def gh(job_id, city, board="intercom", requisition="R-00115", text=TEXT, title="Senior Product Manager (Customer Agent Team)", **extra):
    row = {"jobId": job_id, "provider": "greenhouse", "source": board, "title": title, "company": board.title(), "location": city, "description": text,
           "jobUrl": f"https://job-boards.greenhouse.io/{board}/jobs/{job_id}"}
    if requisition:
        row["requisitionId"] = requisition
    return {**row, **extra}


@pytest.fixture
def walk(tmp_path, monkeypatch, open_ai_budget, capsys):
    """`run(ads)` -> (ads read, ads matched, the written rows by id) for a walk over `ads` in the given order."""
    data = tmp_path / "data"
    (data / "jobs").mkdir(parents=True)
    (data / "profile").mkdir()
    (data / "profile" / "candidate-profile.json").write_text(json.dumps(OWNER))
    jobs = data / "jobs" / "discovered_jobs.json"
    select_provider(tmp_path, monkeypatch, "claude-code")
    monkeypatch.setattr(enrich_jobs, "preflight", lambda *a, **k: type("D", (), {"allowed": True, "reason": ""})())
    monkeypatch.setattr(enrich_jobs, "make_guard", lambda *a, **k: None)
    read, matched = [], []

    def extract(job, *a, **k):
        read.append(job["jobId"])
        return {"workMode": "hybrid", "roleTrack": "product", "seniority": "senior", "yearsRequired": None, "_fingerprint": enrich_jobs._fingerprint(job),
                "requirements": [{"importance": "must", "kind": "skill", "text": f"Roadmap ownership ({job['jobId']})", "postingQuote": "Own the customer agent roadmap"}]}

    def answer(prompt, job_id, *a, **k):
        matched.append(job_id)
        return [{"id": "r1", "tier": "core", "status": "met", "evidence": ["W1"]}]

    monkeypatch.setattr(enrich_jobs, "extract", extract)
    monkeypatch.setattr(qualification, "context", lambda *a, **k: (BLOCK, "claude-code/test"))
    monkeypatch.setattr(qualification, "ask", answer)

    def run(ads):
        read.clear(), matched.clear()
        jobs.write_text(json.dumps({"jobs": ads}))
        ids = [a["jobId"] for a in ads]
        for name, value in {"intel": {}, "only": ids, "rank": ids, "scored": {"jobs": []}}.items():
            (tmp_path / f"{name}.json").write_text(json.dumps(value))
        monkeypatch.setattr(sys, "argv", [
            "enrich_jobs.py", "--rescrape", "--manual", "--qualify", "--group", "rank", "--jobs", str(jobs), "--ledger", str(tmp_path / "ledger.json"),
            "--intelligence", str(tmp_path / "intel.json"), "--scored", str(tmp_path / "scored.json"), "--only-ids", str(tmp_path / "only.json"),
            "--rank-ids", str(tmp_path / "rank.json"), "--workers", "1", "--max-usd", "1", "--max-ads", "20", "--target", "50"])
        assert enrich_jobs.main() == 0
        capsys.readouterr()
        return list(read), list(matched), {j["jobId"]: j for j in json.loads(jobs.read_text(encoding="utf-8"))["jobs"]}

    return run


def test_the_copies_of_one_requisition_cost_one_read_and_one_match_and_every_row_stays(walk):
    ads = [gh("berlin", "Berlin, Germany"), gh("london", "London, England"), gh("dublin", "Dublin, Ireland")]
    read, matched, rows = walk(ads)
    assert read == ["berlin"] and matched == ["berlin"]
    assert {i: r["location"] for i, r in rows.items()} == {"berlin": "Berlin, Germany", "london": "London, England", "dublin": "Dublin, Ireland"}, "nothing merged or hidden"
    assert all(r["llmFacts"]["_fingerprint"] == enrich_jobs._fingerprint(r) for r in rows.values()), "the copies carry the facts of their own text and title"


def test_a_copy_whose_text_differs_is_paid_for_on_its_own(walk):
    ads = [gh("berlin", "Berlin, Germany"), gh("london", "London, England"),
           gh("staff", "Berlin, Germany", title="Staff Product Manager (Customer Agent Team)", text=TEXT.replace("Own", "Lead", 1))]
    read, matched, _ = walk(ads)
    assert read == ["berlin", "staff"] and matched == ["berlin", "staff"]


def test_two_companies_with_the_same_requisition_id_are_not_grouped(walk):
    ads = [gh("fin", "Berlin, Germany"), gh("other", "Berlin, Germany", board="otherco")]
    read, matched, _ = walk(ads)
    assert read == ["fin", "other"] and matched == ["fin", "other"]
    assert same_posting.requisition_key(ads[0]) != same_posting.requisition_key(ads[1])


def test_without_a_requisition_id_the_old_rule_stays_one_paid_answer_per_city(walk):
    ads = [gh("berlin", "Berlin, Germany", requisition=None), gh("london", "London, England", requisition=None), gh("london2", "London, England", requisition=None)]
    read, matched, _ = walk(ads)
    assert read == ["berlin", "london"] and matched == ["berlin", "london"], "same city shares, another city is paid for"
    assert same_posting.requisition_key(ads[0]) is None


def test_the_rule_is_only_for_greenhouse_boards():
    row = gh("x", "Berlin, Germany", provider="ashby")
    assert same_posting.requisition_key(row) is None


def test_the_provider_carries_the_requisition_id_and_staging_accepts_it():
    import staging
    from providers.greenhouse_provider import GreenhouseProvider

    posting = {"id": 8416997, "title": "PM", "content": "<p>text</p>", "absolute_url": "https://job-boards.greenhouse.io/intercom/jobs/8416997",
               "location": {"name": "Berlin, Germany"}, "requisition_id": "R-00115"}
    job = GreenhouseProvider()._normalize_posting(posting, "Fin", "intercom", "", "")
    assert job["requisitionId"] == "R-00115" and staging.problems(job) == []
    assert "requisitionId" not in GreenhouseProvider()._normalize_posting({**posting, "requisition_id": None}, "Fin", "intercom", "", "")
