"""Harvested ATS boards: a slug is taken only from a real board URL, added only after the live API answered, merged after the
curated boards at run time, and the coverage check never writes an application's own text."""

import importlib.util
import json
import stat
import sys
from pathlib import Path

import board_harvest as bh
from providers.ashby_provider import AshbyProvider
from providers.greenhouse_provider import GreenhouseProvider
from providers.lever_provider import LeverProvider
from seed_store import cut_over
from ledger_io import cut_over_ledger

ROOT = Path(__file__).resolve().parents[2]


def load_script(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class Answer:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


def test_a_slug_comes_only_from_a_board_url():
    cases = {
        "https://jobs.ashbyhq.com/pencil/46d1d294-3c96-42e0-83cc-de6d995255e6": ("ashby", "pencil"),
        "https://job-boards.eu.greenhouse.io/acme/jobs/123": ("greenhouse", "acme"),
        "https://boards.greenhouse.io/embed/job_app?for=globex&token=1": ("greenhouse", "globex"),
        "https://jobs.lever.co/initech/abc": ("lever", "initech"),
        "https://api.ashbyhq.com/posting-api/job-board/stora": ("ashby", "stora"),
    }
    for url, expected in cases.items():
        assert bh.slug_from_url(url) == expected, url
    for url in ("https://www.linkedin.com/jobs/view/4488167831", "https://example.com/jobs.ashbyhq.com/x", "https://boards.greenhouse.io/embed/job_app", "", None):
        assert bh.slug_from_url(url) is None, url


def test_merging_keeps_the_curated_boards_first_and_never_adds_one_twice():
    boards, added = bh.merge_boards(["stora", "Pencil"], ["pencil", "newco", "NEWCO"])
    assert boards == ["stora", "Pencil", "newco"] and added == {"newco"}


def test_a_board_is_real_only_when_its_public_api_answers_with_a_postings_list():
    ok = lambda url: Answer(200, {"jobs": [{"id": 1}, {"id": 2}]})  # noqa: E731
    missing = lambda url: Answer(404, {})  # noqa: E731
    wrong = lambda url: Answer(200, {"error": "x"})  # noqa: E731

    def boom(url):
        raise OSError("network")

    assert bh.verify("ashby", "pencil", ok) == (True, 2)
    assert bh.verify("greenhouse", "x", ok) == (True, 2)
    assert bh.verify("lever", "x", lambda url: Answer(200, [{"id": 1}])) == (True, 1)
    for get in (missing, wrong, boom):
        assert bh.verify("ashby", "nope", get) == (False, 0)


def test_the_harvest_adds_only_verified_new_boards_and_writes_a_private_file(tmp_path):
    script = load_script("harvest_ats_boards")
    (tmp_path / "companies").mkdir()
    (tmp_path / "companies" / "ashby.json").write_text(json.dumps(["stora"]), encoding="utf-8")
    ledger = {"jobs": {
        "a": {"job": {"jobUrl": "https://jobs.ashbyhq.com/stora/1", "description": ""}},
        "b": {"job": {"jobUrl": "https://www.linkedin.com/jobs/view/1", "description": "Apply at https://jobs.lever.co/initech/xyz."}},
        "c": {"job": {"jobUrl": "https://www.linkedin.com/jobs/view/2", "description": "Apply at https://jobs.ashbyhq.com/ghostco/abc"}},
    }}
    (tmp_path / "data" / "jobs").mkdir(parents=True)
    (tmp_path / "data" / "jobs" / "job_history.json").write_text(json.dumps(ledger), encoding="utf-8")
    cut_over_ledger(tmp_path / "data" / "jobs" / "job_history.json")
    (tmp_path / "data" / "applications").mkdir(parents=True)
    (tmp_path / "data" / "applications" / "applications.json").write_text(json.dumps({"applications": {
        "app-1": {"id": "app-1", "events": [], "posting": {"url": "https://boards.greenhouse.io/acme/jobs/9"}, "notes": "private"}}}), encoding="utf-8")
    cut_over(tmp_path / "data", "applications")

    measured = script.measure(tmp_path, out=lambda *_: None)
    assert measured["platforms"]["ashby"]["alreadyCurated"] == 1 and measured["platforms"]["ashby"]["newCandidates"] == 1
    assert measured["platforms"]["lever"]["newCandidates"] == 1 and measured["platforms"]["greenhouse"]["newCandidates"] == 1

    asked = []

    def get(url):
        asked.append(url)
        return Answer(200, {"jobs": [{"id": 1}]}) if "ghostco" not in url else Answer(404, {})

    stats = script.run(tmp_path, apply=False, get=get, sleep=lambda s: None, pause=0, out=lambda *_: None)
    assert stats == {"checked": 3, "added": 2, "notFound": 1}
    assert not bh.harvested_path(tmp_path).exists(), "a dry run writes nothing"
    script.run(tmp_path, apply=True, get=get, sleep=lambda s: None, pause=0, out=lambda *_: None)
    assert sorted(bh.harvested_slugs("lever", tmp_path)) == ["initech"] and bh.harvested_slugs("greenhouse", tmp_path) == ["acme"]
    assert bh.harvested_slugs("ashby", tmp_path) == [], "a board whose API says 404 is never added"
    assert stat.S_IMODE(bh.harvested_path(tmp_path).stat().st_mode) == 0o600
    again = script.run(tmp_path, apply=True, get=get, sleep=lambda s: None, pause=0, out=lambda *_: None)
    assert again["checked"] == 1, "boards already harvested are not asked again; the dead one is"


def test_the_board_providers_read_harvested_boards_after_the_curated_ones_and_count_them(tmp_path, monkeypatch):
    bh.write_harvested(tmp_path, {"ashby": [{"slug": "newco", "postings": 1}, {"slug": "stora", "postings": 1}], "greenhouse": [{"slug": "acme"}], "lever": [{"slug": "initech"}]})
    monkeypatch.setattr(bh, "ROOT", tmp_path)

    ashby = AshbyProvider()
    posting = {"id": "p1", "title": "Senior Product Manager", "location": "Remote", "workplaceType": "Remote", "isListed": True, "jobUrl": "https://jobs.ashbyhq.com/newco/p1", "descriptionPlain": "product"}
    seen = []
    monkeypatch.setattr(AshbyProvider, "_fetch_company", lambda self, slug: seen.append(slug) or ([posting] if slug == "newco" else []))
    monkeypatch.setattr(AshbyProvider, "_load_companies", AshbyProvider._load_companies)
    kept = ashby.fetch_jobs(["Senior Product Manager"], ["Remote"], [], "Serbia")
    assert seen[-1] == "newco" and seen.count("stora") == 1, "curated boards first, a duplicate is read once"
    assert [job["source"] for job in kept] == ["newco"]
    assert ashby.last_outcome.harvested == {"boards": 1, "failed": 0, "read": 1, "kept": 1}

    greenhouse, lever = GreenhouseProvider(), LeverProvider()
    assert {"company": "acme", "board": "acme"} in greenhouse._load_boards() and greenhouse._harvested == {"acme"}
    assert "initech" in lever._load_companies() and lever._harvested == {"initech"}


def test_the_coverage_report_names_no_company_title_or_url(tmp_path):
    script = load_script("coverage_check")
    jobs = tmp_path / "data" / "jobs"
    jobs.mkdir(parents=True)
    (jobs / "job_history.json").write_text(json.dumps({"jobs": {
        "j1": {"job": {"jobUrl": "https://www.linkedin.com/jobs/view/senior-pm-at-acme-4488167831", "company": "Acme Secret", "title": "Head of Widgets", "provider": "jobspy"}},
        "j2": {"job": {"jobUrl": "https://x.example/2", "company": "Globex", "title": "Product Lead", "provider": "lever"}},
    }}), encoding="utf-8")
    cut_over_ledger(jobs / "job_history.json")
    (jobs / "filtered_ads.json").write_text(json.dumps({"ads": {"f1": {"url": "https://x.example/3", "company": "Initech", "title": "Product Owner", "reason": "title_not_matched", "inLedger": False}}}), encoding="utf-8")
    cut_over(jobs.parent, "filtered_ads")
    apps = tmp_path / "data" / "applications"
    apps.mkdir(parents=True)
    (apps / "applications.json").write_text(json.dumps({"applications": {
        "app-1": {"id": "app-1", "events": [], "posting": {"url": "https://www.linkedin.com/jobs/view/4488167831?trackingId=x", "company": "Other", "title": "Other"}, "notes": "PRIVATE-NOTE"},
        "app-2": {"id": "app-2", "events": [], "posting": {"url": "", "company": "GLOBEX!", "title": "product  lead"}},
        "app-3": {"id": "app-3", "events": [], "posting": {"url": "https://x.example/3?utm=1", "company": "Initech", "title": "Product Owner"}},
        "app-4": {"id": "app-4", "events": [], "posting": {"url": "https://x.example/none", "company": "Nobody", "title": "Nothing"}},
    }}), encoding="utf-8")
    cut_over(tmp_path / "data", "applications")
    report = script.check(tmp_path)
    by_app = {row["application"]: row for row in report["rows"]}
    assert by_app["app-1"]["result"] == "returned_kept" and by_app["app-1"]["method"] == "url_or_id"
    assert by_app["app-2"]["result"] == "returned_kept" and by_app["app-2"]["method"] == "company_title"
    assert by_app["app-3"]["result"] == "returned_dropped" and by_app["app-3"]["via"] == "title_not_matched"
    assert by_app["app-4"]["result"] == "never_returned"
    paths = script.write(tmp_path, report)
    text = "".join(path.read_text(encoding="utf-8") for path in paths)
    for private in ("PRIVATE-NOTE", "Acme Secret", "Head of Widgets", "Globex", "Initech", "x.example", "linkedin.com"):
        assert private not in text
    assert all(stat.S_IMODE(path.stat().st_mode) == 0o600 for path in paths)
