"""Python side of the parity fixtures (tests/fixtures/parity/*.json): rules written twice, in src/ and in python/, read by the same cases on both
sides. The JS side is tests/js/parity.test.js. A case that fails on one side only is a divergence: fix it or record it in docs/redesign/PARITY.md,
never edit the fixture to hide it."""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import deadline  # noqa: E402
import qualification  # noqa: E402
import recommended_window  # noqa: E402
import remote_text  # noqa: E402
from dimensions import location_match  # noqa: E402
from llm import ai_gate  # noqa: E402,F401  (path set by conftest)


def load(name):
    cases = json.loads((ROOT / "tests" / "fixtures" / "parity" / f"{name}.json").read_text(encoding="utf-8"))["cases"]
    return pytest.mark.parametrize("case", cases, ids=[c["name"] for c in cases])


@load("match-band")
def test_band(case):
    cuts = tuple(case["cuts"]) if case["cuts"] else recommended_window.DEFAULT_CUTS
    row = case["row"]
    assert recommended_window.match_band(row, cuts) == case["band"]
    # qualification.band names the matched percent the same way (its input is the decision, not the row)
    if row.get("qualification") == "matched" and isinstance(row.get("matchPercent"), int) and not isinstance(row["matchPercent"], bool) and case["band"] in ("high", "main", "low"):
        assert qualification.band({"state": qualification.MATCHED, "percent": row["matchPercent"]}, *cuts) == case["band"]


@load("match-cuts")
def test_cuts(case):
    assert list(ai_gate.match_thresholds(case["settings"])) == case["effective"]


@load("not-read")
def test_not_read(case):
    assert qualification.usable_text(case["row"]) is (not case["notRead"])


@load("clear-remote")
def test_clear_remote(case):
    assert remote_text.clear_remote_text(case["description"]) == case["phrase"]


@load("remote-mode")
def test_remote_mode(case):
    assert location_match.is_remote_job(case["job"]) is case["remote"]


@load("deadline-day")
def test_deadline_day(case):
    assert deadline.deadline_metadata({"expiresAt": case["expiresAt"]})["applyDeadline"] == case["day"]


@load("closed-ad")
def test_closed_ad(case):
    assert (recommended_window.window_exclusion(case["row"]) == "closed") is case["closed"]


@load("foreign-ad")
def test_foreign_ad(case):
    assert recommended_window.foreign_ad(case["row"]) is case["foreign"]
