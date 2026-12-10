"""The six ATS platforms of phase 2 (owner brief 2026-12-10): link recognition, the vendor quirks (BambooHR / Personio redirects, Pinpoint's demo board), the posting shapes
and the provider's skip / failure behaviour. No network: every answer is a fake."""

import pytest

import ats_boards
import board_harvest
import watchlist as wl
from providers import board_provider
from providers.board_provider import BamboohrProvider, BoardProvider, PersonioProvider, RecruiteeProvider


class Reply:
    def __init__(self, status=200, body=None, text=""):
        self.status_code, self._body, self.text = status, body, text

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body

    def raise_for_status(self):
        if self.status_code >= 400:
            err = RuntimeError(f"HTTP {self.status_code}")
            err.response = self
            raise err


PERSONIO = """<?xml version="1.0"?><workzag-jobs><position><id>7</id><subcompany>Acme GmbH</subcompany><office>Berlin</office><department>Product</department>
<name>Senior Product Manager</name><jobDescriptions><jobDescription><name>Your role</name><value><![CDATA[<p>Own the roadmap.</p>]]></value></jobDescription>
<jobDescription><name>CONTACT_PERSON</name><value><![CDATA[<p>Mail me</p>]]></value></jobDescription></jobDescriptions><employmentType>permanent</employmentType>
<createdAt>2026-12-01T10:00:00+00:00</createdAt></position></workzag-jobs>"""
TEAMTAILOR = """<?xml version="1.0"?><rss xmlns:tt="https://teamtailor.com/locations" version="2.0"><channel><title>Acme</title><item><title>Product Lead</title>
<link>https://acme.teamtailor.com/jobs/123-product-lead</link><guid>x</guid><pubDate>Tue, 01 Dec 2026 09:00:00 +0000</pubDate><description><![CDATA[<p>Lead the team</p>]]></description>
<remoteStatus>fully</remoteStatus><tt:department>Product</tt:department><tt:locations><tt:location><tt:city>Stockholm</tt:city><tt:country>Sweden</tt:country></tt:location></tt:locations></item></channel></rss>"""


def test_links_of_the_six_platforms_are_recognised_and_vendor_pages_are_not():
    assert ats_boards.board_from_url("https://acme.recruitee.com/o/pm") == ("recruitee", "acme")
    assert ats_boards.board_from_url("https://acme.breezy.hr/p/abc-pm") == ("breezy", "acme")
    assert ats_boards.board_from_url("https://acme.bamboohr.com/careers/12") == ("bamboohr", "acme")
    assert ats_boards.board_from_url("https://acme.pinpointhq.com/") == ("pinpoint", "acme")
    assert ats_boards.board_from_url("https://acme.jobs.personio.de/job/7") == ("personio", "acme")
    assert ats_boards.board_from_url("https://acme.teamtailor.com/jobs") == ("teamtailor", "acme")
    assert ats_boards.board_from_url("https://www.recruitee.com/pricing") is None  # the vendor's own page
    assert ats_boards.board_from_url("https://acme.bamboohr.com/") is None  # BambooHR's root is its marketing site
    assert ats_boards.board_from_url("https://acme.com/careers") is None
    assert ats_boards.board_from_url("javascript:alert(1)") is None


def test_pinpoint_demo_board_is_never_a_companys_board():
    demo = {"data": [{"title": "Head of DEI – UK"}, {"title": "Marketing Manager"}, {"title": "Customer Service Rep"}]}
    assert board_harvest.probe("pinpoint", "bolt", lambda url: Reply(200, demo)) == ("demo", 0)
    real = {"data": [{"title": "Head of DEI – UK"}, {"title": "Marketing Manager"}, {"title": "Customer Service Rep"}, {"title": "Product Manager"}]}
    assert board_harvest.probe("pinpoint", "acme", lambda url: Reply(200, real)) == ("ok", 4)
    assert board_harvest.probe("pinpoint", "empty", lambda url: Reply(200, {"data": []})) == ("ok", 0)


def test_a_redirect_is_a_dead_slug_on_bamboohr_and_personio_and_the_request_does_not_follow_it():
    seen = []

    def get(url, **kwargs):
        seen.append(kwargs)
        return Reply(302)

    assert board_harvest.probe("bamboohr", "nobody", get) == ("slug_gone", 0)
    assert board_harvest.probe("personio", "nobody", get) == ("slug_gone", 0)
    assert seen == [{"allow_redirects": False}, {"allow_redirects": False}]
    assert board_harvest.probe("breezy", "x", lambda url: Reply(302)) == ("unknown", 0)  # elsewhere a redirect is not read as "no board"


def test_each_platform_answer_is_read_by_its_own_shape():
    assert board_harvest.probe("recruitee", "a", lambda u: Reply(200, {"offers": [{}, {}]})) == ("ok", 2)
    assert board_harvest.probe("breezy", "a", lambda u: Reply(200, [{}])) == ("ok", 1)
    assert board_harvest.probe("bamboohr", "a", lambda u, **k: Reply(200, {"result": [{}, {}, {}]})) == ("ok", 3)
    assert board_harvest.probe("personio", "a", lambda u, **k: Reply(200, text=PERSONIO)) == ("ok", 1)
    assert board_harvest.probe("teamtailor", "a", lambda u: Reply(200, text=TEAMTAILOR)) == ("ok", 1)
    assert board_harvest.probe("personio", "a", lambda u, **k: Reply(200, text="<html>marketing</html>"))[0] == "bad_payload"
    assert board_harvest.probe("recruitee", "a", lambda u: Reply(200, [1]))[0] == "bad_payload"


