"""The Stapply dataset source (owner decision 2026-12-02). Each test states a rule that would cost the owner ads, or flood the list with
ads it already has, if it broke. Nothing here touches the network or the real data folder."""

import json
from datetime import datetime, timedelta, timezone

import pytest

import search_state
from providers import stapply_provider
from providers.stapply_provider import StapplyProvider, ad_moment, scope_countries, uuid7_moment
from ledger_io import cut_over_ledger

NOW = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
NEWEST_ENTRY = NOW - timedelta(hours=7)
TEXT = "Product manager role: roadmap, discovery and delivery with engineers. " * 5  # >= 200 characters


def uuid7_at(moment: datetime) -> str:
    ms = int(moment.timestamp() * 1000)
    return f"{ms:012x}"[:8] + "-" + f"{ms:012x}"[8:] + "-7000-8000-000000000000"


def row(n: int, **over) -> dict:
    base = {
        "global_id": f"greenhouse:{n}", "uuid": uuid7_at(NOW - timedelta(hours=10)), "url": f"https://boards.example.com/co{n}/jobs/{n}", "apply_url": None,
        "title": "Senior Product Manager", "company": f"Company {n}", "ats_type": "greenhouse", "location": "Berlin, Germany", "country_iso": "DE",
        "is_remote": False, "workplace_type": "hybrid", "posted_at": (NOW - timedelta(hours=5)).isoformat(), "description": TEXT,
        "salary_min": None, "salary_max": None, "salary_currency": None, "salary_period": None, "employment_type": "FULL_TIME",
    }
    return {**base, **over}


def set_config(monkeypatch, tmp_path, **values):
    path = tmp_path / "discovery.json"
    path.write_text(json.dumps(values), encoding="utf-8")
    monkeypatch.setenv("HOLOJOB_DISCOVERY_CONFIG", str(path))


def write_ledger(tmp_path, jobs: dict):
    folder = tmp_path / "data" / "jobs"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "job_history.json").write_text(json.dumps({"version": 1, "jobs": jobs}), encoding="utf-8")
    cut_over_ledger(folder / "job_history.json")


def provider_with(tmp_path, rows, calls=None):
    provider = StapplyProvider()
    provider.root = tmp_path
    provider.clock = lambda: NOW
    provider.sleep = lambda seconds: None

    def query(url, **kw):
        if calls is not None:
            calls.append(kw)
        return list(rows)

    provider.query = query
    provider.newest = lambda *a, **k: NEWEST_ENTRY  # no dataset is read in a test
    return provider


def run(provider, locations=("Europe",), remote_filters=("remote",)):
    return provider.fetch_jobs(["Senior Product Manager"], list(locations), list(remote_filters), "Serbia")


# --- scope ---------------------------------------------------------------------------------------------------------------


def test_the_countries_come_from_the_configured_locations_and_an_unknown_place_widens_nothing():
    assert scope_countries(["Niš, Serbia"]) == ["RS"]
    europe = scope_countries(["Europe"])
    assert "DE" in europe and "RS" in europe and "US" not in europe
    assert scope_countries(["United States"]) == ["US"]
    assert scope_countries(["Atlantis"]) == [] and scope_countries(["Remote"]) == []


# --- what is new ----------------------------------------------------------------------------------------------------------


def test_the_moment_of_an_ad_is_when_the_dataset_first_saw_it_and_the_posting_date_only_stands_in_for_a_missing_one():
    entered = NOW - timedelta(hours=30)
    old_post = "2026-11-20T10:00:00+00:00"
    assert ad_moment({"posted_at": old_post, "uuid": uuid7_at(entered)}, NOW)[1] == "uuid", "an ad posted long ago that only just reached the dataset is new"
    moment, basis = ad_moment({"posted_at": "2026-12-01T10:00:00+00:00", "uuid": uuid7_at(entered)}, NOW)
    assert basis == "uuid" and abs((moment - entered).total_seconds()) < 1, "the entry moment wins over a later posting date"
    fallback = "01a1e051-53b2-4fd4-beaf-e8c46eaa504e"  # a uuid that is no version 7 carries no moment
    assert ad_moment({"posted_at": "2026-12-01T10:00:00+00:00", "uuid": fallback}, NOW) == (datetime(2026, 12, 1, 10, tzinfo=timezone.utc), "posted_at")
    assert ad_moment({"posted_at": "2026-12-01T10:00:00", "uuid": ""}, NOW)[1] == "posted_at", "no offset is read as UTC"
    assert ad_moment({"posted_at": "2027-01-15T00:00:00+00:00", "uuid": fallback}, NOW) == (None, "none"), "a posting date in the future is not trusted"
    assert ad_moment({"posted_at": "not a date", "uuid": fallback}, NOW) == (None, "none")
    assert ad_moment({"posted_at": None, "uuid": uuid7_at(NOW + timedelta(days=30))}, NOW) == (None, "none"), "an entry moment in the future is not trusted either"
    assert uuid7_moment("zz") is None


