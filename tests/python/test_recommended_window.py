"""The Recommended window and the walk's count are one rule (owner decision 2026-12-11): the shared fixture runs through the Python statement of it
(tests/js/recommendedWindow.test.js runs the same file through the list's code), and the walk never counts a protected ad."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import recommended_window  # noqa: E402
import run_budget  # noqa: E402

FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "recommended-window.json").read_text(encoding="utf-8"))


def test_shared_fixture_cases():
    for case in FIXTURE["cases"]:
        got = recommended_window.recommended_window_ids(FIXTURE["rows"], matching=case["matching"], target=case["target"], line=case["line"])
        assert got == case["ids"], case["name"]


def test_walk_never_counts_a_protected_ad():
    """The rank walk's group excludes the Applied, Saved and Keep ads: they are read first and take no place of the target."""
    assert run_budget.in_group({"jobId": "x"}, "rank", {}, None, {"x"}) is False
    assert run_budget.in_group({"jobId": "y"}, "rank", {}, None, {"x"}) is True
    assert run_budget.in_group({"jobId": "x"}, "protected", {}, None, {"x"}) is True
