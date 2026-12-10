"""The name-guess path (`watchlist.resolve_boards`) follows the same three-state rule as the pasted-link path (owner brief 2026-12-10)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python" / "job_discovery"))

import watchlist as wl  # noqa: E402


class Reply:
    def __init__(self, status, body=None):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


def web(routes):
    def get(url, **kwargs):
        for part, reply in routes.items():
            if url.endswith(part) or part in url:
                return reply
        return Reply(404, {})
    return get


def test_a_guessed_empty_board_carries_the_marker_and_never_beats_a_guess_with_ads():
    empty_only = web({"api.ashbyhq.com/posting-api/job-board/acme": Reply(200, {"jobs": []})})
    boards = wl.resolve_boards("Acme", get=empty_only, sleep=lambda s: None)
    assert [(b["platform"], b["emptyBoard"]) for b in boards] == [("ashby", "valid_empty")], "an empty answer is stored with its marker, never plain"
    with_ads = web({
        "job-board/acme-labs": Reply(200, {"jobs": []}),
        "job-board/acmelabs": Reply(200, {"jobs": [{}]}),
    })
    boards = wl.resolve_boards("Acme Labs", get=with_ads, sleep=lambda s: None)
    assert boards[0]["slug"] == "acmelabs" and boards[0]["postings"] == 1 and "emptyBoard" not in boards[0]


def test_a_guess_the_vendor_does_not_know_stores_nothing():
    assert wl.resolve_boards("Acme", get=web({}), sleep=lambda s: None) == []
