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
    entries = {"g": ad("g", "greenhouse", "boards.greenhouse.io"), "l": ad("l", "jobspy", "www.linkedin.com"), "s": ad("s", "stapply", "www.careers-page.com"), "w": ad("w", "workable", "apply.workable.com")}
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


# ---- Stapply ads (owner brief 2026-12-14): the real fetcher and the real rules, only the socket is faked ----------------------------------------------------
import socket  # noqa: E402

LEVER = "https://jobs.lever.co/acme/43a237c2-378c-46c8-ae92-d833341db792"
BUILTIN = "https://builtin.com/job/product-manager/12829776"
LIVE_BUILTIN = "<html><body><h1>Product Manager</h1><p>Apply now</p></body></html>"
GONE_BUILTIN = "<html><body><h1>Product Manager</h1><span>Sorry, this job was removed at 10:08 p.m. (UTC) on Thursday, Dec 03, 2026</span></body></html>"


def wire(answers):
    """A fetch over the real `safe_fetch.fetch_page`; `answers` maps a request target to (status, headers, body) or an exception to raise. Nothing reaches the network."""
    def request(scheme, host, ips, port, target, deadline, max_bytes):
        answer = answers[f"{host}{target}"]
        if isinstance(answer, Exception):
            raise answer
        return answer
    resolver = lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]  # noqa: E731
    return lambda url: safe_fetch.fetch_page(url, resolver=resolver, request=request)


def html(body, status=200):
    return (status, {"content-type": "text/html; charset=utf-8"}, body.encode())


def stapply_ad(job_id, url, **extra):
    return {"provider": "stapply", "job": {"jobId": job_id, "jobUrl": url}, "firstSeen": "2026-12-01", "lastSeen": "2026-12-01", "closedAt": None, **extra}


def stapply_check(url, answers, **extra):
    entries = {"a": stapply_ad("a", url, **extra)}
    out = check(entries, wire({url.split("://")[1]: answers}))
    return entries["a"], out


def test_a_lever_posting_that_answers_404_on_its_own_address_closes_and_a_live_one_does_not():
    gone, out = stapply_check(LEVER, html("<html>Sorry</html>", 404))
    assert gone["closedAt"] and gone["closedReason"] == "expired at source" and out["bySource"]["stapply-lever"]["closed"] == 1
    live, out = stapply_check(LEVER, html("<html>a posting</html>"))
    assert live["closedAt"] is None and out["bySource"]["stapply-lever"] == {"checked": 1, "closed": 0, "unclear": 0, "errors": 0, "stopped": False}


@pytest.mark.parametrize("answer", [
    html("x", 403), html("x", 500), html("x", 502), html("x", 503), html("x", 410), html("x", 401),
    (301, {"location": "https://jobs.lever.co/acme"}, b""),  # a redirect to the company page
    (302, {"location": "https://www.lever.co/"}, b""),  # a redirect to a generic page
    html(""),  # a 200 with no text
    (200, {"content-type": "application/json"}, b"{}"),  # not a page
    socket.timeout("slow"), ConnectionResetError("reset"),
], ids=lambda a: "lever-unclear")
def test_a_lever_answer_that_is_not_a_plain_404_never_closes(answer):
    entry, out = stapply_check(LEVER, answer)
    assert entry["closedAt"] is None and out["closed"] == 0


def test_a_lever_404_after_a_redirect_or_on_an_address_of_another_shape_is_not_gone():
    url = "https://jobs.lever.co/acme/43a237c2-378c-46c8-ae92-d833341db792"
    entries = {"a": stapply_ad("a", url)}
    out = check(entries, wire({"jobs.lever.co/acme/43a237c2-378c-46c8-ae92-d833341db792": (301, {"location": "https://jobs.lever.co/acme-new/43a237c2-378c-46c8-ae92-d833341db792"}, b""),
                               "jobs.lever.co/acme-new/43a237c2-378c-46c8-ae92-d833341db792": html("x", 404)}))
    assert entries["a"]["closedAt"] is None and out["unclear"] == 1, "the 404 came from another address"
    odd = "https://jobs.lever.co/acme/not-a-posting-id"
    entry, _ = stapply_check(odd, html("x", 404))
    assert entry["closedAt"] is None


def test_a_builtin_page_with_the_removed_banner_closes_and_one_without_it_does_not():
    gone, out = stapply_check(BUILTIN, html(GONE_BUILTIN))
    assert gone["closedAt"] and out["bySource"]["stapply-builtin"]["closed"] == 1
    live, _ = stapply_check(BUILTIN, html(LIVE_BUILTIN))
    assert live["closedAt"] is None and live["expiryCheckedAt"]


