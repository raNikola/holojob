"""Per-source analytics (owner brief 2026-12-10, phase 4; benchmark: JobOps/ApplyPack source stats). Read only, no network, no AI call, nothing written.

One row per source (provider), from files the pipeline already keeps:
  Collected        sum of the run records' `read` (ads parsed before any filter)            run records in data/analytics/runs (the retained ones only)
  Passed filters   sum of `kept` (past the title, role and location filters)                run records
  Unique           ads the ledger holds whose first copy came from this source              data/jobs/job_history.json, `provider`
  Duplicates       other-source copies of an ad this source ALSO posted, i.e. this source's  ledger `alsoPosted[].provider`: ads of this source that
                   ads that were merged into another copy of the same posting                lost to another copy
  Recommended      ledger ads of the source with a JobOps score >= the CURRENT minFitScore   data/jobs/scored_jobs.json `jobopsScore`, Settings minFitScore
  Saved / Rejected the owner's status on the ads                                             data/jobs/job-state.json
  Applied          ads with a non-voided application                                         data/applications/applications.json

What the ledger CANNOT give (reported as `limits`, never guessed):
  * Collected and Passed filters exist only for the retained run records (older ones are pruned) and say nothing about ads before the first record.
  * Duplicates is per losing copy: a copy that lost to another SOURCE is counted under the loser's source only when the winner's `alsoPosted` names it; a repeat of the
    same ad across two runs is not a duplicate (it is the same ledger entry).
  * An ad that merged into another source's copy is counted as Unique under the WINNER; its own source shows it only as a duplicate.
  * Recommended is as of now (the current minFitScore, the stored JobOps answer), not as of the run that found the ad; ads with no stored answer are not counted.
  * Saved / Rejected / Applied are the owner's current state, not history: an ad un-saved since is not counted.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for sub in ("job_discovery", "llm"):
    if str(ROOT / "python" / sub) not in sys.path:
        sys.path.insert(0, str(ROOT / "python" / sub))

import run_log  # noqa: E402

COLUMNS = ("collected", "passedFilters", "unique", "duplicates", "recommended", "saved", "rejected", "applied")
LIMITS = [
    "Collected and Passed filters come from the run records still on disk (older ones are pruned), so they cover only those runs; Unique, Duplicates and the owner's columns cover the whole ledger.",
    "Duplicates counts a source's ads that merged into another source's copy. An ad merged into another source's copy is Unique under the source that won, not under this one.",
    "Recommended is as of now: the stored JobOps score against the current minFitScore, not the line of the run that found the ad. Ads without a stored JobOps answer are not counted.",
    "Saved, Rejected and Applied are the current state of the ads, not a history of past actions (an ad un-saved since is not counted).",
]


def _json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _applied_ids(store) -> set[str]:
    out = set()
    for app in ((store or {}).get("applications") or {}).values():
        events = sorted((e for e in (app.get("events") or []) if isinstance(e, dict)), key=lambda e: e.get("seq") or 0)
        voided = False
        for event in events:
            if event.get("type") == "application_voided":
                voided = True
            elif event.get("type") == "application_restored":
                voided = False
        job_id = (app.get("posting") or {}).get("jobId")
        if job_id and not voided:
            out.add(str(job_id))
    return out


def _runs(root: Path) -> dict[str, dict]:
    folder = root / "data" / "analytics" / "runs"
    totals: dict[str, dict] = {}
    if not folder.is_dir():
        return totals
    for path in sorted(folder.iterdir()):
        if not run_log.is_record_name(path.name):
            continue
        record = _json(path)
        if not isinstance(record, dict):
            continue
        for source in record.get("sources") or []:
            if source.get("status") in ("skipped", "failed") and not source.get("read"):
                continue
            row = totals.setdefault(str(source.get("name")), {"collected": 0, "passedFilters": 0, "runs": 0})
            row["collected"] += int(source.get("read") or 0)
            row["passedFilters"] += int(source.get("kept") or 0)
            row["runs"] += 1
    return totals


def compute(root: Path | None = None, min_fit: int | None = None) -> dict:
    root = Path(root or ROOT)
    ledger = (_json(root / "data" / "jobs" / "job_history.json") or {}).get("jobs") or {}
    scored = (_json(root / "data" / "jobs" / "scored_jobs.json") or {}).get("jobs") or []
    state = (_json(root / "data" / "jobs" / "job-state.json") or {}).get("jobs") or {}
    applied = _applied_ids(_json(root / "data" / "applications" / "applications.json"))
    if min_fit is None:
        settings = _json(root / "data" / "ai" / "settings.json") or {}
        value = settings.get("minFitScore")
        min_fit = value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 100 else 70

    owner = {str(s.get("jobId")): s.get("status") for s in state.values() if isinstance(s, dict)}
    score_of = {str(j.get("jobId")): j.get("jobopsScore") for j in scored if isinstance(j, dict) and isinstance(j.get("jobopsScore"), (int, float))}
    runs = _runs(root)

    rows: dict[str, dict] = {}

    def row(name) -> dict:
        return rows.setdefault(str(name or "unknown"), {"source": str(name or "unknown"), **{c: 0 for c in COLUMNS}})

    for name, totals in runs.items():
        entry = row(name)
        entry["collected"], entry["passedFilters"] = totals["collected"], totals["passedFilters"]
    for job_id, item in ledger.items():
        if not isinstance(item, dict):
            continue
        job = item.get("job") if isinstance(item.get("job"), dict) else {}
        entry = row(item.get("provider") or job.get("provider"))
        entry["unique"] += 1
        jid = str(job_id)
        if score_of.get(jid, -1) >= min_fit:
            entry["recommended"] += 1
        if owner.get(jid) == "saved":
            entry["saved"] += 1
        if owner.get(jid) == "rejected":
            entry["rejected"] += 1
        if jid in applied:
            entry["applied"] += 1
        for record in job.get("alsoPosted") or []:
            if isinstance(record, dict) and record.get("provider") and record.get("provider") != (item.get("provider") or job.get("provider")):
                row(record["provider"])["duplicates"] += 1
    ordered = sorted(rows.values(), key=lambda r: (-r["unique"], r["source"]))
    return {"ok": True, "minFitScore": min_fit, "sources": ordered, "runsRead": max((t["runs"] for t in runs.values()), default=0), "limits": LIMITS}


if __name__ == "__main__":
    print(json.dumps(compute(Path(sys.argv[1]) if len(sys.argv) > 1 else None)))
