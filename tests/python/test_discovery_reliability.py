"""Discovery reliability (owner decisions 2026-12-01): search windows, search states, automatic splitting of a capped search,
the one 429 retry, and the bound on extra searches. Each test states a rule that would cost the owner ads if it broke."""

import json
import math
from datetime import datetime, timedelta, timezone

import pandas as pd
import pytest

import discovery_config
import run_log
import search_split
import search_state
from providers import jobspy_provider
from providers.jobspy_provider import JobSpyProvider

NOW = datetime(2026, 12, 1, 16, 0, tzinfo=timezone.utc)


def frame(prefix: str, count: int, *, rate_limited: bool = False) -> pd.DataFrame:
    df = pd.DataFrame([
        {"title": "Senior Product Manager", "company": f"Co{prefix}{i}", "location": "Berlin, Germany", "job_url": f"https://x.example/{prefix}/{i}",
         "description": "product manager roadmap", "site": "linkedin"}
        for i in range(count)
    ])
    df.attrs["rateLimited"] = rate_limited
    return df


def set_config(monkeypatch, tmp_path, **values):
    values.setdefault("linkedinExtraLocations", [])  # the search-only places are tested on their own below
    path = tmp_path / "discovery.json"
    path.write_text(json.dumps(values), encoding="utf-8")
    monkeypatch.setenv("HOLOJOB_DISCOVERY_CONFIG", str(path))


class Script:
    """A fake `fetch_jobs`: answers by (term, location) from a function, and remembers every call."""

    def __init__(self, answer):
        self.answer, self.calls = answer, []

    def __call__(self, term, location, remote=False, country="", hours_old=None, results_wanted=None):
        self.calls.append({"term": term, "location": location, "hours_old": hours_old, "results_wanted": results_wanted})
        return self.answer(term, location, len([c for c in self.calls if (c["term"], c["location"]) == (term, location)]))


def provider_with(monkeypatch, script, sleeps=None):
    monkeypatch.setattr(jobspy_provider, "fetch_jobs", script)
    provider = JobSpyProvider()
    provider.clock = lambda: NOW
    provider.sleep = (lambda seconds: sleeps.append(seconds)) if sleeps is not None else (lambda seconds: None)
    return provider


def states(provider):
    return {(r["term"], r["location"]): r["state"] for r in provider.last_outcome.searches}


# --- the state of a search is never "complete" unless it was ------------------------------------------------------------


def test_cap_and_429_are_separate_states_and_a_round_count_is_only_a_note():
    assert search_split.classify(50, rate_limited=False, every_site_failed=False, cap=50) == (search_split.CAPPED, False)
    assert search_split.classify(20, rate_limited=True, every_site_failed=False, cap=50)[0] == search_split.RATE_LIMITED
    assert search_split.classify(50, rate_limited=True, every_site_failed=False, cap=50)[0] == search_split.RATE_LIMITED
    assert search_split.classify(0, rate_limited=False, every_site_failed=True, cap=50)[0] == search_split.FAILED
    state, round_count = search_split.classify(20, rate_limited=False, every_site_failed=False, cap=50)
    assert state == search_split.COMPLETE and round_count is True, "a whole-page size is a note and never changes the state"
    assert search_split.classify(0, rate_limited=False, every_site_failed=False, cap=50) == (search_split.COMPLETE, False)


def test_a_429_is_retried_once_after_the_configured_pause_and_a_clean_retry_completes_the_search(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, rateLimitRetryPauseSec=7, pauseBetweenSearchesSec=0)
    script = Script(lambda term, loc, nth: frame("a", 3, rate_limited=True) if nth == 1 else frame("a", 8))
    sleeps = []
    provider = provider_with(monkeypatch, script, sleeps)
    provider.fetch_jobs(["Senior Product Manager"], ["Berlin"], [], "Serbia")
    assert len(script.calls) == 2 and sleeps == [7]
    row = provider.last_outcome.searches[0]
    assert row["state"] == "complete" and row["retried"] is True and row["read"] == 8
    assert provider.last_outcome.status == "ok"


def test_a_search_that_is_still_throttled_after_the_retry_is_not_complete_and_does_not_move_its_window(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, rateLimitRetryPauseSec=0, pauseBetweenSearchesSec=0)
    script = Script(lambda term, loc, nth: frame("a", 10, rate_limited=True))
    provider = provider_with(monkeypatch, script)
    ads = provider.fetch_jobs(["Senior Product Manager"], ["Berlin"], [], "Serbia")
    assert len(script.calls) == 2, "one retry, never more"
    assert provider.last_outcome.searches[0]["state"] == "rate_limited"
    assert provider.last_outcome.status == "partial" and provider.last_outcome.read_class == "incomplete"
    assert provider.completed_searches == {}, "a throttled search must not count as covered"
    assert len(ads) == 10, "what a throttled search did read is kept"