@pytest.mark.parametrize("answer", [
    html(GONE_BUILTIN, 404), html(GONE_BUILTIN, 403), html(GONE_BUILTIN, 500),  # an error page is never read for text
    (301, {"location": "https://builtin.com/jobs"}, b""),  # a redirect to a list page
    html(""), html("   "),  # empty text
    html("<html>Sorry, this job was removed</html>"),  # the words without the banner's time
    socket.timeout("slow"),
], ids=lambda a: "builtin-unclear")
def test_a_builtin_answer_that_is_not_the_banner_on_its_own_page_never_closes(answer):
    entry, out = stapply_check(BUILTIN, answer)
    assert entry["closedAt"] is None and out["closed"] == 0


def test_a_builtin_banner_on_a_page_it_was_redirected_to_is_not_gone():
    entries = {"a": stapply_ad("a", BUILTIN)}
    out = check(entries, wire({"builtin.com/job/product-manager/12829776": (302, {"location": "https://builtin.com/job/other/1"}, b""), "builtin.com/job/other/1": html(GONE_BUILTIN)}))
    assert entries["a"]["closedAt"] is None and out["unclear"] == 1


@pytest.mark.parametrize("status,headers", [(429, {}), (403, {"cf-mitigated": "challenge"})], ids=["429", "bot-check"])
def test_a_429_or_a_bot_check_stops_that_stapply_host_only(status, headers):
    other = "https://builtin.com/job/product-manager/12829776"
    entries = {"a": stapply_ad("a", LEVER), "b": stapply_ad("b", "https://jobs.lever.co/acme/b01aa2c5-6cf5-4b91-a406-62f6fd04cd9c"), "c": stapply_ad("c", other)}
    answers = {"jobs.lever.co/acme/43a237c2-378c-46c8-ae92-d833341db792": (status, headers, b""), "builtin.com/job/product-manager/12829776": html(GONE_BUILTIN)}
    out = check(entries, wire(answers), window=("a", "b", "c"))
    assert entries["a"]["closedAt"] is None and entries["b"]["closedAt"] is None, "Lever was asked once and then left alone"
    assert out["bySource"]["stapply-lever"]["stopped"] and out["skipped"][expiry_check.SKIP_RATE] == 2, "the ad that got the 429 and the one never asked"
    assert entries["c"]["closedAt"], "a 429 from Lever says nothing about builtin.com"


def test_other_stapply_hosts_are_never_asked():
    urls = ["https://job-boards.greenhouse.io/affinidi/jobs/8223186003", "https://jobs.ashbyhq.com/apify/ecee61ce-2a26-4987-9edc-4d047a9e9868", "https://europa.eu/eures/portal/jv-se/jv-details/x"]
    entries = {str(n): stapply_ad(str(n), u) for n, u in enumerate(urls)}
    calls = []
    out = check(entries, lambda url: calls.append(url) or safe_fetch.Page(url, "x"), window=tuple(entries))
    assert calls == [] and out["checked"] == 0 and out["skipped"][expiry_check.SKIP_UNSUPPORTED] == 3


def test_a_saved_or_keep_stapply_ad_found_gone_keeps_its_history_and_shows_the_closed_mark_in_the_list_the_route_serves():
    import all_ads
    saved = stapply_ad("s1", LEVER, llmFacts={"workMode": "remote"}, roleKey="r1", seenUnder="k", lastRunId="r1")
    saved["job"].update(title="Product Manager", company="Acme", provider="stapply", site="lever", location="Remote")
    entries = {"s1": saved}
    before = {k: v for k, v in saved.items() if k not in ("closedAt", "closedReason", "expiryCheckedAt")}
    out = check(entries, wire({LEVER.split("://")[1]: html("x", 404)}), window=(), protected=("s1",))
    assert out["closedIds"] == ["s1"] and out["protectedLeft"] == []
    assert {k: v for k, v in saved.items() if k not in ("closedAt", "closedReason", "expiryCheckedAt")} == before, "the ad's own history is untouched"
    ledger = {"jobs": entries, "lastImport": {"runId": "r2", "meta": {"providers": ["stapply"]}}}
    row = next(r for r in all_ads.build(ledger, None)["rows"] if r["jobId"] == "s1")
    assert row["class"] == "closed" and row["reason"].startswith("Expired at source on ") and row["closedAt"]
