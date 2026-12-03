"""The extra-search budget goes where earlier runs found ads (owner brief 2026-12-03), and a place that returned nothing is looked at again.

The history is synthetic and shaped like the run of 2026-12-02: several small countries returned 0, big ones returned a lot, one country was
never searched. Invariants only: the budget is spent whole, a zero place never takes a yield slot, the re-check share is real and reaches the
never-tried place, rich places get searched.
"""

import json

import pytest

import run_log
import search_yield
from providers import jobspy_provider
from providers.jobspy_provider import JobSpyProvider
from test_discovery_reliability import Script, frame, provider_with, set_config

TERMS = ["Product Manager", "Product Lead", "Head of Product", "Lead Product Manager"]
ZERO = ["Albania", "Monaco", "Malta", "Liechtenstein"]
RICH = ["Poland", "Spain", "France"]
NEVER = "Slovakia"
BUDGET = 20


def _record(run_id: str, started: str, rows: list[tuple[str, str, int, str]], status: str = "partial") -> dict:
    """A run record with one capped base search per term (cut by location) and one narrower search per (term, place, kept, state) row."""
    searches = [{"term": t, "location": "Europe", "kind": "base", "parent": None, "state": "capped", "read": 50, "kept": 40, "splitBy": "location"} for t in TERMS]
    for term, place, kept, state in rows:
        searches.append({"term": term, "location": place, "kind": "split", "parent": TERMS.index(term), "state": state, "read": kept, "kept": kept})
    return {"version": 1, "runId": run_id, "startedAt": started, "status": status, "sources": [{"name": "jobspy", "status": "partial", "searches": searches}]}


def _write(records: list[dict]) -> None:
    folder = run_log.runs_dir()
    folder.mkdir(parents=True, exist_ok=True)
    for record in records:
        stamp = record["startedAt"].replace("-", "").replace(":", "")[:15] + "Z"
        (folder / f"{stamp}-{record['runId']}.json").write_text(json.dumps(record), encoding="utf-8")


def _history() -> list[dict]:
    zero = [(TERMS[i % 4], place, 0, "complete") for i, place in enumerate(ZERO)]
    rich = [(TERMS[i % 4], place, 45, "capped") for i, place in enumerate(RICH)]
    return [_record("aaaa", "2026-12-01T10:00:00+00:00", zero + rich), _record("bbbb", "2026-12-02T10:00:00+00:00", zero + rich)]


def _run(monkeypatch, tmp_path, history: list[dict], share: float = 0.25):
    _write(history)
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, maxExtraSearchesPerRun=BUDGET, resultsPerSearch=5, extraSearchRecheckShare=share)
    script = Script(lambda term, loc, nth: frame("eu", 5) if loc == "Europe" else frame(loc[:3], 1))
    provider = provider_with(monkeypatch, script)
    provider.fetch_jobs(TERMS, ["Europe"], [], "Serbia")
    return [r for r in provider.last_outcome.searches if r["kind"] == "split"]


def test_the_whole_budget_is_spent_and_a_zero_place_never_takes_a_yield_slot(monkeypatch, tmp_path):
    extras = _run(monkeypatch, tmp_path, _history())
    assert len(extras) == BUDGET
    assert not [r for r in extras if r["location"] in ZERO and r["picked"] == search_yield.YIELD], "a place that returned nothing in every earlier run is only ever re-checked"
    assert all(r["picked"] in (search_yield.YIELD, search_yield.NEW_PLACE, search_yield.RECHECK) and r["expectedKept"] is not None for r in extras)


def test_the_re_check_share_is_reserved_and_reaches_a_place_never_searched(monkeypatch, tmp_path):
    extras = _run(monkeypatch, tmp_path, _history())
    looks = [r for r in extras if r["picked"] != search_yield.YIELD]
    assert len(looks) == int(BUDGET * 0.25), "the configured share of the budget goes to places the yield ranking would not pick"
    assert any(r["location"] == NEVER for r in extras) or any(r["picked"] == search_yield.NEW_PLACE for r in extras), "a place with no history is explored"
    assert {r["location"] for r in looks} & set(ZERO), "a zero place is looked at again, not excluded for good"


def test_rich_places_are_searched_and_with_no_share_no_zero_place_is(monkeypatch, tmp_path):
    extras = _run(monkeypatch, tmp_path, _history(), share=0)
    places = [r["location"] for r in extras]
    assert set(RICH) <= set(places), "the places that returned the most are searched"
    assert not set(ZERO) & set(places), "without a re-check share the budget goes elsewhere"
    assert all(r["picked"] == search_yield.YIELD for r in extras)


def test_history_ignores_runs_not_finished_and_searches_that_say_nothing_about_a_place():
    rows = [("Product Manager", "Poland", 30, "complete"), ("Product Manager", "Spain", 0, "rate_limited"), ("Product Manager", "Italy", 0, "failed")]
    records = [
        _record("done", "2026-12-01T10:00:00+00:00", rows),
        _record("live", "2026-12-02T10:00:00+00:00", rows, status="running"),
        _record("lost", "2026-12-02T11:00:00+00:00", rows, status="interrupted"),
    ]
    assert [(o.place, o.kept) for o in search_yield.observations(records)] == [("Poland", 30)]
    assert search_yield.observations(records, before="2026-12-01T10:00:00+00:00") == [], "a replay never ranks by the run it replays"


def test_with_no_history_every_piece_is_equal_and_a_zero_never_buries_a_place():
    ranker = search_yield.Ranker([], recheck_share=0, low_yield_kept=5, repeat_decay=0.7)
    assert ranker.estimate("Product Manager", "Poland") == ranker.estimate("Head of Product", "Albania")
    ranker.learn("Product Manager", "Albania", 0, "x")
    assert ranker.estimate("Product Manager", "Albania") > 0, "one empty answer lowers an estimate, it does not zero it"
