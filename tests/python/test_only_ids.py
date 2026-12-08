"""`--only-ids` (the fit line of Re-scrape, owner decision 2026-12-02) inside classification and reading. Each test states a rule that would spend the budget
on an ad under the line, or on every ad when the list is empty, if it broke. Fakes only: no model, no paid call, nothing under data/."""

from __future__ import annotations

import json
from types import SimpleNamespace

import ai_gate
import classify_new
import enrich_jobs
import pipeline_lock
import role_class
import run_budget
from test_classify_new import AD, PROFILE, Guard, row


class FakeLock:
    def release(self):
        pass


def classify(monkeypatch, tmp_path, capsys, ids_file=None, flags=()):
    """classify_new.main over three ads (n1, n2, n3); returns (the job ids sent for a class, the summary line)."""
    profile = tmp_path / "profile.json"
    profile.write_text(json.dumps(PROFILE))
    sent = []
    monkeypatch.setattr(pipeline_lock, "acquire", lambda: FakeLock())
    monkeypatch.setattr(role_class, "store_path", lambda: tmp_path / "fit3.json")
    monkeypatch.setattr(classify_new, "scoring_rows", lambda *a: [row("n1"), row("n2", description=AD + " two"), row("n3", description=AD + " three")])
    monkeypatch.setattr(classify_new, "write_run_record", lambda summary: None)
    monkeypatch.setattr(classify_new, "merge_into_store", lambda path, entries, replace=frozenset(): len(entries))
    monkeypatch.setattr(ai_gate, "record_refused", lambda *a, **k: None)
    monkeypatch.setattr(classify_new, "estimate", lambda todo, profile, roles, comps, max_ads, max_usd: {
        "send": todo, "privacyRefused": [], "beyondAdLimit": 0, "provider": "p", "model": "m", "priceKnown": True, "inputOnlyUsd": 0.001, "worstCaseUsd": 0.01,
        "maxUsd": max_usd, "budget": {"dailyLimit": 1, "monthlyLimit": 5, "dailySpent": 0, "monthlySpent": 0}})
    monkeypatch.setattr(classify_new, "preflight", lambda *a, **k: SimpleNamespace(allowed=True, reason=""))
    monkeypatch.setattr(classify_new.enrich_jobs, "make_guard", lambda cap, p, m: SimpleNamespace(cap=cap, price={}, max_output=1))
    monkeypatch.setattr(classify_new, "Guard", lambda *a: Guard())

    def fake_run(send, *a, **k):
        sent.extend(str(r.get("jobId")) for _, r in send)
        return {"entries": {key: {"reply": {}, "answers": None} for key, _ in send}, "failed": {}, "stopped": None, "left": 0, "calls": len(send)}

    monkeypatch.setattr(classify_new, "run", fake_run)
    extra = ["--only-ids", str(ids_file)] if ids_file is not None else []
    code = classify_new.main(["--profile", str(profile), "--scored", str(tmp_path / "scored.json"), "--confirm", "--max-usd", "0.5", "--max-ads", "10", *extra, *flags])
    assert code == 0
    out = capsys.readouterr().out
    return sent, json.loads(next(line for line in reversed(out.splitlines()) if line.startswith("{")))


def ids(tmp_path, value):
    path = tmp_path / "ids.json"
    path.write_text(json.dumps(value))
    return path


def test_classification_sends_only_the_listed_ads_and_an_id_that_matches_no_ad_is_ignored(monkeypatch, tmp_path, capsys):
    sent, summary = classify(monkeypatch, tmp_path, capsys, ids(tmp_path, ["n2", "not-an-ad-we-hold"]))
    assert sent == ["n2"]
    assert summary["belowLine"] == 2 and summary["candidates"] == 1 and summary["waiting"] == 0, "an ad under the line is counted apart, never as waiting"


def test_classification_without_a_list_behaves_as_before(monkeypatch, tmp_path, capsys):
    sent, summary = classify(monkeypatch, tmp_path, capsys)
    assert sorted(sent) == ["n1", "n2", "n3"] and "belowLine" not in summary


def test_an_empty_list_means_no_ad_is_at_or_above_the_line_so_nothing_is_classified(monkeypatch, tmp_path, capsys):
    sent, summary = classify(monkeypatch, tmp_path, capsys, ids(tmp_path, []))
    assert sent == [] and summary["belowLine"] == 3 and summary["classified"] == 0 and summary["waiting"] == 0


