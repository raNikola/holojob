"""The company watchlist (owner brief 2026-12-02): an id or a board is stored only when it was verified, a 429 stops, nothing is guessed. No network."""

import json
import os
import stat

import pytest

import watchlist as wl


class Reply:
    def __init__(self, status=200, body=None, text=""):
        self.status_code, self._body, self.text = status, body, text

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


def card(name):
    return f'<a class="hidden-nested-link" href="https://www.linkedin.com/company/x">\n {name}\n </a>'


def web(routes):
    """A fake `get(url)`: the first route whose key is in the url answers; anything else is a 404."""
    calls = []

    def get(url):
        calls.append(url)
        for part, reply in routes.items():
            if part in url:
                return reply() if callable(reply) else reply
        return Reply(404)

    get.calls = calls
    return get


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_WATCHLIST", str(tmp_path / "config" / "watchlist.json"))
    return tmp_path / "config" / "watchlist.json"


def test_a_company_is_followed_once_whatever_its_spelling_and_the_file_is_private(store):
    assert wl.add("Acme Inc.")["ok"] and wl.add("ACME")["ok"]
    rows = wl.get()["companies"]
    assert len(rows) == 1 and rows[0]["names"] == ["Acme Inc.", "ACME"]
    assert stat.S_IMODE(os.stat(store).st_mode) == 0o600 and stat.S_IMODE(os.stat(store.parent).st_mode) == 0o700
    assert wl.remove(rows[0]["key"])["ok"] and wl.get()["companies"] == []
    assert wl.add("   ")["ok"] is False


def test_a_slug_is_stored_only_after_the_boards_own_api_answered():
    get = web({
        "boards-api.greenhouse.io/v1/boards/acme/jobs": Reply(200, {"jobs": [{}, {}]}),
        "boards-api.greenhouse.io/v1/boards/acme": Reply(200, {"name": "Acme, Inc."}),
        "api.ashbyhq.com/posting-api/job-board/acme": Reply(200, {"jobs": []}),
    })
    boards = wl.resolve_boards("Acme Inc", get=get, sleep=lambda s: None)
    by_platform = {b["platform"]: b for b in boards}
    assert set(by_platform) == {"greenhouse", "ashby"} and "lever" not in by_platform, "a 404 stores nothing"
    assert by_platform["greenhouse"]["postings"] == 2 and by_platform["greenhouse"]["nameMatch"] is True
    assert by_platform["ashby"]["nameMatch"] is None, "Ashby names no company, so the match is unknown, not assumed"


def test_a_greenhouse_board_of_another_company_is_stored_with_a_false_name_match():
    get = web({"boards/acme/jobs": Reply(200, {"jobs": []}), "boards/acme": Reply(200, {"name": "Acme Dental"})})
    assert wl.resolve_boards("Acme", get=get, sleep=lambda s: None)[0]["nameMatch"] is False


HITS = [{"id": "1", "displayName": "Acme"}, {"id": "2", "displayName": "Acme Labs"}, {"id": "3", "displayName": "Acme Israel"}]


def test_a_linkedin_id_needs_one_exact_candidate_whose_ads_name_the_company():
    get = web({"typeaheadHits": Reply(200, HITS), "f_C=1": Reply(200, text=card("Acme") + card("Acme Inc"))})
    out = wl.resolve_linkedin("Acme", get=get, sleep=lambda s: None)
    assert out["status"] == "verified" and out["id"] == 1 and out["jobsSeen"] == 2


def test_an_id_whose_ads_belong_to_another_company_is_not_used():
    get = web({"typeaheadHits": Reply(200, HITS), "f_C=1": Reply(200, text=card("Someone Else"))})
    out = wl.resolve_linkedin("Acme", get=get, sleep=lambda s: None)
    assert out["status"] == "mismatch"
    store = {"companies": {"k": {"linkedin": out}}}
    assert wl.linkedin_ids(store) == [], "only a verified id is ever searched"


def test_two_listings_with_the_same_name_are_ambiguous_unless_only_one_has_ads():
    hits = [{"id": "1", "displayName": "Acme"}, {"id": "9", "displayName": "Acme"}]
    both = web({"typeaheadHits": Reply(200, hits), "f_C=": Reply(200, text=card("Acme"))})
    assert wl.resolve_linkedin("Acme", get=both, sleep=lambda s: None)["status"] == "ambiguous"
    one = web({"typeaheadHits": Reply(200, hits), "f_C=1": Reply(200, text=card("Acme")), "f_C=9": Reply(200, text="")})
    assert wl.resolve_linkedin("Acme", get=one, sleep=lambda s: None) | {"checkedAt": 0} == {
        "id": 1, "displayName": "Acme", "checkedAt": 0, "jobsSeen": 1, "status": "verified"}


def test_a_429_stops_at_once_and_no_id_is_kept():
    get = web({"typeaheadHits": Reply(200, HITS), "f_C=1": Reply(429)})
    out = wl.resolve_linkedin("Acme", get=get, sleep=lambda s: None)
    assert out["status"] == "rate_limited" and out["id"] is None
    assert wl.resolve_linkedin("Acme", get=web({"typeaheadHits": Reply(429)}), sleep=lambda s: None)["status"] == "rate_limited"


def test_an_unknown_company_and_an_exact_name_with_no_ads_are_reported_not_guessed():
    assert wl.resolve_linkedin("Nobody", get=web({"typeaheadHits": Reply(200, [])}), sleep=lambda s: None)["status"] == "not_found"
    quiet = web({"typeaheadHits": Reply(200, HITS), "f_C=1": Reply(200, text="")})
    out = wl.resolve_linkedin("Acme", get=quiet, sleep=lambda s: None)
    assert out["status"] == "unverified" and wl.linkedin_ids({"companies": {"k": {"linkedin": out}}}) == []


def test_resolve_writes_both_parts_and_what_rescrape_reads_comes_from_the_file():
    key = wl.add("Acme")["key"]
    get = web({"typeaheadHits": Reply(200, HITS), "f_C=1": Reply(200, text=card("Acme")), "boards/acme/jobs": Reply(200, {"jobs": [{}]}), "boards/acme": Reply(200, {"name": "Acme"})})
    assert wl.resolve(key, get=get, sleep=lambda s: None)["ok"]
    assert wl.linkedin_ids() == [1] and wl.board_slugs("greenhouse") == [("acme", "Acme")] and wl.board_slugs("lever") == []
    assert json.loads(wl.path().read_text())["companies"][key]["resolvedAt"]


def test_the_company_key_equals_the_one_the_browser_computes():
    """tests/js/watchlistCompanyKey.test.js reads the same fixture: the star in the Jobs list matches what the server keeps."""
    import pathlib
    fixture = json.loads((pathlib.Path(__file__).resolve().parents[1] / "fixtures" / "company-keys.json").read_text(encoding="utf-8"))
    assert {name: wl.company_key(name) for name in fixture} == fixture


def test_the_ats_providers_read_the_watched_boards_after_the_curated_and_harvested_ones(tmp_path, monkeypatch):
    from providers.ashby_provider import AshbyProvider
    path = tmp_path / "config" / "watchlist.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"version": 1, "companies": {"k": {"name": "Acme", "boards": [
        {"platform": "ashby", "slug": "acme-co"}, {"platform": "lever", "slug": "ignored"}]}}}), encoding="utf-8")
    provider = AshbyProvider()
    boards = provider._load_companies()
    assert "acme-co" in boards and provider._watched == {"acme-co"} and "ignored" not in boards
