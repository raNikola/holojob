"""Per-source analytics: counts per source from the ledger, run records, owner state and applications; the current minFitScore decides Recommended. Temp root only."""
import json

import source_analytics as sa


def put(root, rel, data):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def test_counts_per_source(tmp_path):
    put(tmp_path, "data/jobs/job_history.json", {"jobs": {
        "j1": {"provider": "greenhouse", "job": {"alsoPosted": [{"provider": "linkedin"}]}},
        "j2": {"provider": "greenhouse", "job": {}},
        "j3": {"provider": "linkedin", "job": {}},
    }})
    put(tmp_path, "data/jobs/scored_jobs.json", {"jobs": [{"jobId": "j1", "jobopsScore": 80}, {"jobId": "j2", "jobopsScore": 60}]})
    put(tmp_path, "data/jobs/job-state.json", {"jobs": {"k1": {"jobId": "j1", "status": "saved"}, "k2": {"jobId": "j3", "status": "rejected"}}})
    put(tmp_path, "data/applications/applications.json", {"applications": {
        "a": {"posting": {"jobId": "j1"}, "events": [{"seq": 1, "type": "application_created"}]},
        "b": {"posting": {"jobId": "j2"}, "events": [{"seq": 1, "type": "application_voided"}]},
    }})
    out = sa.compute(tmp_path, min_fit=70)
    rows = {r["source"]: r for r in out["sources"]}
    assert rows["greenhouse"]["unique"] == 2 and rows["greenhouse"]["recommended"] == 1
    assert rows["greenhouse"]["saved"] == 1 and rows["greenhouse"]["applied"] == 1  # the voided application is not Applied
    assert rows["linkedin"]["duplicates"] == 1 and rows["linkedin"]["rejected"] == 1
    lower = {r["source"]: r for r in sa.compute(tmp_path, min_fit=50)["sources"]}
    assert lower["greenhouse"]["recommended"] == 2  # a lower line recommends more
    assert out["limits"]


def test_empty_root_is_an_empty_table(tmp_path):
    assert sa.compute(tmp_path)["sources"] == []
