"""Phase 5 aggregator feeds: pure parsers on small fixtures, the shipped-off invariant, and a provider run with the network replaced. No network."""

import aggregator_feeds as af
import source_settings
from providers.feed_provider import FEED_PROVIDERS
from source_definitions import PROVIDER_GROUPS, SOURCE_DEFINITIONS

NAMES = set(af.FEEDS) | {"remoteok", "wwr"}  # the two older aggregators sit under the same switches


def test_every_feed_is_a_registered_opt_in_source_in_no_group():
    assert set(af.FEEDS) == set(FEED_PROVIDERS)
    for name in NAMES:
        assert SOURCE_DEFINITIONS[name].opt_in is True
        assert not any(name in members for members in PROVIDER_GROUPS.values())  # a standard run never reads one


def test_nothing_is_switched_on_without_the_owner():
    data = source_settings.empty()
    assert not any(source_settings.is_enabled(name, data) for name in NAMES)


def test_json_feeds_map_to_rows_and_drop_rows_with_no_title():
    remotive = af.parse_remotive({"jobs": [{"id": 1, "title": "Product Manager", "company_name": "Acme", "url": "https://r/1", "candidate_required_location": "Europe", "description": "<p>Hi &amp; bye</p>"}, {"id": 2, "title": ""}]})
    assert [r["title"] for r in remotive] == ["Product Manager"] and remotive[0]["location"] == "Remote · Europe" and remotive[0]["description"] == "Hi & bye"
    nomads = af.parse_workingnomads([{"url": "https://www.workingnomads.com/job/go/77/", "title": "PM", "company_name": "", "tags": "a,b"}])
    assert nomads[0]["id"] == "77" and nomads[0]["company"] == "Unknown"  # a feed with no employer: the placeholder a mute never matches
    solid = af.parse_solidjobs({"jobs": [{"jobOfferKey": "k", "title": "PM", "url": "https://s/k", "company": "Polska", "locations": ["Warszawa"], "isRemote": True, "salary": {"from": 1000, "to": 2000, "currency": "PLN"}}]})
    assert solid[0]["remote"] and "PLN" in solid[0]["salary"]
    tech = af.parse_jobtech({"hits": [{"id": 5, "headline": "Produktchef", "webpage_url": "https://j/5", "employer": {"name": "Volvo"}, "workplace_address": {"municipality": "Göteborg", "country": "Sverige"}, "description": {"text": "Text"}}]})
    assert tech[0]["company"] == "Volvo" and tech[0]["location"] == "Göteborg, Sverige"
    assert af.parse_himalayas({"jobs": [{"title": "PM", "companyName": "H", "guid": "g", "applicationLink": "https://h/g", "pubDate": 1765000000}]})[0]["date"].startswith("2025-12")
    assert af.parse_fourdayweek({"data": [{"id": "i", "title": "PM", "url": "https://f/i", "company": {"name": "F"}, "work_arrangement": "remote", "locations": []}]})[0]["remote"]
    assert af.parse_remotive("garbage") == [] and af.parse_jobtech(None) == []  # an unexpected answer is an empty read, never a crash here (the provider checks the status)


JOBICY = """<?xml version="1.0"?><rss xmlns:job_listing="https://jobicy.com"><channel><item><title>Product Lead</title><link>https://jobicy.com/j/1</link><guid>g1</guid>
<job_listing:company>ManTech</job_listing:company><job_listing:location>USA</job_listing:location><description>&lt;p&gt;Text&lt;/p&gt;</description><pubDate>Mon, 01 Dec 2026 10:00:00 +0000</pubDate></item></channel></rss>"""
DOU = """<?xml version="1.0"?><rss><channel><item><title>PHP Team Lead в Stape, Inc, $5000, Київ, віддалено</title><link>https://jobs.dou.ua/companies/stape/vacancies/123456/</link></item></channel></rss>"""
LANDING = """<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://landing.jobs/at/acme/pm-1</id><title>PM</title>
<link rel="alternate" href="https://landing.jobs/at/acme/pm-1?utm_source=rss"/><content type="html"><![CDATA[<div class="offer-info">At Acme (Permanent), in Lisbon, Portugal<br />Remote policy: Full remote</div><p>Text</p>]]></content></entry></feed>"""


def test_rss_feeds_map_namespaced_fields():
    jobicy = af.parse_jobicy(JOBICY)
    assert jobicy[0]["company"] == "ManTech" and jobicy[0]["location"] == "Remote · USA" and jobicy[0]["description"] == "Text"
    dou = af.parse_dou(DOU)[0]
    assert dou["title"] == "PHP Team Lead" and dou["company"] == "Stape, Inc" and dou["salary"] == "$5000" and dou["remote"] and dou["id"] == "123456"
    landing = af.parse_landingjobs(LANDING)[0]
    # live 2026-12-10: the feed uses an undeclared `lj:` prefix and names the employer only in the offer-info block of the content
    assert landing["company"] == "Acme" and landing["remote"] and "Lisbon" in landing["location"] and landing["id"] == "acme/pm-1" and "utm_source" not in landing["url"]
    undeclared = "<feed xmlns=\"http://www.w3.org/2005/Atom\"><entry><title>PM</title><link href=\"https://l/at/a/b\"/><lj:remote_policy>Full remote</lj:remote_policy></entry></feed>"
    assert af.parse_landingjobs(undeclared)[0]["remote"]  # a prefix the feed never declares does not make it unreadable
    dev = af.parse_devitjobs("<rss><channel><item><title><![CDATA[Test Engineer @ Ministerie van Defensie [€46.956 - 74.928]]]></title><link>https://d/1</link></item></channel></rss>", "devitjobs.nl")[0]
    assert (dev["title"], dev["company"], dev["salary"], dev["location"]) == ("Test Engineer", "Ministerie van Defensie", "€46.956 - 74.928", "Netherlands")  # live format 2026-12-10
    assert af.parse_djinni("<rss><channel><item><title>Product Manager at Acme</title><link>https://dj/1</link></item></channel></rss>")[0]["company"] == "Acme"
    try:
        af.parse_jobicy("<html>no feed")
    except ValueError:
        pass
    else:
        raise AssertionError("a non-feed answer must be an error, not an empty read")


def test_a_feed_provider_reports_a_failed_read_as_failed_and_a_good_one_as_read(monkeypatch):
    monkeypatch.setitem(af.FEEDS, "remotive", lambda: (_ for _ in ()).throw(ConnectionError("boom secret")))
    provider = FEED_PROVIDERS["remotive"]()
    assert provider.fetch_jobs(["product manager"], [""], [], "") == []
    assert provider.last_outcome.status == "failed" and "secret" not in str(provider.last_outcome.error)
    rows = af.parse_remotive({"jobs": [{"id": 1, "title": "Product Manager", "company_name": "Acme", "url": "https://r/1"}]})
    monkeypatch.setitem(af.FEEDS, "remotive", lambda: rows)
    good = FEED_PROVIDERS["remotive"]()
    good.fetch_jobs(["product manager"], [""], ["remote"], "")
    assert good.last_outcome.read == 1
