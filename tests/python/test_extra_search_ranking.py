"""The extra-search budget: every capped base search gets one first split, earlier runs' places that found new ads get the yield slots, and a
place that returned nothing is looked at again (owner decision 2026-12-03).

The shape is the run of 2026-12-02: 11 terms, Europe capped for every term, the United States searched with three of them and kept whole,
several small countries that returned nothing, big ones that returned a lot, countries never searched. The history is synthetic.
"""

import json

import run_log
import search_yield
from providers import jobspy_provider
from providers.jobspy_provider import JobSpyProvider
from test_discovery_reliability import frame, provider_with, set_config, Script

US_TERMS = ["Product Manager", "Technical Product Manager", "Senior Product Manager"]
TERMS = [*US_TERMS, "Product Lead", "Head of Product", "Lead Product Manager", "Group Product Manager", "Platform Product Manager",
         "Senior Technical Product Manager", "Technical PM", "Product Manager - Technical"]
ZERO = ["Albania", "Monaco", "Malta", "Liechtenstein"]
RICH = ["Poland", "Spain", "France"]
BUDGET, COVERAGE, RECHECK_SLOTS = 40, 11, 10


def _record(run_id: str, started: str, rows: list[tuple[str, str, int, str]], status: str = "partial", new: bool = True) -> dict:
    """A run record with one capped base search per term (cut by location) and one narrower search per (term, place, count, state) row."""
    searches = [{"term": t, "location": "Europe", "kind": "base", "parent": None, "state": "capped", "read": 50, "kept": 40, "splitBy": "location"} for t in TERMS]
    for term, place, count, state in rows:
        searches.append({"term": term, "location": place, "kind": "split", "parent": TERMS.index(term), "state": state, "read": count, "kept": count,
                         **({"new": count} if new else {})})
    return {"version": 1, "runId": run_id, "startedAt": started, "status": status, "sources": [{"name": "jobspy", "status": "partial", "searches": searches}]}


def _write(records: list[dict]) -> None:
    folder = run_log.runs_dir()
    folder.mkdir(parents=True, exist_ok=True)
    for record in records:
        stamp = record["startedAt"].replace("-", "").replace(":", "")[:15] + "Z"
        (folder / f"{stamp}-{record['runId']}.json").write_text(json.dumps(record), encoding="utf-8")


def _history() -> list[dict]:
    zero = [(TERMS[i], place, 0, "complete") for i, place in enumerate(ZERO)]
    rich = [(TERMS[i], place, 45, "capped") for i, place in enumerate(RICH)]
    return [_record("aaaa", "2026-12-01T10:00:00+00:00", zero + rich), _record("bbbb", "2026-12-02T10:00:00+00:00", zero + rich)]


def _run(monkeypatch, tmp_path, **config):
    _write(_history())
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, resultsPerSearch=5, locationTerms={"united states": US_TERMS},
               **{"maxExtraSearchesPerRun": BUDGET, "extraSearchCoverageSlots": COVERAGE, "extraSearchRecheckSlots": RECHECK_SLOTS, **config})

    def answer(term, loc, nth):  # the two broad searches and the rich countries hit the cap, so term cuts of a country appear during the run
        return frame(f"{term}{loc}", 5 if loc in ("Europe", "United States", *RICH) else 1)

    provider = provider_with(monkeypatch, Script(answer))
    provider.fetch_jobs(TERMS, ["Europe", "United States"], [], "Serbia")
    return provider.last_outcome.searches


