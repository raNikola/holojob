"""The LinkedIn engine switch and the deferred description fetch (owner decisions 2026-12-02). Each test states a rule that would cost the
owner ads, or LinkedIn requests, if it broke. Nothing here starts the real worker or touches the network."""

import hashlib
import json
import os
import stat
from pathlib import Path
from datetime import datetime, timezone

import pandas as pd
import pytest

import deferred_fetch
import discovery_config
import jobdrop_adapter
from providers import jobspy_provider
from providers.jobspy_provider import JobSpyProvider
from ledger_io import cut_over_ledger

NOW = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)
TERMS = ["Senior Product Manager"]
LONG_TEXT = "Product manager role, roadmap and discovery. " * 8  # >= 200 characters


def url_of(n: int) -> str:
    return f"https://www.linkedin.com/jobs/view/{1000 + n}"


def job_id_of(n: int) -> str:
    return hashlib.sha256(url_of(n).encode("utf-8")).hexdigest()[:16]


def card(n: int, title: str = "Senior Product Manager") -> dict:
    return {"id": f"li-{1000 + n}", "title": title, "company": f"Co{n}", "location": "Berlin, Germany", "job_url": url_of(n),
            "site": "linkedin", "description": None, "is_remote": False}


def frame(*cards: dict) -> pd.DataFrame:
    df = pd.DataFrame(list(cards))
    df.attrs["rateLimited"] = False
    return df


def set_config(monkeypatch, tmp_path, **values):
    path = tmp_path / "discovery.json"
    path.write_text(json.dumps({"pauseBetweenSearchesSec": 0, "linkedinExtraLocations": [], **values}), encoding="utf-8")
    monkeypatch.setenv("HOLOJOB_DISCOVERY_CONFIG", str(path))


def write_ledger(tmp_path, jobs: dict):
    folder = tmp_path / "data" / "jobs"
    folder.mkdir(parents=True)
    (folder / "job_history.json").write_text(json.dumps({"version": 1, "jobs": jobs}), encoding="utf-8")
    cut_over_ledger(folder / "job_history.json")


class Engine:
    """A fake JobDrop: `searches` answers each search call in order, `details` answers each description batch."""

    def __init__(self, searches, answer=None, stop_after=None):
        self.searches, self.detail_calls, self.answer, self.stop_after = list(searches), [], answer or {}, stop_after

    def fetch_jobs(self, term, location, remote=False, country="", hours_old=None, results_wanted=None, descriptions=False):
        assert descriptions is False, "the deferred run searches without descriptions"
        return self.searches.pop(0)

    def fetch_descriptions(self, ads, *, pause_sec, stop_after_429):
        self.detail_calls.append([ad["id"] for ad in ads])
        results, left = {}, []
        for index, ad in enumerate(ads):
            if self.stop_after is not None and index >= self.stop_after:
                left.append(ad["id"])
            else:
                results[ad["id"]] = self.answer.get(ad["id"], {"description": LONG_TEXT, "jobUrlDirect": None, "isRemote": False})
        return results, left, {"httpAttempts": len(results), "absorbed429": 0, "final429": 0}


def provider_with(monkeypatch, tmp_path, engine: Engine):
    monkeypatch.setattr(jobspy_provider.jobdrop_adapter, "available", lambda: True)
    monkeypatch.setattr(jobspy_provider.jobdrop_adapter, "fetch_jobs", engine.fetch_jobs)
    monkeypatch.setattr(jobspy_provider.jobdrop_adapter, "fetch_descriptions", engine.fetch_descriptions)
    provider = JobSpyProvider()
    provider.root = tmp_path
    provider.clock = lambda: NOW
    provider.sleep = lambda seconds: None
    return provider


def run(provider):
    return provider.fetch_jobs(TERMS, ["Berlin"], [], "Serbia")


# --- the switch --------------------------------------------------------------------------------------------------------