def test_postings_are_normalised():
    personio = ats_boards.normalize("personio", ats_boards.postings_of("personio", Reply(text=PERSONIO))[0], "acme")
    assert personio["title"] == "Senior Product Manager" and personio["url"] == "https://acme.jobs.personio.de/job/7?language=en"
    assert "Own the roadmap." in personio["description"] and "Mail me" not in personio["description"] and personio["company"] == "Acme GmbH"
    team = ats_boards.normalize("teamtailor", ats_boards.postings_of("teamtailor", Reply(text=TEAMTAILOR))[0], "acme")
    assert team["id"] == "123" and team["is_remote"] and team["location"] == "Remote · Stockholm, Sweden" and team["date_posted"].startswith("2026-12-01")
    offer = {"id": 5, "title": "PM", "careers_url": "https://acme.recruitee.com/o/pm", "location": "Belgrade", "remote": True, "published_at": "2026-12-02 08:00:00 UTC",
             "description": "<p>Hi</p>", "salary": {"min": "3000", "max": 4000, "currency": "eur", "period": "month"}}
    rec = ats_boards.normalize("recruitee", offer, "acme")
    assert rec["location"] == "Remote · Belgrade" and rec["salary"] == "3000 - 4000 monthly EUR" and rec["date_posted"] == "2026-12-02T08:00:00Z"
    assert ats_boards.normalize("recruitee", {"id": 1, "title": "x", "status": "draft"}, "a") is None
    assert ats_boards.normalize("breezy", {"id": "z", "name": ""}, "a") is None


def test_a_platform_with_no_watched_company_is_skipped_not_empty_or_failed():
    provider = RecruiteeProvider()
    assert provider.fetch_jobs(["product"], ["Serbia"], [], "Serbia") == []
    out = provider.last_outcome
    assert out.status == "skipped" and "recruitee" in out.skip_reason and not out.warnings


def watch(platform, slug, name):
    wl.add(name)
    data = wl.read()
    data["companies"][wl.company_key(name)]["boards"] = [{"platform": platform, "slug": slug, "postings": 1, "verifiedAt": "2026-12-01T00:00:00+00:00", "nameMatch": None}]
    wl._write(data)


def test_a_watched_board_is_read_and_its_company_is_the_watched_name(monkeypatch):
    watch("recruitee", "acme", "Acme Labs")
    offer = {"id": 5, "title": "Product Manager", "careers_url": "https://acme.recruitee.com/o/pm", "location": "Remote", "remote": True, "description": "<p>Own it</p>"}
    monkeypatch.setattr(board_provider.requests, "get", lambda url, **kw: Reply(200, {"offers": [offer]}))
    provider = RecruiteeProvider()
    jobs = provider.fetch_jobs(["product"], ["Remote"], ["remote"], "Serbia")
    assert [j["company"] for j in jobs] == ["Acme Labs"] and jobs[0]["provider"] == "recruitee" and jobs[0]["source"] == "acme"
    out = provider.last_outcome
    assert (out.status, out.read, out.kept) == ("ok", 1, 1) and out.boards_read[0]["complete"] is True  # the whole listing was read: two such misses close an ad
    assert out.watched == {"boards": 1, "failed": 0, "read": 1, "kept": 1}


def test_a_dead_personio_slug_fails_with_a_fixed_not_found_reason(monkeypatch):
    watch("personio", "gone", "Gone GmbH")
    monkeypatch.setattr(board_provider.requests, "get", lambda url, **kw: Reply(307))
    provider = PersonioProvider()
    assert provider.fetch_jobs(["product"], ["Serbia"], [], "Serbia") == []
    out = provider.last_outcome
    assert out.status == "failed" and out.boards_failed == ["gone"] and "board_not_found (HTTP 404)" in out.error


def test_bamboohr_reads_a_posting_text_with_one_request_and_leaves_the_rest_waiting(monkeypatch):
    watch("bamboohr", "acme", "Acme")
    monkeypatch.setattr(board_provider, "DETAIL_PAUSE_SEC", 0)
    monkeypatch.setattr(board_provider, "MAX_DETAILS_PER_BOARD", 1)
    rows = [{"id": 1, "jobOpeningName": "Product Manager", "isRemote": True}, {"id": 2, "jobOpeningName": "Designer"}]

    def get(url, **kw):
        assert kw.get("allow_redirects") is False
        if url.endswith("/careers/list"):
            return Reply(200, {"result": rows})
        return Reply(200, {"result": {"jobOpening": {"description": "<p>Roadmap</p>", "datePosted": "2026-12-03"}}})

    monkeypatch.setattr(board_provider.requests, "get", get)
    provider = BamboohrProvider()
    jobs = provider.fetch_jobs(["product", "designer"], ["Remote"], ["remote"], "Serbia")
    assert [j["title"] for j in jobs] == ["Product Manager"] and "Roadmap" in jobs[0]["description"]
    assert any("wait for their text" in w for w in provider.last_outcome.warnings)


def test_new_platforms_close_ads_like_ashby_greenhouse_and_lever():
    import job_history

    assert set(ats_boards.NEW_PLATFORMS) <= job_history.CLOSURE_PROVIDERS
    assert {"greenhouse", "lever", "ashby"} <= job_history.CLOSURE_PROVIDERS
    assert issubclass(RecruiteeProvider, BoardProvider)
