"""Adding boards by pasted link and starter packs (owner brief 2026-12-10): a board is stored only after it answered, nothing is dropped silently, nothing is guessed. No network."""

import json

import board_health
import watchlist as wl
import watchlist_boards as wb


class Reply:
    def __init__(self, status=200, body=None, text=""):
        self.status_code, self._body, self.text = status, body, text

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


def web(routes):
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        for part, reply in routes.items():
            if part in url:
                return reply
        return Reply(404)

    get.calls = calls
    return get


NO_SLEEP = {"sleep": lambda _s: None}


def test_several_links_are_each_read_and_every_outcome_is_reported():
    text = "\n".join([
        "https://boards.greenhouse.io/acme", "https://nobody.recruitee.com/o/x", "https://acme.com/careers",
        "https://bolt.pinpointhq.com/", "https://quiet.breezy.hr/p/1", "https://boards.greenhouse.io/acme",
    ])
    get = web({
        "boards-api.greenhouse.io/v1/boards/acme/jobs": Reply(200, {"jobs": [{"id": 1}, {"id": 2}]}),
        "boards-api.greenhouse.io/v1/boards/acme": Reply(200, {"name": "Acme Inc."}),
        "nobody.recruitee.com": Reply(404),
        "bolt.pinpointhq.com": Reply(200, {"data": [{"title": "Head of DEI - UK"}, {"title": "Marketing Manager"}, {"title": "Customer Service Rep"}]}),
        "quiet.breezy.hr": Reply(200, []),
    })
    result = wb.add_links(text, get, **NO_SLEEP)
    by = {r["link"]: r for r in result["results"]}
    assert len(result["results"]) == 5  # the repeated link is read once
    assert by["https://boards.greenhouse.io/acme"]["state"] == "added" and by["https://boards.greenhouse.io/acme"]["name"] == "Acme Inc."
    assert by["https://nobody.recruitee.com/o/x"]["state"] == "unreachable" and by["https://nobody.recruitee.com/o/x"]["status"] == "slug_gone"
    assert by["https://acme.com/careers"]["state"] == "not_a_board"
    assert by["https://bolt.pinpointhq.com/"]["status"] == "demo"
    assert by["https://quiet.breezy.hr/p/1"]["state"] == "added" and by["https://quiet.breezy.hr/p/1"]["postings"] == 0
    names = sorted(c["name"] for c in result["companies"])
    assert names == ["Acme Inc.", "Quiet"], "the demo board and the dead slug are not on the watchlist"
    assert not any("linkedin" in url for url in get.calls)
    assert set(board_health.read()["boards"]) == {"greenhouse:acme", "recruitee:nobody", "pinpoint:bolt", "breezy:quiet"}


def test_a_board_of_an_already_watched_company_is_added_to_it_and_a_known_board_is_not_added_twice():
    wl.add("Acme Inc.")
    get = web({"acme.recruitee.com": Reply(200, {"offers": [{"company_name": "Acme Inc."}]})})
    first = wb.add_links("https://acme.recruitee.com/o/pm", get, **NO_SLEEP)
    assert first["results"][0]["state"] == "board_added" and len(first["companies"]) == 1
    assert [b["platform"] for b in first["companies"][0]["boards"]] == ["recruitee"]
    again = wb.add_links("https://acme.recruitee.com/", get, **NO_SLEEP)
    assert again["results"][0]["state"] == "exists" and len(again["companies"][0]["boards"]) == 1


def test_too_many_or_no_links_are_refused_before_any_request():
    def get(url, **kw):
        raise AssertionError("no request expected")

    assert wb.add_links("   ", get)["ok"] is False
    assert wb.add_links(" ".join(f"https://a{i}.recruitee.com" for i in range(wb.MAX_LINKS + 1)), get)["ok"] is False


def test_the_catalog_only_names_platforms_that_are_read_and_pins_a_board_for_each_company():
    catalog = json.loads(wb.PACKS_FILE.read_text(encoding="utf-8"))
    known = {s["id"] for s in catalog["segments"]}
    assert catalog["companies"] and all(c["platform"] in wb.board_harvest.KNOWN_PLATFORMS and c["segment"] in known and c["slug"] for c in catalog["companies"])
    assert len({(c["platform"], c["slug"].lower()) for c in catalog["companies"]}) == len(catalog["companies"])


def catalog_in(tmp_path, monkeypatch, companies):
    path = tmp_path / "packs.json"
    path.write_text(json.dumps({"$comment": "test", "segments": [{"id": "s1", "label": "S1", "blurb": ""}], "companies": [{"segment": "s1", **c} for c in companies]}), encoding="utf-8")
    monkeypatch.setattr(wb, "PACKS_FILE", path)