# --- a capped search is cut, within a bound ------------------------------------------------------------------------------


def europe_countries():
    return search_split._geography_countries("EUROPE", jobspy_provider._geography_path())


def test_a_capped_region_is_cut_into_countries_until_every_piece_is_below_the_cap(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, maxExtraSearchesPerRun=500, resultsPerSearch=5)

    def answer(term, loc, nth):
        return frame("eu", 5) if loc == "Europe" else frame(loc[:3], 2)

    sleeps = []
    script = Script(answer)
    provider = provider_with(monkeypatch, script, sleeps)
    ads = provider.fetch_jobs(["Senior Product Manager"], ["Europe"], [], "Serbia")
    countries = europe_countries()
    assert countries, "the shared geography table names the countries of Europe"
    ran = {c["location"] for c in script.calls}
    assert ran == {"Europe", *countries}
    parent = provider.last_outcome.searches[0]
    assert parent["state"] == "capped" and parent["splitBy"] == "location" and parent["pieces"] == len(countries)
    assert provider.last_outcome.status == "ok", "every piece was complete, so the capped search is covered"
    assert list(provider.completed_searches) == [search_state.search_key("Senior Product Manager", "Europe")]
    assert len(ads) == 5 + 2 * len(countries)


def test_the_extra_search_budget_bounds_the_splitting_and_an_unfinished_split_is_not_complete(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, maxExtraSearchesPerRun=3, resultsPerSearch=5)
    script = Script(lambda term, loc, nth: frame("eu", 5) if loc == "Europe" else frame(loc[:3], 1))
    provider = provider_with(monkeypatch, script)
    provider.fetch_jobs(["Senior Product Manager"], ["Europe"], [], "Serbia")
    assert len(script.calls) == 1 + 3
    parent = provider.last_outcome.searches[0]
    assert parent["piecesSkipped"] > 0
    assert provider.last_outcome.status == "partial"
    assert provider.completed_searches == {}
    assert any("results cap" in w for w in provider.last_outcome.warnings)


def test_a_capped_search_with_no_location_split_is_cut_by_term_and_every_request_is_paced(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=2, maxExtraSearchesPerRun=50, resultsPerSearch=5, termQualifiers=["SaaS", "AI"])
    script = Script(lambda term, loc, nth: frame("t", 5) if term == "Product Manager" else frame(term[-3:], 1))
    sleeps = []
    provider = provider_with(monkeypatch, script, sleeps)
    provider.fetch_jobs(["Product Manager"], ["Berlin"], [], "Serbia")
    assert [c["term"] for c in script.calls] == ["Product Manager", "Product Manager SaaS", "Product Manager AI"]
    assert provider.last_outcome.searches[0]["splitBy"] == "term"
    assert sleeps == [2, 2], "a pause before every request after the first"


def test_a_capped_search_nothing_can_cut_is_reported_not_hidden(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, resultsPerSearch=5, termQualifiers=[], locationSplits={})
    provider = provider_with(monkeypatch, Script(lambda term, loc, nth: frame("z", 5)))
    provider.fetch_jobs(["Product Manager"], ["Berlin"], [], "Serbia")
    assert provider.last_outcome.status == "partial" and provider.completed_searches == {}


# --- the window ------------------------------------------------------------------------------------------------------------


def test_the_window_is_the_time_since_the_last_complete_run_plus_the_overlap_and_72h_without_one(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, windowOverlapHours=6, defaultWindowHours=72, maxWindowHours=200)
    script = Script(lambda term, loc, nth: frame("w", 1))
    provider = provider_with(monkeypatch, script)
    key = search_state.search_key("Senior Product Manager", "Berlin")
    search_state.record(provider.root, "jobspy", {key: (NOW - timedelta(hours=90, minutes=30)).isoformat()})
    provider.fetch_jobs(["Senior Product Manager", "Product Lead"], ["Berlin"], [], "Serbia")
    by_term = {c["term"]: c["hours_old"] for c in script.calls}
    assert by_term["Senior Product Manager"] == math.ceil(90.5 + 6)
    assert by_term["Product Lead"] == 72, "no earlier complete run: the default"
    assert {r["term"]: r["windowBasis"] for r in provider.last_outcome.searches} == {"Senior Product Manager": "since_last", "Product Lead": "default"}