def test_every_capped_search_gets_one_first_split_then_the_looks_then_the_yield(monkeypatch, tmp_path):
    rows = _run(monkeypatch, tmp_path)
    extras = [r for r in rows if r["kind"] == "split"]
    assert len(extras) == BUDGET
    coverage = [r for r in extras if r["picked"] == search_yield.COVERAGE]
    assert sorted(r["term"] for r in coverage) == sorted(TERMS), "one for each term, none twice"
    assert all(rows[r["parent"]]["kind"] == "base" for r in coverage), "a piece of a piece is never coverage"
    assert extras[:COVERAGE] == coverage, "coverage runs first"
    looks = [r for r in extras if r["picked"] in (search_yield.NEW_PLACE, search_yield.RECHECK)]
    assert len(looks) == RECHECK_SLOTS
    assert len([r for r in extras if r["picked"] == search_yield.YIELD]) == BUDGET - COVERAGE - RECHECK_SLOTS
    assert {r["location"] for r in looks} & set(ZERO), "a zero place is looked at again, not excluded for good"
    assert any(r["picked"] == search_yield.NEW_PLACE for r in looks), "a place with no history is explored"
    assert not [r for r in extras if r["location"] in ZERO and r["picked"] in (search_yield.COVERAGE, search_yield.YIELD)]
    assert not [r for r in extras if r["location"] == "United States" or rows[r["parent"]]["location"] == "United States"], "the US stays whole"
    assert set(RICH) <= {r["location"] for r in extras}, "the places that returned the most are searched"


def test_unused_coverage_slots_go_to_yield_and_a_short_budget_covers_the_first_searches(monkeypatch, tmp_path):
    extras = [r for r in _run(monkeypatch, tmp_path, extraSearchCoverageSlots=30, extraSearchRecheckSlots=0) if r["kind"] == "split"]
    assert [r["picked"] for r in extras].count(search_yield.COVERAGE) == len(TERMS) and len(extras) == BUDGET
    assert all(r["picked"] == search_yield.YIELD for r in extras[len(TERMS):])


def test_a_budget_below_the_number_of_capped_searches_is_all_coverage(monkeypatch, tmp_path):
    extras = [r for r in _run(monkeypatch, tmp_path, maxExtraSearchesPerRun=5) if r["kind"] == "split"]
    assert [r["term"] for r in extras] == TERMS[:5] and all(r["picked"] == search_yield.COVERAGE for r in extras)


def test_history_counts_new_ads_falls_back_to_kept_and_says_so_and_ignores_what_says_nothing():
    rows = [("Product Manager", "Poland", 30, "complete"), ("Product Manager", "Spain", 0, "rate_limited"), ("Product Manager", "Italy", 0, "failed")]
    old = _record("old", "2026-11-30T10:00:00+00:00", rows, new=False)
    counted = _record("done", "2026-12-01T10:00:00+00:00", rows)
    counted["sources"][0]["searches"][len(TERMS)]["new"] = 7
    records = [old, counted, _record("live", "2026-12-02T10:00:00+00:00", rows, status="running"),
               _record("lost", "2026-12-02T11:00:00+00:00", rows, status="interrupted")]
    assert [(o.place, o.value, o.signal) for o in search_yield.observations(records)] == [("Poland", 30, "kept"), ("Poland", 7, "new")]
    assert search_yield.observations(records, before="2026-11-30T10:00:00+00:00") == [], "a replay never ranks by the run it replays"
    ranker = search_yield.Ranker(search_yield.observations(records), budget=1, coverage_slots=0, recheck_slots=0, low_yield_kept=5, repeat_decay=0.7)
    assert (ranker.basis("Poland"), ranker.basis("Spain")) == ("mixed", "none")


def test_with_no_history_every_piece_is_equal_and_a_zero_never_buries_a_place():
    ranker = search_yield.Ranker([], budget=40, coverage_slots=11, recheck_slots=10, low_yield_kept=5, repeat_decay=0.7)
    assert ranker.estimate("Product Manager", "Poland") == ranker.estimate("Head of Product", "Albania")
    ranker.learn("Product Manager", "Albania", 0, "x")
    assert ranker.estimate("Product Manager", "Albania") > 0, "one empty answer lowers an estimate, it does not zero it"


def test_the_run_record_counts_for_each_search_the_new_ads_it_was_first_to_return():
    record = {"sources": [{"name": "jobspy", "searches": [{"term": "PM", "location": "Europe"}, {"term": "PM", "location": "Spain"}, {"term": "PM", "location": "Malta"}]}]}
    run_log.set_search_new(record, "jobspy", [("PM @ Europe", ["a", "b", "known"]), ("PM @ Spain", ["b", "c", "c"])], {"a", "b", "c"})
    assert [r.get("new") for r in record["sources"][0]["searches"]] == [2, 1, None], "each ad counts once; a search with no answer has no count"