def test_jobdrop_is_the_default_engine_and_jobspy_stays_selectable(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    assert discovery_config.load()[0]["linkedinEngine"] == "jobdrop"
    set_config(monkeypatch, tmp_path, linkedinEngine="jobspy")
    assert discovery_config.load()[0]["linkedinEngine"] == "jobspy"
    set_config(monkeypatch, tmp_path, linkedinEngine="somethingelse")
    settings, problems = discovery_config.load()
    assert settings["linkedinEngine"] == "jobdrop" and any("linkedinEngine" in p for p in problems)


def test_the_rollback_switch_uses_jobspy_and_never_starts_jobdrop(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, linkedinEngine="jobspy")
    calls = []
    monkeypatch.setattr(jobspy_provider, "fetch_jobs", lambda *a, **kw: calls.append("jobspy") or frame(card(1)))
    monkeypatch.setattr(jobspy_provider.jobdrop_adapter, "available", lambda: True)
    monkeypatch.setattr(jobspy_provider.jobdrop_adapter, "fetch_jobs", lambda *a, **kw: calls.append("jobdrop"))
    provider = JobSpyProvider()
    provider.root = tmp_path
    provider.sleep = lambda s: None
    ads = run(provider)
    assert calls == ["jobspy"] and len(ads) == 1
    assert provider.last_outcome.engine["name"] == "jobspy" and provider.last_outcome.engine["deferred"] is False


def test_a_missing_jobdrop_environment_falls_back_to_jobspy_and_says_so(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)  # default: jobdrop; the conftest points its python at nothing
    monkeypatch.setattr(jobspy_provider, "fetch_jobs", lambda *a, **kw: frame(card(1)))
    provider = JobSpyProvider()
    provider.root = tmp_path
    provider.sleep = lambda s: None
    ads = run(provider)
    assert len(ads) == 1, "the owner's ads must not be lost because an environment is missing"
    assert any("JobSpy was used" in w for w in provider.last_outcome.warnings)
    assert provider.last_outcome.engine["name"] == "jobspy"


def test_the_adapter_turns_a_worker_answer_into_a_frame_and_a_crash_into_a_failed_site(monkeypatch, tmp_path):
    fake = tmp_path / "fake-python"
    answer = tmp_path / "answer.json"
    fake.write_text(f"#!/bin/sh\ncat > /dev/null\ncat {answer}\n", encoding="utf-8")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("HOLOJOB_JOBDROP_PYTHON", str(fake))
    answer.write_text(json.dumps({"rows": [card(1)], "stats": {"httpAttempts": 3, "absorbed429": 1, "final429": 0, "error": None}}))
    df = jobdrop_adapter.fetch_jobs("Senior Product Manager", "Europe", country="Serbia", hours_old=72, results_wanted=10)
    assert len(df) == 1 and df.attrs["rateLimited"] is False and df.attrs["sitesFailed"] == []
    assert df.attrs["httpStats"]["absorbed429"] == 1
    answer.write_text(json.dumps({"rows": [card(1)], "stats": {"final429": 1}}))
    assert jobdrop_adapter.fetch_jobs("x", "Europe", country="Serbia").attrs["rateLimited"] is True
    fake.write_text("#!/bin/sh\nexit 3\n", encoding="utf-8")
    df = jobdrop_adapter.fetch_jobs("x", "Europe", country="Serbia")
    assert df.empty and df.attrs["sitesFailed"] == ["linkedin"], "a crashed worker is a failed search, never 0 ads"


# --- the deferred fetch ------------------------------------------------------------------------------------------------


def test_only_ads_that_pass_the_title_and_have_no_stored_text_are_fetched(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    write_ledger(tmp_path, {job_id_of(2): {"job": {"description": LONG_TEXT}}, job_id_of(4): {"job": {"description": ""}, "descriptionGaveUp": True}})
    engine = Engine([frame(card(1), card(2), card(3, "Sales Engineer"), card(4))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    ads = run(provider)
    assert engine.detail_calls == [["li-1001"]], "ad 2 has stored text, ad 3 misses the title, ad 4 used up its retries"
    by_url = {a["jobUrl"]: a for a in ads}
    assert set(by_url) == {url_of(1), url_of(2), url_of(4)}
    assert by_url[url_of(1)]["description"] == LONG_TEXT.strip() or by_url[url_of(1)]["description"]
    assert by_url[url_of(2)]["description"] == LONG_TEXT.strip(), "an ad the ledger holds keeps the stored text"
    assert provider.last_outcome.engine["descriptions"]["titleMissNoText"] == 1


def test_a_cap_leaves_ads_unsaved_and_their_search_not_complete_so_the_next_run_reaches_back(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, maxDescriptionFetchesPerRun=2)
    engine = Engine([frame(card(1), card(2), card(3))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    ads = run(provider)
    assert engine.detail_calls == [["li-1001", "li-1002"]]
    assert {a["jobUrl"] for a in ads} == {url_of(1), url_of(2)}, "an ad that was never read is not saved as an ad with no text"
    assert provider.completed_searches == {}, "the window must not move past an ad that was not read"
    assert provider.last_outcome.status == "partial"
    assert any("description cap" in w for w in provider.last_outcome.warnings)


def test_a_429_stop_leaves_the_rest_unread_and_the_search_not_complete(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    engine = Engine([frame(card(1), card(2), card(3))], stop_after=1)
    provider = provider_with(monkeypatch, tmp_path, engine)
    ads = run(provider)
    assert {a["jobUrl"] for a in ads} == {url_of(1)}
    assert provider.completed_searches == {} and provider.last_outcome.engine["descriptions"]["stopped"] == "429"


def test_an_ad_returned_by_two_searches_is_read_once_and_a_complete_run_moves_the_window(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    engine = Engine([frame(card(1)), frame(card(1), card(2))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    provider.fetch_jobs(TERMS, ["Berlin", "Munich"], [], "Serbia")
    assert engine.detail_calls == [["li-1001"], ["li-1002"]], "ad 1 is not requested a second time"
    assert len(provider.completed_searches) == 2


def test_a_detail_request_that_gave_no_text_keeps_the_ad_with_an_empty_description(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)

    class NoText(Engine):
        def fetch_descriptions(self, ads, *, pause_sec, stop_after_429):
            self.detail_calls.append([a["id"] for a in ads])
            return {ad["id"]: None for ad in ads}, [], {"httpAttempts": len(ads)}

    engine = NoText([frame(card(1))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    ads = run(provider)
    assert len(ads) == 1 and ads[0]["description"] == "", "the ledger's retry rule counts it; the ad is not lost"
    assert provider.completed_searches, "the ad was read (it was asked for), so the search is complete"


def test_the_run_record_carries_the_engine_numbers_and_nothing_else(monkeypatch, tmp_path):
    import run_log

    engine_block = run_log._engine_block({"name": "jobdrop", "deferred": True, "searchHttpAttempts": 12, "descriptions": {"cap": 400, "stopped": "", "x": [1]}, "junk": {"a": object()}})
    assert engine_block == {"name": "jobdrop", "deferred": True, "searchHttpAttempts": 12, "descriptions": {"cap": 400, "stopped": ""}, "junk": {}}


# --- the pin and the private call the deferred fetch depends on ----------------------------------------------------------

ROOT = __import__("pathlib").Path(__file__).resolve().parents[2]


def test_jobdrop_is_pinned_in_its_own_requirements_file_and_not_in_the_main_one():
    lines = (ROOT / "requirements-jobdrop.txt").read_text(encoding="utf-8").splitlines()
    assert "jobdrop==2.10.0" in lines
    assert not any(line.lower().startswith("jobdrop") for line in (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()), (
        "JobDrop needs curl-cffi < 0.8 and JobSpy needs >= 0.16.2: they cannot share an environment"
    )


def test_the_private_detail_call_has_the_shape_the_worker_uses():
    """The worker calls `LinkedIn._get_job_details(job_id)` and reads its dict. A JobDrop upgrade that reshapes it would silently empty every
    deferred description. Runs only where the JobDrop environment exists (the image, the owner's box), never starts a search."""
    import subprocess

    python = ROOT / ".venv-jobdrop" / "bin" / "python"
    if not python.is_file():
        pytest.skip("no .venv-jobdrop here")
    code = ("import inspect, jobdrop.linkedin as m; f = m.LinkedIn._get_job_details; "
            "print(list(inspect.signature(f).parameters)); print('self.session.get(' in inspect.getsource(f))")
    out = subprocess.run([str(python), "-I", "-c", code], capture_output=True, text=True, check=True).stdout.split("\n")
    assert out[0] == "['self', 'job_id']" and out[1] == "True"


# --- regional rules (owner brief 2026-12-02): an excluded ad costs no description request and is still saved ---------------------

PROFILE = {"jobFitPreferences": {"workAuthorization": {"holds": [{"jurisdiction": "RS"}]}, "relocation": "abroad"}}


@pytest.fixture
def regional():
    import regional_gate
    regional_gate.configure(PROFILE)
    yield
    regional_gate._state.update(rules=None, prefs={})


def test_a_us_city_ad_the_rules_exclude_is_saved_without_a_description_request(monkeypatch, tmp_path, regional):
    set_config(monkeypatch, tmp_path)
    us = {**card(1), "location": "Austin, TX"}
    engine = Engine([frame(us, card(2))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    ads = run(provider)
    assert engine.detail_calls == [["li-1002"]], "only the Berlin ad is fetched"
    assert {a["jobUrl"] for a in ads} == {url_of(1), url_of(2)}, "the excluded ad stays in the result, so the ledger keeps it"
    assert provider.last_outcome.engine["descriptions"]["regionalNoFetch"] == 1
    assert provider.last_outcome.engine["descriptions"]["searchesNotComplete"] == 0, "an excluded ad counts as read"


def test_the_rules_are_dormant_until_the_run_configures_them(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    engine = Engine([frame({**card(1), "location": "Austin, TX"})])
    run(provider_with(monkeypatch, tmp_path, engine))
    assert engine.detail_calls == [["li-1001"]]


# --- the owner's fetch mode and site switches (Settings > Sources, owner brief 2026-12-02) --------------------------------------


def write_sources(tmp_path, **values):
    path = Path(os.environ["HOLOJOB_SOURCES"])  # the harness points it into the test's temp directory (conftest.py)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 1, **values}), encoding="utf-8")


def test_title_only_reads_no_ad_page_and_saves_the_ad_without_text_and_without_a_retry_count(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    write_sources(tmp_path, descriptionFetch="title_only")
    engine = Engine([frame(card(1), card(2, "Sales Engineer"))])
    ads = run(provider_with(monkeypatch, tmp_path, engine))
    assert engine.detail_calls == [] and [a["jobUrl"] for a in ads] == [url_of(1)]
    assert ads[0]["descriptionNotFetched"] == "title_only"
    from job_history import found_ad
    entries, stats = {}, {k: 0 for k in ("new", "known", "reopened", "carriedFacts", "changed", "keptFullerDescription", "descriptionEmptyNew", "descriptionRetried", "descriptionRecovered", "descriptionGaveUp")}
    for _ in range(4):  # four scans: an ad that was never requested never "gives up"
        found_ad(entries, ads[0], 0, now="2026-12-02T00:00:00+00:00", moment=NOW, key="k", role_key=lambda j: "r", run_id=None, previous_facts={}, seen_before={}, stats=stats)
    entry = next(iter(entries.values()))
    assert not entry.get("descriptionGaveUp") and not entry.get("descriptionRetries")


def test_all_also_reads_the_page_of_a_title_miss_and_the_text_decides(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    write_sources(tmp_path, descriptionFetch="all")
    engine = Engine([frame(card(1), card(2, "Sales Engineer"))])
    run(provider_with(monkeypatch, tmp_path, engine))
    assert engine.detail_calls == [["li-1001", "li-1002"]]


def test_a_site_switched_off_is_not_searched_and_no_site_means_the_source_is_skipped(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    seen = []

    class Recording(Engine):
        def fetch_jobs(self, term, location, remote=False, country="", hours_old=None, results_wanted=None, descriptions=False, allowed_sites=None):
            seen.append(allowed_sites)
            return super().fetch_jobs(term, location, remote, country, hours_old, results_wanted, descriptions)

    write_sources(tmp_path, sites={"indeed": {"active": False}, "glassdoor": {"active": False}})
    run(provider_with(monkeypatch, tmp_path, Recording([frame(card(1))])))
    assert seen == [["linkedin"]]
    write_sources(tmp_path, sites={name: {"active": False} for name in ("linkedin", "indeed", "glassdoor")})
    provider = provider_with(monkeypatch, tmp_path, Recording([]))
    assert run(provider) == [] and provider.last_outcome.status == "skipped"


# --- the watchlist in a Re-scrape (owner brief 2026-12-02) ---------------------------------------------------------------------


def write_watchlist(companies):
    path = Path(os.environ["HOLOJOB_WATCHLIST"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 1, "companies": companies}), encoding="utf-8")


def test_watched_companies_are_searched_by_their_verified_ids_only_and_their_ads_come_through(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    write_watchlist({
        "acme": {"name": "Acme", "linkedin": {"id": 111, "status": "verified"}},
        "beta": {"name": "Beta", "linkedin": {"id": 222, "status": "unverified"}},
        "gamma": {"name": "Gamma", "linkedin": {"id": 333, "status": "ambiguous"}},
    })
    seen = []

    class Watching(Engine):
        def fetch_jobs(self, term, location, remote=False, country="", hours_old=None, results_wanted=None, descriptions=False, company_ids=None, allowed_sites=None):
            seen.append((location, company_ids))
            return super().fetch_jobs(term, location, remote, country, hours_old, results_wanted, descriptions)

    engine = Watching([frame(card(1)), frame(card(2))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    ads = run(provider)
    assert seen == [("Berlin", None), ("", [111])], "one ordinary search, then one watchlist search on the verified id alone"
    assert {a["jobUrl"] for a in ads} == {url_of(1), url_of(2)}
    assert provider.last_outcome.engine["watchedCompanyIds"] == 1
    rows = provider.last_outcome.searches
    assert rows[1]["location"] == "watchlist" and rows[1]["watchlist"] == 1 and rows[1]["kind"] == "base"


def test_no_watched_company_means_no_extra_search(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    engine = Engine([frame(card(1))])
    provider = provider_with(monkeypatch, tmp_path, engine)
    run(provider)
    assert len(provider.last_outcome.searches) == 1 and provider.last_outcome.engine["watchedCompanyIds"] == 0