def test_the_window_never_exceeds_the_configured_maximum_and_state_never_moves_back(monkeypatch, tmp_path):
    settings, _ = discovery_config.load()
    settings = {**settings, "maxWindowHours": 100, "windowOverlapHours": 6}
    state = {"providers": {"jobspy": {"a|b": {"completeAt": (NOW - timedelta(days=30)).isoformat()}}}}
    assert search_state.window_hours(state, "jobspy", "a|b", NOW, settings) == (100, "since_last")
    search_state.record(tmp_path, "jobspy", {"a|b": NOW.isoformat()})
    search_state.record(tmp_path, "jobspy", {"a|b": (NOW - timedelta(days=3)).isoformat()})
    assert search_state.load(tmp_path)["providers"]["jobspy"]["a|b"]["completeAt"] == NOW.isoformat()


def test_a_bad_setting_falls_back_to_the_default_and_is_reported(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, windowOverlapHours="six", maxExtraSearchesPerRun=-1, surprise=1)
    settings, problems = discovery_config.load()
    defaults = json.loads(discovery_config.DEFAULTS_PATH.read_text(encoding="utf-8"))
    assert settings["windowOverlapHours"] == defaults["windowOverlapHours"] and settings["maxExtraSearchesPerRun"] == defaults["maxExtraSearchesPerRun"]
    assert len(problems) == 3


# --- the run record -------------------------------------------------------------------------------------------------------


def test_the_run_record_keeps_every_search_state_and_the_counts(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, rateLimitRetryPauseSec=0, resultsPerSearch=5, termQualifiers=[], locationSplits={})
    provider = provider_with(monkeypatch, Script(lambda term, loc, nth: frame("a", 5) if loc == "A" else frame("b", 2, rate_limited=True) if loc == "B" else frame("c", 2)))
    provider.fetch_jobs(["Product Manager"], ["A", "B", "C"], [], "Serbia")
    record = run_log.new_record("r1", "manual")
    run_log.add_source(record, "jobspy", provider.last_outcome)
    source = record["sources"][0]
    assert source["searchStates"] == {"base": 3, "narrower": 0, "complete": 1, "capped": 1, "rate_limited": 1, "failed": 0, "roundCount": 0}
    assert {row["state"] for row in source["searches"]} == {"capped", "rate_limited", "complete"}
    assert source["status"] == "partial"



# --- the extra-search budget is shared out, not spent on the first search term --------------------------------------------

TERMS_11 = [f"Term {i}" for i in range(11)]
LOCATIONS_4 = ["Serbia", "Europe", "United States", "Remote"]


def shape_11_by_4(monkeypatch, tmp_path, budget):
    """The shape of the 2026-12-02 run: 11 terms x 4 locations, Europe and United States capped for every term, the narrower pieces below the cap."""
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, maxExtraSearchesPerRun=budget, resultsPerSearch=5)
    script = Script(lambda term, loc, nth: frame("c", 5) if loc in ("Europe", "United States") else frame("s", 1))
    provider = provider_with(monkeypatch, script)
    provider.fetch_jobs(TERMS_11, LOCATIONS_4, [], "Serbia")
    return provider, script


def test_the_extra_budget_goes_to_the_capped_europe_searches_and_none_to_the_kept_whole_united_states(monkeypatch, tmp_path):
    provider, script = shape_11_by_4(monkeypatch, tmp_path, 40)
    extras = script.calls[44:]
    assert len(script.calls) == 44 + 40, "the configured budget is spent, not raised"
    europe = set(europe_countries())
    assert all(call["location"] in europe for call in extras), "no state, and no term cut of the United States, takes a share of the budget"
    per_term = [sum(1 for c in extras if c["term"] == t) for t in TERMS_11]
    assert min(per_term) >= 3 and max(per_term) - min(per_term) <= 1, "the freed budget is shared round-robin over the 11 Europe searches"
    first_round = [c["term"] for c in extras[:11]]
    assert set(first_round) == set(TERMS_11), "every capped Europe search is split once before any is split twice"
    assert len({c["location"] for c in extras if c["location"] in europe}) > 5, "the terms do not all spend their pieces on the same first countries"
    splits = provider.last_outcome.engine["capSplits"]
    assert splits["splitCount"] == 11 and splits["noSplitCount"] == 0
    united_states = [r for r in provider.last_outcome.searches if r["location"] == "United States"]
    assert len(united_states) == 11 and all(r["state"] == "capped" and "splitBy" not in r for r in united_states)
    warnings = provider.last_outcome.warnings
    assert any("11 searches hit the results cap and were kept whole on purpose" in w for w in warnings)
    assert any("11 searches hit the results cap and were not fully covered: the extra-search budget (40) ran out" in w for w in warnings), "the Europe pieces the budget did not reach"


