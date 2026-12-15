"""Rule A (owner decision 2026-11-28): the ledger-only ads of the Active list that are Strong or Possible and have text are candidates of the backlog group;
and an unusable class answer is asked for again at most `classifyRetries` times.

What must hold: which ads qualify (History, closed, expired, rejected, filtered, no-text and owner-acted ads never do); only the backlog pass adds them; a row
this run did not find is still never sent by any other path; the order and the limits are the existing ones; a second unusable answer is never asked for again.
Synthetic data in temp dirs only; no model, no network, nothing under the real data dir.
"""

from __future__ import annotations

import json

import pytest

import ai_gate
import backlog_rows
import classify_new
import job_history
import pipeline_lock
import role_class
import row_state
import run_budget
import run_rescrape
from match_engine import fit3
from match_engine.shadow import ShadowEngine
from test_classify_new import AD, PROFILE, Guard, good_reply, row
from test_classify_new_pipeline import FakeLock, summary_line
from test_engine_shadow import CANDIDATE, Fake, job

BAD = {"function": {"role": "Not A Role", "quote": "x"}, "title": {}, "competencies": []}


def active(job_id, group="strong", **over):
    return {"id": job_id, "group": group, "historyState": None, "worked": False, "protectedAd": False, "manualEntry": False, "filtered": False, "closed": False, **over}


LEDGER = {i: {"job": {"description": "text"}} for i in ("s1", "p1", "w1", "x1", "ex", "pr", "cl", "fi", "man", "kept", "inlist", "notext", "wk", "arch")}
LEDGER["closedEntry"] = {"job": {"description": "text"}, "closedAt": "2026-11-01T00:00:00+00:00"}


def candidates(rows, **over):
    args = {"ledger": LEDGER, "list_ids": {"inlist"}, "excluded_ids": {"kept", "man"}, "has_text": lambda i, e: i != "notext"}
    return run_budget.backlog_candidates(rows, **{**args, **over})


def test_a_ledger_only_strong_or_possible_ad_of_active_with_text_is_a_candidate_in_active_order():
    assert candidates([active("p1", "possible"), active("s1")]) == ["p1", "s1"]


@pytest.mark.parametrize("over", [
    {"group": "weak"}, {"group": "blocked"}, {"group": "notRead"}, {"group": "unscored"}, {"group": "closed"},
    {"historyState": "expired"}, {"historyState": "expired", "protectedAd": True, "worked": True},  # a protected closed ad stays visible with the Expired badge
    {"historyState": "archived"}, {"closed": True}, {"filtered": True}, {"worked": True}, {"protectedAd": True}, {"manualEntry": True},
])
def test_history_closed_expired_filtered_and_acted_on_ads_are_never_candidates(over):
    assert candidates([active("s1", **over)]) == []


@pytest.mark.parametrize("job_id,why", [("inlist", "the job list holds it: an ordinary candidate already"), ("kept", "registered kept ad"), ("man", "hand-entered job"),
                                        ("notext", "no stored text: stays a retry candidate"), ("closedEntry", "closed in the ledger"), ("unknown", "not in the ledger")])
def test_ledger_conditions(job_id, why):
    assert candidates([active(job_id)]) == [], why


def test_an_ad_is_listed_once():
    assert candidates([active("s1"), active("s1", "possible")]) == ["s1"]


# --- the paid steps: only the backlog pass sees these rows, and a not-found row is otherwise never sent --------------------------------------------------
@pytest.fixture
def lists():
    with fit3.production_candidate():
        yield fit3.load_roles(), fit3.closed_competencies("product")


def test_a_marked_ledger_only_row_is_a_classification_candidate_and_an_unmarked_one_is_not(lists):
    roles, comps = lists
    ledger_only = row("l1", notFoundThisRun=True, description=AD + " Ledger.")
    marked = {**ledger_only, row_state.BACKLOG_MARK: True}
    assert [r["jobId"] for _, r in classify_new.plan([marked], {}, roles, comps)["todo"]] == ["l1"]
    assert classify_new.plan([ledger_only], {}, roles, comps)["todo"] == []
    closed = {**marked, "isClosed": True}
    assert classify_new.plan([closed], {}, roles, comps)["todo"] == []  # the mark never lifts a closed ad
    assert classify_new.plan([{**marked, "description": " "}], {}, roles, comps)["noText"] == 1  # no text: never sent


