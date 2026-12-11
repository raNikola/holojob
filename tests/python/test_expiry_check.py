"""The expiry check closes an ad ONLY on a positive gone signal (owner brief 2026-12-11). Every other answer leaves it open: an error, a timeout, a 403, a 429
(which also stops the source for the run), a redirect to something else, a missing page text. The HTTP layer is mocked; nothing reaches the network."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "job_discovery"))
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
sys.path.insert(0, str(ROOT / "python" / "job_import"))

import expiry_check  # noqa: E402
import safe_fetch  # noqa: E402

NOW = datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc)
SETTINGS = {"enabled": True, "maxPerRun": 50, "recheckDays": 3, "delaySeconds": 1}


def ad(job_id, provider="workable", host="jobs.workable.com", **extra):
    return {"provider": provider, "job": {"jobId": job_id, "jobUrl": f"https://{host}/view/{job_id}"}, "firstSeen": "2026-12-01", "lastSeen": "2026-12-10", "closedAt": None, **extra}


def refused(code, status=None):
    def fetch(url):
        raise safe_fetch.FetchRefused(code, "x", status)
    return fetch


def page(url_of=lambda url: url):
    return lambda url: safe_fetch.Page(url_of(url), "<html>a posting</html>")


def check(entries, fetch, window=("a",), protected=(), settings=SETTINGS, sleeps=None):
    return expiry_check.run(entries, list(protected), list(window), settings, fetch=fetch, sleep=(sleeps.append if sleeps is not None else (lambda s: None)), now=NOW)


def test_410_is_the_one_signal_that_closes():
    entries = {"a": ad("a")}
    out = check(entries, refused("http_error", 410))
    assert entries["a"]["closedAt"] and entries["a"]["closedReason"] == "expired at source"
    assert out["closed"] == 1 and out["bySource"]["workable"]["closed"] == 1 and out["closedIds"] == ["a"]


def test_a_live_page_is_checked_and_stays_open():
    entries = {"a": ad("a")}
    out = check(entries, page())
    assert entries["a"]["closedAt"] is None and entries["a"]["expiryCheckedAt"] and out["closed"] == 0 and out["checked"] == 1


@pytest.mark.parametrize("fetch", [
    refused("http_error", 403), refused("http_error", 404), refused("http_error", 500), refused("http_error", 503), refused("login_wall"), refused("not_html", 200),
    refused("redirects"), refused("blocked_host"), refused("bad_url"), refused("too_large"),
], ids=lambda f: "unclear")
def test_nothing_unclear_ever_closes(fetch):
    entries = {"a": ad("a")}
    out = check(entries, fetch)
    assert entries["a"]["closedAt"] is None and "closedReason" not in entries["a"] and out["closed"] == 0 and out["unclear"] == 1


@pytest.mark.parametrize("code", ["timeout", "unreachable"])
def test_timeout_and_unreachable_never_close(code):
    entries = {"a": ad("a")}
    out = check(entries, refused(code))
    assert entries["a"]["closedAt"] is None and out["closed"] == 0 and out["errors"] == 1


def test_any_exception_from_the_fetcher_never_closes():
    def boom(url):
        raise RuntimeError("anything")
    entries = {"a": ad("a")}
    out = check(entries, boom)
    assert entries["a"]["closedAt"] is None and out["closed"] == 0 and out["errors"] == 1


def test_a_redirect_to_another_page_is_unclear_not_gone():
    entries = {"a": ad("a")}
    out = check(entries, page(lambda url: "https://jobs.workable.com/company/some-board"))
    assert entries["a"]["closedAt"] is None and out["closed"] == 0 and out["unclear"] == 1


def test_429_stops_the_source_for_the_run_and_closes_nothing():
    entries = {k: ad(k) for k in "abc"}
    calls = []

    def fetch(url):
        calls.append(url)
        raise safe_fetch.FetchRefused("http_error", "x", 429)
    out = check(entries, fetch, window=("a", "b", "c"))
    assert len(calls) == 1, "no second request to a source that answered 429"
    assert out["closed"] == 0 and all(e["closedAt"] is None for e in entries.values())
    assert out["bySource"]["workable"]["stopped"] is True and out["skipped"][expiry_check.SKIP_RATE] == 3
    assert "expiryCheckedAt" not in entries["a"], "a rate-limited ad is asked again next run"


def test_a_bot_check_counts_as_a_rate_limit():
    entries = {k: ad(k) for k in "ab"}
    calls = []

    def fetch(url):
        calls.append(url)
        raise safe_fetch.FetchRefused("bot_check", "x", 403)
    check(entries, fetch, window=("a", "b"))
    assert len(calls) == 1 and entries["a"]["closedAt"] is None


def test_a_gone_answer_before_a_429_still_closes_only_that_ad():
    entries = {k: ad(k) for k in "abc"}
    answers = iter([410, 429, 410])

    def fetch(url):
        raise safe_fetch.FetchRefused("http_error", "x", next(answers))
    check(entries, fetch, window=("a", "b", "c"))
    assert entries["a"]["closedAt"] and entries["b"]["closedAt"] is None and entries["c"]["closedAt"] is None


def test_the_cap_and_the_interval_and_the_delay():
    entries = {k: ad(k) for k in "abc"}
    entries["c"]["expiryCheckedAt"] = (NOW - timedelta(days=1)).isoformat()
    sleeps = []
    out = check(entries, page(), window=("a", "b", "c"), settings={**SETTINGS, "maxPerRun": 1}, sleeps=sleeps)
    assert out["checked"] == 1 and out["skipped"][expiry_check.SKIP_CAP] == 1 and out["skipped"][expiry_check.SKIP_RECENT] == 1
    assert sleeps == [], "no wait before the first request"
    out = check({k: ad(k) for k in "ab"}, page(), window=("a", "b"), sleeps=sleeps)
    assert sleeps == [1] and out["checked"] == 2
    old = {"a": ad("a", expiryCheckedAt=(NOW - timedelta(days=4)).isoformat())}
    assert check(old, page())["checked"] == 1, "past the interval it is asked again"


def test_ats_boards_and_unsupported_sources_are_never_asked():
    entries = {"g": ad("g", "greenhouse", "boards.greenhouse.io"), "l": ad("l", "jobspy", "www.linkedin.com"), "s": ad("s", "stapply", "builtin.com"), "w": ad("w", "workable", "apply.workable.com")}
    calls = []
    out = check(entries, lambda url: calls.append(url) or safe_fetch.Page(url, ""), window=("g", "l", "s", "w"))
    assert calls == [] and out["checked"] == 0 and all(e["closedAt"] is None for e in entries.values())


def test_a_closed_ad_and_a_hand_entered_ad_are_left_alone():
    entries = {"a": ad("a", closedAt="2026-12-01T00:00:00+00:00")}
    assert check(entries, refused("http_error", 410), window=("a", "missing"))["checked"] == 0


def test_a_saved_or_keep_ad_that_could_not_be_checked_is_named_with_its_reason():
    entries = {"p": ad("p"), "q": ad("q"), "r": ad("r", "jobspy", "www.linkedin.com")}
    titles = {"p": {"title": "PM", "company": "Acme"}, "q": {"title": "PM 2", "company": "Beta"}}
    out = expiry_check.run(entries, ["p", "q", "r"], [], {**SETTINGS, "maxPerRun": 1}, fetch=refused("http_error", 403), sleep=lambda s: None, now=NOW, titles=titles)
    reasons = {x["jobId"]: x["reason"] for x in out["protectedLeft"]}
    assert reasons == {"p": expiry_check.LEFT_UNCLEAR, "q": expiry_check.SKIP_CAP}
    assert out["expected"] == {expiry_check.SKIP_UNSUPPORTED: 1}


def test_the_window_feeds_the_candidates_and_applied_ads_are_not_checked():
    active = [{"id": "w1"}, {"id": "w2"}, {"id": "s", "ownerProtected": True}, {"id": "ap", "ownerProtected": True, "applied": True}, {"id": "cl", "closed": True}]
    rows = {i: {"jobId": i, "jobopsScore": 90 - n, "qualification": "matched", "matchPercent": 80} for n, i in enumerate(["w1", "w2", "cl", "s", "ap"])}
    protected, window = expiry_check.candidate_ids(active, rows, target=1, line=70, cuts=(90, 65))
    assert protected == ["s"] and window == ["w1"]


def test_a_skipped_saved_ad_reaches_the_protected_ads_block_of_the_run():
    import protected_audit
    expiry = {"protectedLeft": [{"jobId": "p", "title": "PM", "company": "Acme", "reason": expiry_check.SKIP_CAP}], "expected": {expiry_check.SKIP_UNSUPPORTED: 2}}
    block = protected_audit.add_expiry({"checked": 3, "left": [{"jobId": "p", "title": "PM", "company": "Acme", "items": [{"step": "reading", "reason": "no_text"}]}], "more": 0}, expiry)
    assert block["left"][0]["items"] == [{"step": "reading", "reason": "no_text"}, {"step": "expiry", "reason": "expiry_cap"}]
    assert block["expected"] == {"expiry_unsupported": 2}
    assert protected_audit.add_expiry({"unavailable": True}, expiry) == {"unavailable": True}


def test_settings_defaults_bounds_and_a_damaged_value():
    import source_settings
    assert source_settings.expiry_check(None) == {"enabled": True, "maxPerRun": 60, "recheckDays": 3, "delaySeconds": 3}
    assert source_settings.expiry_check({"expiryCheck": {"maxPerRun": 99999, "recheckDays": "x", "delaySeconds": 5, "enabled": "no"}}) == {"enabled": True, "maxPerRun": 60, "recheckDays": 3, "delaySeconds": 5}
    assert source_settings.expiry_errors({"maxPerRun": 501}) and source_settings.expiry_errors({"delaySeconds": 0}) and source_settings.expiry_errors({"bogus": 1})
    assert source_settings.expiry_errors({"enabled": False, "maxPerRun": 0}) == []


def test_the_ledger_says_why_it_closed():
    import job_history
    entry = {"job": {"jobId": "a"}, "firstSeen": "2026-12-01T00:00:00+00:00", "lastSeen": "2026-12-10T00:00:00+00:00", "closedAt": "2026-12-11T00:00:00+00:00", "closedReason": "expired at source"}
    row = job_history._annotate(entry["job"], entry, now=NOW, closed=True)
    assert row["isClosed"] is True and row["closedReason"] == "expired at source" and "closedAfterChecks" not in row