def test_a_capped_search_the_budget_cannot_reach_is_named_as_not_split(monkeypatch, tmp_path):
    provider, script = shape_11_by_4(monkeypatch, tmp_path, 5)
    assert len(script.calls) == 44 + 5
    splits = provider.last_outcome.engine["capSplits"]
    assert (splits["splitCount"], splits["noSplitCount"]) == (5, 6)
    assert {s["location"] for s in splits["noSplit"]} == {"Europe"}
    warnings = provider.last_outcome.warnings
    assert any("6 capped searches got no narrower search" in w for w in warnings)
    assert any("11 searches hit the results cap and were not fully covered: the extra-search budget (5) ran out" in w for w in warnings)
    assert any("11 searches hit the results cap and were kept whole on purpose" in w for w in warnings), "the United States searches are not blamed on the budget"


def test_an_owner_who_empties_no_split_locations_gets_the_term_cut_of_the_united_states_back(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, maxExtraSearchesPerRun=10, resultsPerSearch=5, noSplitLocations=[])
    script = Script(lambda term, loc, nth: frame("c", 5) if loc == "United States" else frame("s", 1))
    provider = provider_with(monkeypatch, script)
    provider.fetch_jobs(["Term 0"], ["United States"], [], "Serbia")
    assert len(script.calls) == 1 + 8, "the eight configured term qualifiers cut the capped United States search once the owner allows it"


# --- "Serbia" as a search-only LinkedIn place (owner decision 2026-12-02) --------------------------------------------------------


def test_the_country_is_searched_for_every_term_beside_the_city_and_an_ad_found_by_both_is_one_ad(monkeypatch, tmp_path):
    import dedupe_jobs as dj
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, resultsPerSearch=50, linkedinExtraLocations=["Serbia"])
    script = Script(lambda term, loc, nth: frame("same", 3))  # the same three ads whichever place asked
    provider = provider_with(monkeypatch, script)
    ads = provider.fetch_jobs(["Senior Product Manager", "Product Lead"], ["Niš, Serbia", "Nis, Serbia"], [], "Serbia")
    searched = {(c["term"], c["location"]) for c in script.calls}
    assert searched == {(t, p) for t in ("Senior Product Manager", "Product Lead") for p in ("Niš, Serbia", "Nis, Serbia", "Serbia")}
    assert len(ads) == 18 and len(dj.dedupe_jobs(ads)) == 3, "the importer keeps one ad however many places and terms found it"


def test_a_search_only_place_the_profile_already_names_is_not_searched_twice_and_an_empty_list_adds_none(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, linkedinExtraLocations=["Serbia"])
    script = Script(lambda term, loc, nth: frame("a", 1))
    provider_with(monkeypatch, script).fetch_jobs(["Product Lead"], ["serbia", "Europe"], [], "Serbia")
    assert [c["location"] for c in script.calls] == ["serbia", "Europe"]
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, linkedinExtraLocations=[])
    script = Script(lambda term, loc, nth: frame("a", 1))
    provider_with(monkeypatch, script).fetch_jobs(["Product Lead"], ["Niš, Serbia"], [], "Serbia")
    assert [c["location"] for c in script.calls] == ["Niš, Serbia"]


# --- a place searched with only some of the terms (owner decision 2026-12-02) ----------------------------------------------------


def test_the_united_states_is_searched_with_its_three_terms_only_and_every_other_place_with_all_of_them(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0)
    script = Script(lambda term, loc, nth: frame("a", 1))
    provider = provider_with(monkeypatch, script)
    terms = ["Product Manager", "Senior Product Manager", "Technical Product Manager", "Product Lead", "Group Product Manager"]
    provider.fetch_jobs(terms, ["Europe", "United States"], [], "Serbia")
    by_place = {}
    for call in script.calls:
        by_place.setdefault(call["location"], []).append(call["term"])
    assert sorted(by_place["United States"]) == sorted(["Product Manager", "Senior Product Manager", "Technical Product Manager"])
    assert sorted(by_place["Europe"]) == sorted(terms), "other regions keep every term, and the terms themselves are untouched"
    assert provider.last_outcome.engine["searchesSkippedByPlace"] == 2


def test_a_place_list_that_keeps_none_of_the_terms_leaves_the_place_searched_with_all_of_them(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, pauseBetweenSearchesSec=0, locationTerms={"europe": ["Unknown Term"]})
    script = Script(lambda term, loc, nth: frame("a", 1))
    provider_with(monkeypatch, script).fetch_jobs(["Product Lead", "Product Manager"], ["Europe"], [], "Serbia")
    assert sorted(c["term"] for c in script.calls) == ["Product Lead", "Product Manager"]