def test_an_ad_the_ledger_holds_is_never_returned_whatever_its_url_looks_like(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    known = StapplyProvider._canonical(row(1))
    write_ledger(tmp_path, {
        known["jobId"]: {"job": known},  # the same job id
        "otherid": {"job": {**StapplyProvider._canonical(row(2)), "jobId": "otherid", "jobUrl": "https://elsewhere.example.com/a",
                            "description": "The very same posting text. " * 12}},  # the same posting at another address
    })
    provider = provider_with(tmp_path, [row(1), row(2, description="The very same posting text. " * 12), row(3)])
    ads = run(provider)
    assert [a["company"] for a in ads] == ["Company 3"]
    assert provider.last_outcome.engine["knownInLedger"] == 2
    assert provider.last_outcome.read == 1, "a known ad is not counted as read, staged or changed"


def test_an_ad_that_entered_the_dataset_before_the_window_is_left_out_whatever_its_posting_date_says(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    entered_long_ago = row(1, posted_at=(NOW - timedelta(hours=2)).isoformat(), uuid=uuid7_at(NOW - timedelta(days=20)))
    posted_long_ago_entered_now = row(2, posted_at=(NOW - timedelta(days=10)).isoformat(), uuid=uuid7_at(NOW - timedelta(hours=3)))
    no_date_new = row(3, posted_at=None, uuid=uuid7_at(NOW - timedelta(hours=3)))
    no_entry_old_post = row(4, uuid="01a1e051-53b2-4fd4-beaf-e8c46eaa504e", posted_at=(NOW - timedelta(days=40)).isoformat())
    provider = provider_with(tmp_path, [entered_long_ago, posted_long_ago_entered_now, no_date_new, no_entry_old_post])
    ads = run(provider)
    assert sorted(a["company"] for a in ads) == ["Company 2", "Company 3"]
    engine = provider.last_outcome.engine
    assert engine["outsideWindow"] == 2 and engine["uuidMoment"] == 2 and engine["postedAt"] == 0
    kept = {a["company"]: a for a in ads}
    assert kept["Company 2"]["datePosted"].startswith((NOW - timedelta(days=10)).date().isoformat()), "the posting date is kept as the ad's own date for its age"


# --- the age cap (owner decision 2026-12-02) --------------------------------------------------------------------------------


def test_an_ad_posted_longer_ago_than_the_cap_is_recorded_as_too_old_and_never_returned_and_an_ad_with_no_reliable_date_is_kept(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    new = row(1)
    old = row(2, posted_at=(NOW - timedelta(days=30)).isoformat())                  # entered the dataset just now, posted a month ago
    edge = row(3, posted_at=(NOW - timedelta(days=13)).isoformat())                 # inside the 14-day default
    undated = row(4, posted_at=None)
    garbage = row(5, posted_at="sometime in autumn")
    future = row(6, posted_at="2027-05-01T00:00:00+00:00")                           # a date in the future is not reliable: the ad is kept
    provider = provider_with(tmp_path, [new, old, edge, undated, garbage, future])
    staged = {}
    provider.stage = lambda jobs, **kw: staged.update(kept=jobs, **kw)
    ads = run(provider)
    assert sorted(a["company"] for a in ads) == ["Company 1", "Company 3", "Company 4", "Company 5", "Company 6"]
    assert [d["reason"] for d in staged["dropped"]] == ["too_old"] and staged["dropped"][0]["job"]["company"] == "Company 2", "recorded with the reason, not silently lost"
    engine = provider.last_outcome.engine
    assert engine["tooOld"] == 1 and engine["maxAgeDays"] == 14


def test_the_age_cap_is_a_setting_and_a_known_ad_is_still_left_alone(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, stapplyMaxAgeDays=3)
    known = StapplyProvider._canonical(row(1, posted_at=(NOW - timedelta(days=9)).isoformat()))
    write_ledger(tmp_path, {known["jobId"]: {"job": known}})
    provider = provider_with(tmp_path, [row(1, posted_at=(NOW - timedelta(days=9)).isoformat()), row(2, posted_at=(NOW - timedelta(days=5)).isoformat()), row(3)])
    ads = run(provider)
    assert [a["company"] for a in ads] == ["Company 3"]
    engine = provider.last_outcome.engine
    assert engine["knownInLedger"] == 1 and engine["tooOld"] == 1 and engine["maxAgeDays"] == 3


def test_the_run_record_says_how_fresh_the_dataset_is(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    provider = provider_with(tmp_path, [row(1)])
    run(provider)
    assert provider.last_outcome.engine["datasetNewest"] == NEWEST_ENTRY.isoformat()
    provider.newest = lambda *a, **k: None
    run(provider)
    assert provider.last_outcome.engine["datasetNewest"] is None and provider.last_outcome.status == "ok", "an unreadable freshness never fails the source"


# --- the same filters as every source --------------------------------------------------------------------------------------


def test_the_place_and_role_filters_apply_and_a_dropped_ad_is_recorded_not_lost(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    ok = row(1)
    wrong_role = row(2, title="Senior Sales Engineer", description="Quota carrying sales work.")
    wrong_place = row(3, location="Austin, United States", country_iso="US", workplace_type="onsite", is_remote=False)
    provider = provider_with(tmp_path, [ok, wrong_role, wrong_place])
    staged = {}
    provider.stage = lambda jobs, **kw: staged.update(kept=jobs, **kw)
    ads = run(provider, locations=("Europe",))
    assert [a["company"] for a in ads] == ["Company 1"]
    reasons = sorted(d.get("reason") or d.get("dropReason") or str(d) for d in staged["dropped"])
    assert len(staged["dropped"]) == 2 and staged["read"] == 3
    assert provider.last_outcome.engine["roleDropped"] == 1 and provider.last_outcome.engine["placeDropped"] == 1, reasons


def test_every_ad_returned_is_marked_as_the_stapply_provider(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    ad = run(provider_with(tmp_path, [row(1)]))[0]
    assert ad["provider"] == "stapply" and ad["source"] == "greenhouse" and ad["jobUrl"] == row(1)["url"]


# --- the window and the cap --------------------------------------------------------------------------------------------------


def test_a_complete_query_moves_the_window_and_a_capped_one_does_not(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, stapplyMaxRows=100)
    calls = []
    provider = provider_with(tmp_path, [row(i) for i in range(3)], calls)
    run(provider)
    assert provider.completed_searches and provider.last_outcome.status == "ok"
    assert calls[0]["cutoff"] == NOW - timedelta(hours=78), "no earlier complete run: the default window"
    capped = provider_with(tmp_path, [row(i) for i in range(100)])
    run(capped)
    assert capped.completed_searches == {}, "the window must not move past ads the row cap kept from being read"
    assert capped.last_outcome.status == "partial"


def test_the_window_is_the_time_since_the_last_complete_run_plus_the_overlap(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, windowOverlapHours=6)
    search_state.record(tmp_path, "stapply", {search_state.search_key("stapply", "all"): (NOW - timedelta(hours=20)).isoformat()})
    calls = []
    run(provider_with(tmp_path, [], calls))
    assert calls[0]["cutoff"] == NOW - timedelta(hours=26)


def test_a_failed_query_is_a_failed_source_with_a_fixed_code_and_returns_nothing(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    provider = provider_with(tmp_path, [])

    def broken(url, **kw):
        raise ConnectionError("https://secret.example/?token=abc")

    provider.query = broken
    assert run(provider) == []
    assert provider.last_outcome.status == "failed" and "token" not in provider.last_outcome.error


# --- descriptions ----------------------------------------------------------------------------------------------------------------


def test_an_ad_without_text_gets_a_bounded_attempt_at_its_own_page_and_the_rest_stay_empty(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path, stapplyMaxDescriptionFetches=2)
    rows = [row(i, description="") for i in range(1, 5)] + [row(9)]
    provider = provider_with(tmp_path, rows)
    asked = []

    class Page:
        def __init__(self, url):
            self.html = url

    provider.fetch_page = lambda url: asked.append(url) or Page(url)
    provider.read_ad = lambda html: {"fields": {"description": TEXT if html.endswith("/1") else ""}}
    ads = run(provider)
    assert len(asked) == 2, "the cap bounds the page reads; an ad that already has text is never read"
    by_company = {a["company"]: a for a in ads}
    assert by_company["Company 1"]["description"] == TEXT.strip()
    assert by_company["Company 2"]["description"] == "" and by_company["Company 4"]["description"] == "", "kept, retried by the ledger's retry rule"
    assert len(ads) == 5
    assert provider.last_outcome.engine["descriptions"]["fetched"] == 1


# --- the query itself, on a local Parquet file ------------------------------------------------------------------------------------


def test_an_ad_with_no_usable_moment_is_not_taken(monkeypatch, tmp_path):
    set_config(monkeypatch, tmp_path)
    provider = provider_with(tmp_path, [row(1, posted_at=None, uuid="not-a-uuid"), row(2)])
    assert [a["company"] for a in run(provider)] == ["Company 2"]
    assert provider.last_outcome.engine["noMoment"] == 1


def test_the_query_selects_by_title_scope_and_window(tmp_path):
    duckdb = pytest.importorskip("duckdb")
    path = tmp_path / "all.parquet"
    con = duckdb.connect()
    columns = list(row(0).keys())
    rows = [
        row(1, uuid=uuid7_at(NOW - timedelta(hours=2))),                                # in
        row(2, title="Senior Sales Engineer"),                                         # title not matched
        row(3, country_iso="US", is_remote=False, workplace_type="onsite"),            # outside the countries, not remote
        row(4, country_iso="US", is_remote=True, workplace_type="remote", uuid=uuid7_at(NOW - timedelta(hours=1))),  # remote anywhere
        row(5, posted_at=(NOW - timedelta(days=30)).isoformat()),                      # posted long ago, entered 10 h ago: new to us, taken
        row(6, posted_at=None),                                                         # undated, uuid inside the window: its moment is the uuid's
        row(8, posted_at=None, uuid=uuid7_at(NOW - timedelta(days=40))),               # undated, uuid before the window: left out
        row(9, posted_at="2027-03-01T00:00:00+00:00", uuid=uuid7_at(NOW - timedelta(days=40))),  # a posted_at in the future is not trusted: the old uuid decides
        row(10, posted_at=None, uuid="not-a-uuid"),                                    # no moment at all: not selected
        row(11, uuid=uuid7_at(NOW - timedelta(days=40))),                              # entered 40 days ago, posted 5 h ago: not new, left out
        row(12, uuid="01a1e051-53b2-4fd4-beaf-e8c46eaa504e"),                          # no version 7 uuid: the posting date (5 h ago) stands in
        row(7, title="Menadžer proizvoda – Product Manager", posted_at="2026-12-02"),  # an accent in the title, a date-only posted_at
    ]
    types = {"is_remote": "BOOLEAN", "salary_min": "DOUBLE", "salary_max": "DOUBLE"}  # as the dataset types them; the rest are strings
    con.execute(f"CREATE TABLE t ({', '.join(f'{c} {types.get(c, 'VARCHAR')}' for c in columns)})")
    for r in rows:
        con.execute(f"INSERT INTO t VALUES ({', '.join('?' for _ in columns)})", [r[c] for c in columns])
    con.execute(f"COPY t TO '{path}' (FORMAT parquet)")
    con.close()
    got = stapply_provider.run_query(
        str(path), pattern="product manager", countries=["DE"], remote=True, cutoff=NOW - timedelta(hours=72), max_rows=100,
        extension_dir=None, timeout_sec=60, now=NOW,
    )
    assert sorted(r["global_id"] for r in got) == ["greenhouse:1", "greenhouse:12", "greenhouse:4", "greenhouse:5", "greenhouse:6", "greenhouse:7"]
    without_remote = stapply_provider.run_query(
        str(path), pattern="product manager", countries=["DE"], remote=False, cutoff=NOW - timedelta(hours=72), max_rows=100,
        extension_dir=None, timeout_sec=60, now=NOW,
    )
    assert "greenhouse:4" not in {r["global_id"] for r in without_remote}
    capped = stapply_provider.run_query(
        str(path), pattern="product manager", countries=["DE"], remote=True, cutoff=NOW - timedelta(hours=72), max_rows=2,
        extension_dir=None, timeout_sec=60, now=NOW,
    )
    assert {r["global_id"] for r in capped} == {"greenhouse:1", "greenhouse:4"}, "newest first: a row cap keeps the newest ads, not the undated ones"


def test_a_posting_with_a_very_long_place_list_is_still_imported_and_keeps_its_id(monkeypatch, tmp_path):
    import importer
    set_config(monkeypatch, tmp_path)
    places = "; ".join(["Berlin, Germany"] + [f"Town {i}, Germany" for i in range(80)])
    [job] = run(provider_with(tmp_path, [row(1, location=places)]))
    assert importer.validate_ad(job, "stapply") == [], "an ad the importer refuses would be offered again by every run and never be seen"
    assert places.startswith(job["location"]) and job["location"].startswith("Berlin, Germany")
    assert job["jobId"] == StapplyProvider._canonical(row(1, location=places))["jobId"]