def test_import_adds_boards_the_vendor_says_exist_and_lists_the_rest(tmp_path, monkeypatch):
    catalog_in(tmp_path, monkeypatch, [
        {"name": "Alpha", "platform": "greenhouse", "slug": "alpha"}, {"name": "Beta", "platform": "recruitee", "slug": "beta"},
        {"name": "Gamma", "platform": "ashby", "slug": "gamma"}, {"name": "Delta", "platform": "greenhouse", "slug": "delta"},
    ])
    get = web({
        "boards/alpha/jobs": Reply(200, {"jobs": [{"id": 1}]}),
        "beta.recruitee.com": Reply(404),
        "job-board/gamma": Reply(200, {"jobs": []}),  # answers with an empty list: the vendor 404s a dead slug, so it is a valid empty board
        "boards/delta/jobs": Reply(200, {"jobs": [{"id": 2}]}),
    })
    result = wb.import_pack(["s1"], get, **NO_SLEEP)
    by = {r["name"]: r for r in result["results"]}
    assert by["Alpha"]["state"] == "added" and by["Delta"]["state"] == "added" and by["Gamma"]["state"] == "added"
    assert by["Beta"]["state"] == "unresolved" and by["Beta"]["status"] == "slug_gone" and by["Beta"]["verdict"] == "not_found"
    assert by["Gamma"]["verdict"] == "valid_empty" and by["Alpha"]["verdict"] == "postings"
    assert all(r["reason"] for r in result["results"] if r["state"] == "unresolved"), "every company that is not added says why"
    assert sorted(c["name"] for c in result["companies"]) == ["Alpha", "Delta", "Gamma"]
    gamma = next(c for c in result["companies"] if c["name"] == "Gamma")["boards"][0]
    assert gamma["emptyBoard"] == "valid_empty" and gamma["postings"] == 0
    assert all(b["pinned"] for c in result["companies"] for b in c["boards"]) and all(c["origin"] == "pack:s1" for c in result["companies"])
    assert not any("linkedin" in url for url in get.calls)
    again = wb.import_pack(["s1"], get, **NO_SLEEP)  # importing again adds nothing twice
    assert [r["state"] for r in again["results"] if r["name"] == "Alpha"] == ["exists"]


def test_three_states_stay_distinct_and_a_vendor_that_cannot_tell_is_unverified(monkeypatch):
    assert wb.verdict("greenhouse", "ok", 0) == "valid_empty" and wb.verdict("greenhouse", "ok", 3) == "postings"
    assert wb.verdict("greenhouse", "slug_gone", 0) == "not_found"
    for status in ("auth", "rate_limit", "server", "network", "bad_payload", "unknown", "demo"):
        assert wb.verdict("greenhouse", status, 0) == "cannot_verify", status
    monkeypatch.setattr(wb.ats_boards, "DEAD_SLUG_ANSWER", {})  # a vendor that answers 200 for any slug
    assert wb.verdict("greenhouse", "ok", 0) == "unverified"
    assert set(wb.ats_boards.DEAD_SLUG_ANSWER) == set() and True


def test_every_platform_has_a_recorded_dead_slug_answer():
    import board_harvest

    assert set(board_harvest.PLATFORMS) | set(wb.ats_boards.NEW_PLATFORMS) <= set(wb.ats_boards.DEAD_SLUG_ANSWER)


def test_import_refuses_an_unknown_segment():
    def get(url, **kw):
        raise AssertionError("no request expected")

    assert wb.import_pack(["nope"], get)["ok"] is False
    assert wb.import_pack([], get)["ok"] is False


def test_packs_counts_what_is_already_watched_without_a_request():
    catalog = json.loads(wb.PACKS_FILE.read_text(encoding="utf-8"))
    entry = catalog["companies"][0]
    data = wl.read()
    data["companies"]["x"] = {"name": entry["name"], "names": [entry["name"]], "boards": [{"platform": entry["platform"], "slug": entry["slug"]}]}
    wl._write(data)
    segment = next(s for s in wb.packs()["segments"] if s["id"] == entry["segment"])
    assert segment["watched"] == 1 and segment["total"] >= 1


def test_a_company_is_bound_to_an_explicit_board_under_the_owners_name():
    """Owner decision 2026-12-14: Fin's Greenhouse board is `intercom`; a name guess ("fin") would never find it. The binding is asked once, stored as explicit, and the
    ads of that board are read by the next run under the given name."""
    get = web({"boards-api.greenhouse.io/v1/boards/intercom/jobs": Reply(200, {"jobs": [{"id": 1}, {"id": 2}]})})
    result = wb.add_named_board("Fin", "greenhouse", "intercom", get, **NO_SLEEP)
    assert result["ok"] and [r["state"] for r in result["results"]] == ["added"]
    [company] = result["companies"]
    assert company["name"] == "Fin" and company["origin"] == "named" and company["linkedin"] is None
    assert [(b["platform"], b["slug"], b["explicit"]) for b in company["boards"]] == [("greenhouse", "intercom", True)]
    assert wl.board_slugs("greenhouse") == [("intercom", "Fin")] and wl.board_slugs("ashby") == []
    assert len(get.calls) == 1 and not any("linkedin" in url for url in get.calls)
    assert wl.slug_guesses("Fin") == ["fin"], "the guess alone would not have found it"


def test_an_explicit_board_that_does_not_answer_is_not_stored():
    result = wb.add_named_board("Nobody", "ashby", "nobody-here", web({}), **NO_SLEEP)
    assert not result["ok"] and wl.read()["companies"] == {}
    assert not wb.add_named_board("X", "teamtailorish", "x", web({}), **NO_SLEEP)["ok"]
