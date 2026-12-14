"""The Matching walk and the Recommended window are one rule (owner decision 2026-12-14).

An ad the window leaves out for its state (Rejected, closed, expired) is read and matched by no step, is not counted toward the walk's target, and returns to the normal
process when the state is undone. The queue is the real `enrich_jobs._plan_rescrape`, the walk the real `reading_walk.walk`; the count is the window's own definition
(`recommended_window.counts_in_window`), which the live count in `_Matching.counts` must agree with on the real data (measured by scripts/measure_recommended_vs_walk.py:
a test never reads data/). The list side of the same rule: tests/js/windowExclusion.test.js and the shared fixture."""
import argparse
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
for sub in ("python", "python/job_scoring"):
    sys.path.insert(0, str(ROOT / sub))

import enrich_jobs  # noqa: E402
import reading_walk  # noqa: E402
import recommended_window  # noqa: E402
import run_budget  # noqa: E402


@pytest.mark.parametrize("row,reason", [
    ({"status": "rejected"}, "rejected"),
    ({"isClosed": True}, "closed"),
    ({"class": "closed"}, "closed"),
    ({"historyState": "expired"}, "expired"),
    ({"rankExcluded": True}, "rank_excluded"),
    ({"status": "new"}, None),  # Undo
    ({"status": "saved", "protectedAd": True}, None),  # Saved, Keep and Applied are decided elsewhere: they take no place, the walk reads them first
    ({"blockedBy": [{"kind": "language"}]}, None),  # Blocked is its own criterion
    ({"isClosed": False, "class": "found"}, None),
])
def test_one_state_definition(row, reason):
    assert recommended_window.window_exclusion(row) == reason


def _jobs(states: dict[str, dict]) -> tuple[list[tuple[int, dict]], dict[str, dict]]:
    rows = {f"ad{i}": {"jobId": f"ad{i}", "jobopsScore": 95 - i, "firstSeen": "2026-12-01", "qualification": "matched", "matchPercent": 92, **states.get(f"ad{i}", {})} for i in range(8)}
    return [(i, {"jobId": job_id}) for i, job_id in enumerate(rows)], rows


def _walk(tmp_path, monkeypatch, states, *, excluded=(), target=3):
    pending, rows = _jobs(states)
    window_file = tmp_path / "window.json"
    window_file.write_text(json.dumps(sorted(excluded)))
    monkeypatch.setenv(run_budget.WINDOW_EXCLUDED_ENV, str(window_file))
    args = argparse.Namespace(scored=tmp_path / "none.json", only_ids=None, no_fit_line=False, rank_ids=None, group=None, run_start=None, protected_ids=None, below_line=None, copies=[])
    queue, _ = enrich_jobs._plan_rescrape(args, pending)
    sent = []
    result = reading_walk.walk(queue, needs_call=lambda item: False, run_batch=lambda batch: sent.extend(batch) or True,
                               counts=lambda item: recommended_window.counts_in_window(rows[item[1]["jobId"]], matching=True, line=70), target=target)
    return [item[1]["jobId"] for item in queue], result, rows, args


def test_a_rejected_closed_or_expired_ad_is_not_queued_and_takes_no_place_of_the_target(tmp_path, monkeypatch):
    states = {"ad0": {"status": "rejected"}, "ad1": {"isClosed": True}, "ad2": {"historyState": "expired"}}
    queued, result, rows, args = _walk(tmp_path, monkeypatch, states, excluded={"ad0", "ad1", "ad2"})
    assert queued == [f"ad{i}" for i in range(3, 8)]
    assert result["found"] == 3 and args.window_left_out == 3
    window = recommended_window.recommended_window_ids(list(rows.values()), matching=True, target=3, line=70)
    assert window == ["ad3", "ad4", "ad5"]  # the walk's first three counted ads are the window


def test_undo_returns_the_ad_to_the_normal_process(tmp_path, monkeypatch):
    queued, result, rows, args = _walk(tmp_path, monkeypatch, {"ad0": {"status": "new"}}, excluded=set())
    assert queued[0] == "ad0" and args.window_left_out == 0 and result["found"] == 3
    assert recommended_window.recommended_window_ids(list(rows.values()), matching=True, target=3, line=70)[0] == "ad0"


def test_the_walk_set_equals_the_window_set_for_every_criterion(tmp_path, monkeypatch):
    states = {"ad0": {"status": "rejected"}, "ad1": {"isClosed": True}, "ad2": {"blockedBy": [{"kind": "x"}]}, "ad3": {"qualification": "unclear"},
              "ad4": {"jobopsScore": 60}, "ad5": {"protectedAd": True}}
    excluded = {i for i, r in _jobs(states)[1].items() if recommended_window.window_exclusion(r)}
    queued, result, rows, _ = _walk(tmp_path, monkeypatch, states, excluded=excluded, target=100)
    walk_counted = {i for i in queued if recommended_window.counts_in_window(rows[i], matching=True, line=70)}
    assert walk_counted == set(recommended_window.recommended_window_ids(list(rows.values()), matching=True, target=None, line=70)) == {"ad6", "ad7"}