def test_the_marked_row_never_changes_the_corpus_or_the_not_found_state():
    marked = {"jobId": "l1", "notFoundThisRun": True, row_state.BACKLOG_MARK: True}
    assert row_state.not_found(marked) and not row_state.in_idf_corpus(marked)
    assert row_state.no_paid_call({"jobId": "l1", "notFoundThisRun": True}) and not row_state.no_paid_call(marked)


def ledger_file(tmp_path):
    path = tmp_path / "discovered_jobs.json"
    ledger = job_history.empty_ledger()
    for i in ("a", "b"):
        ledger["jobs"][i] = {"provider": "jobspy", "firstSeen": "2026-11-01T00:00:00+00:00", "lastSeen": "2026-11-20T00:00:00+00:00",
                             "job": {"jobId": i, "title": "Product Manager", "description": AD + i, "provider": "jobspy"}}
    job_history.save(job_history.ledger_path(path), ledger)
    return path


def test_only_the_backlog_pass_adds_the_rows(tmp_path):
    jobs = ledger_file(tmp_path)
    ids = tmp_path / "ids.json"
    backlog_rows.write_ids(ids, ["a"])
    assert backlog_rows.for_group("new", jobs, ids) == [] and backlog_rows.for_group("existing", jobs, ids) == [] and backlog_rows.for_group(None, jobs, ids) == []
    [made] = backlog_rows.for_group("backlog", jobs, ids)
    assert made["jobId"] == "a" and made[row_state.BACKLOG_MARK] is True and made["notFoundThisRun"] is True
    assert backlog_rows.for_group("backlog", jobs, None) == []  # no id list: nothing


def test_the_engine_plans_a_marked_ledger_only_row_and_not_an_unmarked_one(tmp_path):
    e = ShadowEngine(CANDIDATE, judge=True, provider="test", model="m", cache_path=tmp_path / "engine.json", limit=50, complete=Fake(), workers=1)
    assert e.plan([job("a", 70, notFoundThisRun=True)]) == set()
    assert e.plan([job("a", 70, notFoundThisRun=True, **{row_state.BACKLOG_MARK: True})]) == {"a"}
    assert e.plan([job("a", 70, notFoundThisRun=True, isClosed=True, **{row_state.BACKLOG_MARK: True})]) == set()
    fake = Fake()
    e2 = ShadowEngine(CANDIDATE, judge=True, provider="test", model="m", cache_path=tmp_path / "engine2.json", limit=50, complete=fake, workers=1)
    rows = [job("a", 70, notFoundThisRun=True, **{row_state.BACKLOG_MARK: True}), job("b", 70, notFoundThisRun=True)]
    out = e2.apply(rows)
    assert fake.calls == 1 and "engineShadow" in out[0] and "engineShadow" not in out[1]


def test_order_and_limits_are_the_existing_ones():
    prior = {"s": {"matchScore": 80}, "p": {"matchScore": 60}, "x": {"matchScore": 90}}
    rows = [{"jobId": "p"}, {"jobId": "s"}, {"jobId": "x"}]
    ordered = sorted(rows, key=lambda r: run_budget.order_key(r, prior, None))
    assert [r["jobId"] for r in ordered] == ["s", "x", "p"]  # the tier decides (Strong before Possible); inside a tier the file order stays
    assert run_budget.trim(["s", "x", "p"], 2, set()) == (["s", "x"], ["p"])  # the ads limit counts them like any other ad


# --- the bounded retry of an unusable class answer ---------------------------------------------------------------------------------------------------------
def test_an_unusable_answer_is_asked_for_again_once_and_never_a_second_time(lists, tmp_path):
    roles, comps = lists
    store, retries_file = tmp_path / "fit3.json", tmp_path / "fit3-retries.json"
    ad = row("u1", description=AD + " Unusable.")
    key = fit3.classification_key(ad, roles, comps)
    store.write_text(json.dumps({"version": 1, "entries": {key: {"reply": BAD, "answers": None}}}))

    def plan_now(max_retries=1):
        _, entries = classify_new.read_store(store)
        return classify_new.plan([ad], entries, roles, comps, classify_new.read_retries(retries_file), max_retries)

    first = plan_now()
    assert [r["jobId"] for _, r in first["todo"]] == ["u1"] and first["retry"] == {key} and first["anchoringFailed"] == []
    # the retry is asked, the model again answers with something unusable: the entry is replaced and the attempt is recorded
    asked = first["retry"] & {key}
    assert classify_new.merge_into_store(store, {key: {"reply": {**BAD, "title": {"role": "Still Wrong"}}, "answers": None}}, asked) == 1
    classify_new.record_retries(retries_file, asked)
    assert classify_new.read_retries(retries_file)[key]["count"] == 1 and oct(retries_file.stat().st_mode & 0o777) == "0o600"
    second = plan_now()
    assert second["todo"] == [] and second["retry"] == set() and second["anchoringFailed"] == ["u1"]  # never asked a third time
    assert plan_now(max_retries=2)["retry"] == {key}  # only a higher Settings number asks again