def test_a_list_that_cannot_be_read_limits_to_nothing_and_never_to_everything(monkeypatch, tmp_path, capsys):
    sent, summary = classify(monkeypatch, tmp_path, capsys, tmp_path / "missing.json")
    assert sent == [] and summary["belowLine"] == 3


# --- reading --------------------------------------------------------------------------------------------------------------------


def plan(monkeypatch, tmp_path, ids_file):
    """enrich_jobs._plan_rescrape over three Target ads: (the ids it would read, the below-the-line count)."""
    monkeypatch.setattr(role_class, "label", lambda rows: [r.update(roleClass="target") for r in rows])
    monkeypatch.setattr(ai_gate, "fit_assessment_allowed", lambda *a, **k: False)
    args = SimpleNamespace(max_usd=0.5, max_ads=10, scored=tmp_path / "scored.json", group=None, run_start=None, counted_ids=None, only_ids=ids_file)
    pending = [(i, {"jobId": f"n{i}", "title": "Product Manager"}) for i in (1, 2, 3)]
    chosen, candidates, over, limits, skipped = enrich_jobs._plan_rescrape(args, pending)
    return [job["jobId"] for _, job in chosen], candidates, over, args.below_line


def test_reading_takes_only_the_listed_ads_and_counts_the_others_as_below_the_line(monkeypatch, tmp_path):
    chosen, candidates, over, below = plan(monkeypatch, tmp_path, ids(tmp_path, ["n3", "n1", "stranger"]))
    assert sorted(chosen) == ["n1", "n3"] and candidates == 2 and over == 0 and below == 1


def test_reading_without_a_list_behaves_as_before(monkeypatch, tmp_path):
    chosen, candidates, over, below = plan(monkeypatch, tmp_path, None)
    assert sorted(chosen) == ["n1", "n2", "n3"] and candidates == 3 and below is None


def test_reading_with_an_empty_or_unreadable_list_reads_nothing(monkeypatch, tmp_path):
    assert plan(monkeypatch, tmp_path, ids(tmp_path, []))[0] == []
    chosen, candidates, over, below = plan(monkeypatch, tmp_path, tmp_path / "missing.json")
    assert chosen == [] and candidates == 0 and below == 3


def test_the_two_steps_share_one_reading_of_the_list(tmp_path):
    assert run_budget.read_only_ids(None) is None
    assert run_budget.read_only_ids(ids(tmp_path, ["a"])) == {"a"}


def test_reading_ignores_the_role_class_and_reads_nothing_without_a_fit_line(monkeypatch, tmp_path):
    """Owner 2026-12-06: the job-ops score is the only gate of reading; no class (here `other`) keeps an ad out, and no line means nothing is read."""
    monkeypatch.setattr(role_class, "label", lambda rows: [r.update(roleClass="other") for r in rows])
    args = SimpleNamespace(max_usd=0.5, max_ads=10, scored=tmp_path / "scored.json", group=None, run_start=None, counted_ids=None, only_ids=ids(tmp_path, ["n1"]))
    pending = [(i, {"jobId": f"n{i}", "title": "Gardener"}) for i in (1, 2)]
    assert [j["jobId"] for _, j in enrich_jobs._plan_rescrape(args, pending)[0]] == ["n1"]
    args.only_ids, args.no_fit_line = None, True
    assert enrich_jobs._plan_rescrape(args, pending)[0] == []


def test_reading_stops_at_the_ceiling_and_counts_the_rest_apart_never_as_waiting(tmp_path):
    top = tmp_path / "top.json"
    top.write_text(json.dumps(["n1"]))
    args = SimpleNamespace(max_usd=0.5, max_ads=10, scored=tmp_path / "scored.json", group=None, run_start=None, counted_ids=None,
                           only_ids=ids(tmp_path, ["n1", "n2"]), top_ids=top)
    pending = [(i, {"jobId": f"n{i}", "title": "Product Manager"}) for i in (1, 2, 3)]
    chosen, candidates, over, _, _ = enrich_jobs._plan_rescrape(args, pending)
    assert [j["jobId"] for _, j in chosen] == ["n1"] and candidates == 1 and over == 0
    assert (args.below_line, args.over_ceiling) == (1, 1)
    args.top_ids = tmp_path / "missing.json"
    assert enrich_jobs._plan_rescrape(args, pending)[0] == [], "a ceiling that cannot be read lets nothing through"
