"""Board health (owner brief 2026-12-10): Quiet (answers, no postings for 14 days) is never Failed; a failure needs to repeat; Re-probe asks the stored boards only. No network."""

from datetime import datetime, timedelta, timezone

import board_harvest
import board_health as bh
import watchlist as wl

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)


def at(days_ago):
    return (NOW - timedelta(days=days_ago)).isoformat(timespec="seconds")


class Reply:
    def __init__(self, status=200, body=None):
        self.status_code, self._body = status, body

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


def test_quiet_is_reachable_without_postings_and_never_failed():
    bh.record_many([("ashby", "acme", "ok", 3)], at=at(40))
    bh.record_many([("ashby", "acme", "ok", 0)], at=at(3))
    row = bh.read()["boards"]["ashby:acme"]
    assert row["streak"] == 0 and row["lastReachableAt"] == at(3) and row["lastPostingsAt"] == at(40)
    assert bh.state(row, NOW) == "quiet"


def test_empty_for_less_than_the_window_is_not_quiet():
    bh.record_many([("lever", "x", "ok", 0)], at=at(5))
    assert bh.state(bh.read()["boards"]["lever:x"], NOW) == "ok"


def test_failure_needs_to_repeat_and_one_answer_clears_it():
    bh.record_many([("greenhouse", "g", "ok", 2)], at=at(10))
    bh.record_many([("greenhouse", "g", "server", None)], at=at(5))
    assert bh.state(bh.read()["boards"]["greenhouse:g"], NOW) == "failing"
    bh.record_many([("greenhouse", "g", "network", None)], at=at(1))
    row = bh.read()["boards"]["greenhouse:g"]
    assert bh.state(row, NOW) == "failed"
    assert row["lastReachableAt"] == at(10)  # the last good check survives the failures
    bh.record_many([("greenhouse", "g", "ok", 1)], at=at(0))
    assert bh.state(bh.read()["boards"]["greenhouse:g"], NOW) == "ok"


def test_company_with_one_live_board_is_not_failed():
    assert bh.company_state(["failed", "ok"]) == "ok"
    assert bh.company_state(["failed", "failed"]) == "failed"
    assert bh.company_state(["failed", "quiet"]) == "failing"
    assert bh.company_state(["quiet", "quiet"]) == "quiet"
    assert bh.company_state(["unchecked"]) == "unchecked"


def test_status_words_come_from_the_fixed_failure_codes():
    assert bh.status_from_reason("board_not_found (HTTP 404)") == "slug_gone"
    assert bh.status_from_reason("http_error (HTTP 429)") == "rate_limit"
    assert bh.status_from_reason("http_error (HTTP 403)") == "auth"
    assert bh.status_from_reason("http_error (HTTP 503)") == "server"
    assert bh.status_from_reason("request_timeout (ReadTimeout)") == "network"
    assert bh.status_from_reason("bad_answer (JSONDecodeError)") == "bad_payload"
    assert bh.status_from_reason(None) == "unknown"


def test_record_outcome_reads_boards_and_skipped_source_records_nothing():
    class Outcome:
        status = "partial"
        boards_failed = ["down"]
        error = "down: board_not_found (HTTP 404)"
        boards_read = [{"board": "good", "postings": 4, "readClass": "ok"}, {"board": "down", "readClass": "failed", "failure": "board_not_found (HTTP 404)"}]

    assert bh.record_outcome("ashby", Outcome()) == 2
    boards = bh.read()["boards"]
    assert boards["ashby:good"]["postings"] == 4 and boards["ashby:down"]["status"] == "slug_gone"
    Outcome.status = "skipped"
    assert bh.record_outcome("ashby", Outcome()) == 0


def test_probe_names_the_reason():
    routes = {"gone": Reply(404), "busy": Reply(429), "html": Reply(200, None), "up": Reply(200, {"jobs": [1, 2]})}

    def get(url):
        return next(r for k, r in routes.items() if k in url)

    assert board_harvest.probe("greenhouse", "up", get) == ("ok", 2)
    assert board_harvest.probe("greenhouse", "gone", get) == ("slug_gone", 0)
    assert board_harvest.probe("greenhouse", "busy", get) == ("rate_limit", 0)
    assert board_harvest.probe("greenhouse", "html", get)[0] == "bad_payload"
    assert board_harvest.verify("greenhouse", "up", get) == (True, 2)


def test_reprobe_asks_the_stored_boards_only():
    wl.add("Acme Labs")
    key = wl.company_key("Acme Labs")
    data = wl.read()
    data["companies"][key]["boards"] = [{"platform": "greenhouse", "slug": "acmelabs", "postings": 9, "verifiedAt": at(30), "nameMatch": True}]
    wl._write(data)
    asked = []

    def get(url):
        asked.append(url)
        return Reply(200, {"jobs": []})

    result = wl.reprobe(key, get=get, sleep=lambda _s: None)
    assert result["ok"]
    assert asked and all("greenhouse" in url for url in asked) and not any("linkedin" in url for url in asked)
    row = result["companies"][0]
    assert row["boards"][0]["postings"] == 0 and row["health"]["state"] == "ok" and row["health"]["lastSuccessAt"]


def test_reprobe_of_a_company_without_boards_says_so():
    wl.add("Nobody")

    def get(url):
        raise AssertionError("no request expected")

    result = wl.reprobe(wl.company_key("Nobody"), get=get, sleep=lambda _s: None)
    assert result["ok"] is False and "Look up" in result["errors"][0]