def test_a_retry_that_anchors_ends_there_and_zero_retries_never_asks(lists, tmp_path):
    roles, comps = lists
    store = tmp_path / "fit3.json"
    ad = row("u2", description=AD + " Usable later.")
    key = fit3.classification_key(ad, roles, comps)
    store.write_text(json.dumps({"version": 1, "entries": {key: {"reply": BAD, "answers": None}}}))
    _, entries = classify_new.read_store(store)
    assert classify_new.plan([ad], entries, roles, comps, {}, 0)["todo"] == []
    classify_new.merge_into_store(store, {key: {"reply": good_reply(), "answers": None}}, {key})
    _, entries = classify_new.read_store(store)
    after = classify_new.plan([ad], entries, roles, comps, {}, 1)
    assert after["classed"] == 1 and after["todo"] == [] and after["anchoringFailed"] == []


def test_a_normal_merge_never_replaces_an_existing_entry(tmp_path):
    store = tmp_path / "fit3.json"
    store.write_text(json.dumps({"version": 1, "entries": {"k": {"reply": BAD, "answers": None}}}))
    assert classify_new.merge_into_store(store, {"k": {"reply": {"x": 1}, "answers": None}}) == 0
    assert json.loads(store.read_text())["entries"]["k"]["reply"] == BAD


# --- the real path: classify_new.main twice, the real merge and the real retry record ---------------------------------------------------------------------
def drive_classification(monkeypatch, tmp_path, capsys, rows, sent):
    """One `classify_new.main --confirm` over `rows` with the model faked (every answer unusable); the class store and the retry record are the real files in tmp."""
    profile = tmp_path / "profile.json"
    profile.write_text(json.dumps(PROFILE))
    monkeypatch.setattr(pipeline_lock, "acquire", lambda: FakeLock())
    monkeypatch.setattr(role_class, "store_path", lambda: tmp_path / "fit3.json")
    monkeypatch.setattr(classify_new, "scoring_rows", lambda *a: rows)
    monkeypatch.setattr(classify_new, "write_run_record", lambda summary: None)
    monkeypatch.setattr(ai_gate, "record_refused", lambda *a, **k: None)
    monkeypatch.setattr(classify_new, "estimate", lambda todo, profile, roles, comps, max_ads, max_usd: {
        "send": todo, "privacyRefused": [], "beyondAdLimit": 0, "provider": "p", "model": "m", "priceKnown": True, "inputOnlyUsd": 0.001, "worstCaseUsd": 0.01,
        "maxUsd": max_usd, "budget": {"dailyLimit": 1, "monthlyLimit": 5, "dailySpent": 0, "monthlySpent": 0}})
    monkeypatch.setattr(classify_new, "preflight", lambda *a, **k: type("D", (), {"allowed": True, "reason": ""})())
    monkeypatch.setattr(classify_new.enrich_jobs, "make_guard", lambda cap, p, m: type("G", (), {"cap": cap, "price": {}, "max_output": 1})())
    monkeypatch.setattr(classify_new, "Guard", lambda *a: Guard())

    def unusable(send, *a, **k):
        sent.append([str(r["jobId"]) for _, r in send])
        return {"entries": {key: {"reply": {**BAD, "title": {"role": f"Wrong {len(sent)}"}}, "answers": None} for key, _ in send}, "failed": {}, "stopped": None, "left": 0, "calls": len(send)}

    monkeypatch.setattr(classify_new, "run", unusable)
    code = classify_new.main(["--profile", str(profile), "--scored", str(tmp_path / "scored.json"), "--confirm", "--max-usd", "0.5", "--max-ads", "10"])
    assert code == 0
    return summary_line(capsys)


