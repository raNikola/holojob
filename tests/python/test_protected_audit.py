"""An Applied, Saved or Keep ad is never left out silently, and scraped ones go first in reading (owner, 2026-12-08). Synthetic ads,
temp files, no model call, no node."""

import json
from pathlib import Path
from types import SimpleNamespace

import backlog_rows
import jobops_fit
import protected_audit
import run_budget
import run_rescrape
from seed_store import cut_over

DONE = {"jobopsScore": 82, "roleClass": "target", "llmFacts": {"_fingerprint": "f"}, "description": "Own the roadmap.", "qualification": "matched"}


def left(row, **over):
    context = {"closed": False, "line": 70, "prefs": {}, "refused": {}, "job_id": "a", "groups": {}, "jobops_allowed": True, "engine_allowed": True,
               "limit_set": True, "cancelled": False, **over}
    return {item["step"]: item["reason"] for item in protected_audit.missing(row, **context)}


def test_an_unread_ad_no_step_reported_is_still_listed_and_a_complete_one_is_not():
    assert left(DONE) == {}
    assert left({**DONE, "llmFacts": None}) == {"reading": "not_reached"}


def test_the_reason_is_the_one_that_kept_it_out():
    unread = {**DONE, "llmFacts": None}
    assert left(unread, refused={"reading": {"a"}}) == {"reading": "privacy"}
    assert left({**unread, "jobopsScore": 50}) == {"reading": "below_line"}
    assert left({**unread, "applyRecommendation": "Blocked"}) == {"reading": "blocked"}
    assert left(unread, groups={"protected": {"reading": {"stopped": "run_usd"}}}) == {"reading": "run_limit"}
    assert left(unread, closed=True) == {"reading": "closed"}
    assert left(None)["reading"] == "not_listed"


def test_the_check_names_every_protected_ad_left_out_and_says_when_it_could_not_look(tmp_path):
    (tmp_path / "data" / "jobs").mkdir(parents=True)
    (tmp_path / "data" / "jobs" / "scored_jobs.json").write_text(json.dumps({"jobs": [{**DONE, "jobId": "done"}, {**DONE, "jobId": "a", "llmFacts": None}]}))
    cut_over(tmp_path / "data", "scored_jobs")
    ads = [{"id": "done"}, {"id": "a", "title": "PM", "company": "Acme"}, {"id": "gone", "closed": True}]
    runner = lambda cmd: SimpleNamespace(returncode=0, stdout=json.dumps(ads))
    block = protected_audit.check({"paid": {"refused": {"reading": ["a"]}}}, tmp_path, runner=runner)
    assert block["checked"] == 3 and [one["jobId"] for one in block["left"]] == ["a"] and block["left"][0]["title"] == "PM"
    assert block["expected"] == {"closed": 1}, "an expected state is counted, so it is never silent"
    assert protected_audit.check({}, tmp_path, runner=lambda cmd: SimpleNamespace(returncode=1, stdout="")) == {"unavailable": True, "why": "active_list"}


def test_scraped_scored_ads_go_first_in_reading_only(tmp_path, monkeypatch):
    monkeypatch.setattr(run_rescrape, "ROOT", tmp_path)
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(jobops_fit, "read_store", lambda path: {"k": {"jobId": "scored"}})
    budget = object.__new__(run_rescrape.PaidBudget)
    budget.rb, budget.active_ok = run_budget, True
    budget.active_file, budget.protected_file, budget.first_file = tmp_path / "active.json", tmp_path / "p.json", tmp_path / "f.json"
    budget.active_file.write_text(json.dumps([{"id": "scored", "ownerProtected": True}, {"id": "unscored", "ownerProtected": True}]))
    budget.prepare_protected()
    assert budget.first_pass("reading")[0] == {"scored", "unscored"}
    assert budget.first_pass("jobops")[0] == budget.first_pass("engine")[0] == {"unscored"}


def test_a_protected_ad_only_the_ledger_holds_is_offered_in_the_first_pass(tmp_path, monkeypatch):
    ids = tmp_path / "first.json"
    ids.write_text(json.dumps(["listed", "ledger-only"]))
    monkeypatch.setattr(backlog_rows, "rows", lambda path, wanted: [{"jobId": i} for i in sorted(wanted)])
    assert [r["jobId"] for r in backlog_rows.protected_rows("protected", tmp_path, ids, {"listed"})] == ["ledger-only"]
    assert backlog_rows.protected_rows("backlog", tmp_path, ids, set()) == []


def test_a_refusal_reported_by_a_step_reaches_the_reason(monkeypatch):
    """The owner's case: the step's summary line -> what the orchestrator reads back -> the run record -> the reason."""
    import io

    summary = run_rescrape._summary_of(io.BytesIO((run_budget.summary_line("reading", read=0, refusedIds=["a"]) + "\n").encode()))
    budget = object.__new__(run_rescrape.PaidBudget)
    monkeypatch.setattr(run_budget, "usage_since", lambda *a, **k: (0.0, set()))  # no AI ledger in a test
    budget.rb = run_budget
    budget.started, budget.groups, budget.refused, budget.fit_line = None, {}, {}, {}
    budget.limits, budget.backlog_count = None, None
    budget.note("reading", "protected", summary)
    record = {"issues": []}
    budget.finish(record)
    refused = {step: set(ids) for step, ids in record["paid"]["refused"].items()}
    assert left({**DONE, "llmFacts": None}, refused=refused) == {"reading": "privacy"}


def test_a_failed_active_list_says_which_way_it_failed():
    """Run 9815668f67c9: the script wrote a log line before its JSON, four steps were skipped and the record gave no cause."""
    import backlog_rows  # noqa: PLC0415

    ran = lambda code, out: lambda cmd: SimpleNamespace(returncode=code, stdout=out)  # noqa: E731
    for runner, why in ((ran(0, "node writer on container\n[]"), "bad_output"), (ran(1, ""), "script_error")):
        assert backlog_rows._ask("--detail", Path("."), runner) is None and backlog_rows.LAST_FAILURE == why  # conftest replaces `active_rows`
    assert backlog_rows._ask("--detail", Path("."), ran(0, "[]")) == [] and backlog_rows.LAST_FAILURE is None
