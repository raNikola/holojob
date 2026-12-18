"""Per-source analytics: counts per source from the ledger, run records, owner state, applications and the list's window; the current minFitScore decides Fit. Temp root only."""
import json
from datetime import datetime, timedelta, timezone

import source_analytics as sa
from seed_store import cut_over, seed

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)


def put(root, rel, data):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")
    if path.name == "job_history.json":
        cut_over(root / "data", "job_history")


def ago(days):
    return (NOW - timedelta(days=days)).isoformat()


def ledger_entry(provider, first, last, **job):
    return {"provider": provider, "firstSeen": ago(first), "lastSeen": ago(last), "job": job}


def test_counts_per_source(tmp_path):
    put(tmp_path, "data/jobs/job_history.json", {"jobs": {
        "j1": ledger_entry("greenhouse", 40, 1, alsoPosted=[{"provider": "linkedin"}]),
        "j2": ledger_entry("greenhouse", 40, 1),
        "j3": ledger_entry("linkedin", 40, 1),
    }})
    put(tmp_path, "data/jobs/scored_jobs.json", {"jobs": [{"jobId": "j1", "jobopsScore": 80}, {"jobId": "j2", "jobopsScore": 60}]})
    cut_over(tmp_path / "data", "scored_jobs")
    seed(tmp_path / "data", "job_state", {"version": 1, "updatedAt": None, "jobs": {"k1": {"jobId": "j1", "status": "saved", "statusAt": None, "keep": False}, "k2": {"jobId": "j3", "status": "rejected", "statusAt": None, "keep": False}}})
    out = sa.compute(tmp_path, min_fit=70, applied_ids=["j1"], now=NOW)
    rows = {r["source"]: r for r in out["sources"]}
    assert rows["greenhouse"]["ledgerAds"] == 2 and rows["greenhouse"]["fit"] == 1
    assert rows["greenhouse"]["saved"] == 1 and rows["greenhouse"]["applied"] == 1
    assert rows["linkedin"]["duplicates"] == 1 and rows["linkedin"]["rejected"] == 1
    lower = {r["source"]: r for r in sa.compute(tmp_path, min_fit=50, now=NOW)["sources"]}
    assert lower["greenhouse"]["fit"] == 2  # a lower line counts more
    assert out["limits"]


def test_the_period_applies_to_the_in_period_columns_only(tmp_path):
    put(tmp_path, "data/jobs/job_history.json", {"jobs": {
        "old": ledger_entry("ashby", 60, 50),  # found long ago, not seen since
        "kept": ledger_entry("ashby", 60, 2),  # found long ago, seen again 2 days ago: seen in the period, not new
        "fresh": ledger_entry("ashby", 3, 1),  # found 3 days ago
    }})
    week = {r["source"]: r for r in sa.compute(tmp_path, days=7, now=NOW)["sources"]}["ashby"]
    assert (week["ledgerAds"], week["seen"], week["newUnique"]) == (3, 2, 1)
    month = {r["source"]: r for r in sa.compute(tmp_path, days=30, now=NOW)["sources"]}["ashby"]
    assert (month["seen"], month["newUnique"]) == (2, 1)
    everything = {r["source"]: r for r in sa.compute(tmp_path, now=NOW)["sources"]}["ashby"]
    assert (everything["ledgerAds"], everything["seen"], everything["newUnique"]) == (3, 3, 3)


def test_total_fetched_adds_the_repeated_reads_of_runs_in_the_period(tmp_path):
    def record(name, started, read, kept, boards=()):
        return {"version": 1, "startedAt": started, "sources": [{"name": "greenhouse", "status": "ok", "read": read, "kept": kept}],
                "import": {"sources": [{"name": "greenhouse", "proof": {"boards": [{"board": b} for b in boards]}}]}}
    runs = tmp_path / "data" / "analytics" / "runs"
    for n, (days, read, kept, boards) in enumerate([(2, 100, 10, ("a", "b")), (5, 100, 12, ("a", "c")), (45, 100, 9, ("z",))]):
        put(tmp_path, f"data/analytics/runs/2026{n:04d}T000000Z-{n:012x}.json", record("greenhouse", ago(days), read, kept, boards))
    assert runs.is_dir()
    month = {r["source"]: r for r in sa.compute(tmp_path, days=30, now=NOW)["sources"]}["greenhouse"]
    assert month["fetched"] == 200 and month["passedFilters"] == 22  # the same ads read twice count twice
    assert month["boards"] == 3  # a, b, c: distinct boards, the 45-day-old run is outside
    everything = {r["source"]: r for r in sa.compute(tmp_path, now=NOW)["sources"]}["greenhouse"]
    assert everything["fetched"] == 300 and everything["boards"] == 4


def test_boards_are_for_board_sources_only(tmp_path):
    rows = {r["source"]: r for r in sa.compute(tmp_path, now=NOW)["sources"]}
    assert rows["ashby"]["boards"] == 0 and rows["jobspy"]["boards"] is None


def test_in_the_window_counts_the_ids_the_list_gives_and_is_empty_when_it_is_unknown(tmp_path):
    put(tmp_path, "data/jobs/job_history.json", {"jobs": {"a": ledger_entry("jobspy", 3, 1), "b": ledger_entry("jobspy", 3, 1), "c": ledger_entry("stapply", 3, 1)}})
    known = sa.compute(tmp_path, window_ids=["a", "c", "not-in-ledger"], now=NOW)
    rows = {r["source"]: r for r in known["sources"]}
    assert (rows["jobspy"]["inWindow"], rows["stapply"]["inWindow"]) == (1, 1) and known["windowKnown"] is True
    unknown = sa.compute(tmp_path, window_ids=None, now=NOW)
    assert {r["source"]: r for r in unknown["sources"]}["jobspy"]["inWindow"] is None and unknown["windowKnown"] is False


def test_every_defined_source_has_a_row_even_with_no_data(tmp_path):
    names = {r["source"] for r in sa.compute(tmp_path, now=NOW)["sources"]}
    assert {"jobspy", "himalayas", "joberty"} <= names  # a feed that is off still shows, with zeros