def test_main_asks_again_once_and_a_second_unusable_answer_is_never_asked_for_again(monkeypatch, tmp_path, capsys):
    ad = row("u1", description=AD + " Real path.")
    with fit3.production_candidate():
        key = fit3.classification_key(ad, fit3.load_roles(), fit3.closed_competencies("product"))
        (tmp_path / "fit3.json").write_text(json.dumps({"version": 1, "entries": {key: {"reply": BAD, "answers": None}}}))
        sent: list = []
        first = drive_classification(monkeypatch, tmp_path, capsys, [ad], sent)
        second = drive_classification(monkeypatch, tmp_path, capsys, [ad], sent)
        third = drive_classification(monkeypatch, tmp_path, capsys, [ad], sent)
    assert sent == [["u1"]]  # asked once; the second and third run send nothing
    assert first["candidates"] == 1 and first["classified"] == 1
    assert second["candidates"] == 0 and second["anchoringFailed"] == 1 and third["candidates"] == 0
    assert json.loads((tmp_path / "fit3.json").read_text())["entries"][key]["reply"]["title"]["role"] == "Wrong 1"  # the retry replaced the old answer
    assert json.loads((tmp_path / "fit3-retries.json").read_text())["retries"][key]["count"] == 1


# --- Re-scrape: the Active list is built once, and only the backlog pass is told the ids -----------------------------------------------------------------
def test_rescrape_builds_the_ids_once_and_passes_them_to_the_backlog_pass_only(monkeypatch, tmp_path):
    jobs = tmp_path / "data" / "jobs"
    jobs.mkdir(parents=True)
    ledger = job_history.empty_ledger()
    ledger["jobs"]["a"] = {"provider": "jobspy", "firstSeen": "2026-11-01T00:00:00+00:00", "lastSeen": "2026-11-20T00:00:00+00:00",
                           "job": {"jobId": "a", "title": "Product Manager", "description": AD + "a", "provider": "jobspy"}}
    job_history.save(job_history.ledger_path(jobs / "discovered_jobs.json"), ledger)
    (jobs / "discovered_jobs.json").write_text(json.dumps({"jobs": []}))
    monkeypatch.setattr(run_rescrape, "ROOT", tmp_path)
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(backlog_rows, "active_rows", lambda root=None, runner=None: [active("a"), active("b")])
    ai_gate.save_settings({"runLimitUsd": 0.5, "runLimitAds": 10}, confirm=True)
    record = {"startedAt": "2026-11-28T10:00:00+00:00", "issues": []}
    budget = run_rescrape.PaidBudget(record, tmp_path)
    budget.prepare_backlog(record)
    assert budget.backlog_count == 1 and json.loads(budget.backlog_file.read_text()) == ["a"]
    for group in ("new", "existing"):
        assert "--backlog-ids" not in budget.flags(group)
    assert budget.flags("backlog")[budget.flags("backlog").index("--backlog-ids") + 1] == str(budget.backlog_file)


def test_rescrape_offers_no_ledger_only_ad_when_active_cannot_be_built(monkeypatch, tmp_path):
    monkeypatch.setattr(backlog_rows, "active_rows", lambda root=None, runner=None: None)
    record = {"startedAt": "2026-11-28T10:00:00+00:00", "issues": []}
    budget = run_rescrape.PaidBudget(record, tmp_path)
    budget.prepare_backlog(record)
    assert budget.backlog_count is None and "--backlog-ids" not in budget.flags("backlog")
    assert any("Active list could not be built" in str(issue) for issue in record.get("issues", []))


def test_reading_offer_takes_every_open_active_ad_not_only_strong_and_possible():
    """Owner 2026-12-06: reading is gated by the job-ops score alone, so a Weak or unscored (old Fit Score) ad at or above the line must be offered; closed and Blocked never."""
    rows = [active("w1", "weak"), active("x1", "unscored"), active("s1"), active("b1", "blocked"), active("c1", "closed")]
    assert candidates(rows, tiers=run_budget.READING_BACKLOG_TIERS) == ["w1", "x1", "s1"]
    assert candidates(rows) == ["s1"], "classification keeps the Strong / Possible offer"
