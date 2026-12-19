#!/usr/bin/env python3
"""Seed and hold: the Python side of scripts/measure-node-busy.mjs (owner decision 2026-12-15, B). TEMP DATA ONLY: refuses the real data folder.

    measure_node_busy.py seed DATA N        build N history entries (about 2 KB of ad text each), 300 job states, and move job_state, job_history and ai_ledger to the database
    measure_node_busy.py hold DATA STOPFILE keep saving the whole history ledger (the longest real write: a whole-store replace in one write transaction) until STOPFILE exists
"""
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
os.environ.setdefault("HOLOJOB_DB_ISOLATION", "1")

from storage import cutover, master  # noqa: E402
import job_history  # noqa: E402


def seed(data: Path, n: int) -> None:
    assert str(data.resolve()) != "/mnt/storage/apps/holojob/data", "temp data only"
    jobs = data / "jobs"
    jobs.mkdir(parents=True, exist_ok=True)
    text = "Own the roadmap and the discovery work with engineering. " * 36
    entries = {f"j{i:06d}": {"firstSeen": "2026-12-01T00:00:00Z", "lastSeen": "2026-12-14T00:00:00Z", "closedAt": None, "absentRuns": 0, "absentSince": None, "lastListedAt": "2026-12-14T00:00:00Z",
                              "job": {"jobId": f"j{i:06d}", "provider": "greenhouse", "title": f"Product Manager {i}", "company": f"Acme {i % 500}", "location": "Remote", "description": text + str(i), "jobUrl": f"https://x.example/{i}"}}
               for i in range(n)}
    (jobs / "job_history.json").write_text(json.dumps({"version": 1, "updatedAt": "2026-12-14T00:00:00Z", "jobs": entries}))
    (jobs / "job-state.json").write_text(json.dumps({"version": 1, "updatedAt": None, "jobs": {f"url:https://x.example/{i}": {"jobId": f"j{i:06d}", "status": "new", "statusAt": None, "keep": False} for i in range(300)}}))
    os.environ["HOLOJOB_PIPELINE_LOCK"] = str(jobs / ".pipeline.lock")
    for store in ("job_state", "job_history", "ai_ledger"):
        cutover.cutover(data, store, allow_missing=True)
    print(json.dumps({"entries": n, "history_json_mb": round((jobs / "job_history.json").stat().st_size / 1e6, 1)}))


def hold(data: Path, stop: Path) -> None:
    assert str(data.resolve()) != "/mnt/storage/apps/holojob/data", "temp data only"
    path = data / "jobs" / "job_history.json"
    ledger = job_history.load(path)
    times = []
    print("ready", flush=True)
    while not stop.exists():
        t0 = time.perf_counter()
        job_history.save(path, ledger)  # one whole-store replace in one write transaction
        times.append(time.perf_counter() - t0)
    print(json.dumps({"saves": len(times), "save_seconds_median": round(sorted(times)[len(times) // 2], 2), "save_seconds_max": round(max(times), 2)}))


if __name__ == "__main__":
    (seed if sys.argv[1] == "seed" else hold)(Path(sys.argv[2]), int(sys.argv[3]) if sys.argv[1] == "seed" else Path(sys.argv[3]))
