#!/usr/bin/env python3
"""Copy the reads and matches the 2026-12-08 evaluation already paid for into the app's own stores. NO model call, nothing is sent.

    .venv/bin/python scripts/import_qualification_reads.py            # counts only, writes nothing
    .venv/bin/python scripts/import_qualification_reads.py --apply    # then press Re-score

A read goes into the job ledger and list the way a killed run's paid answers are recovered (`enrich_jobs.recover_journal`: only for the ad text as it is
now), and only for an ad that holds no current read. A match goes into data/cache/qualification.json if it is of the current question; an existing entry
is never replaced. Run it once, with no Re-scrape going. Prints counts only.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(ROOT / "python" / "job_scoring"))
sys.path.append(str(ROOT / "python" / "llm"))

import enrich_jobs  # noqa: E402
import job_history  # noqa: E402
import manual_jobs  # noqa: E402
import paid_journal  # noqa: E402
import pasted_descriptions  # noqa: E402
import pipeline_lock  # noqa: E402
import qualification  # noqa: E402


def plan(data: Path) -> tuple[dict, dict]:
    """(reads to copy {jobId: facts}, matches to copy {key: entry})."""
    source = json.loads((data / "analytics" / "experiments" / "qualification" / "results.json").read_text(encoding="utf-8"))
    jobs_path = data / "jobs" / "discovered_jobs.json"
    payload = json.loads(jobs_path.read_text(encoding="utf-8"))
    rows = {str(j.get("jobId")): j for j in (payload.get("jobs") if isinstance(payload, dict) else payload)}
    ledger = job_history.load(job_history.ledger_path(jobs_path), read_only=True)
    for job_id, entry in ledger["jobs"].items():
        if isinstance(entry.get("job"), dict):
            held = rows.get(job_id) or {**entry["job"], "jobId": job_id}
            rows[job_id] = {**held, "llmFacts": held.get("llmFacts") or entry.get("llmFacts")}
    rows.update({j["jobId"]: j for j in manual_jobs.load(jobs_path.parent / "manual_jobs.json")})
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(jobs_path))
    reads = {}
    for job_id, facts in (source.get("facts") or {}).items():
        if job_id not in rows:
            continue
        job = pasted_descriptions.effective(dict(rows[job_id]), overlay)
        now = enrich_jobs.job_fingerprint(job)
        if (facts or {}).get("_fingerprint") == now and (job.get("llmFacts") or {}).get("_fingerprint") != now:
            reads[job_id] = facts
    held = qualification.read_store(data / "cache" / qualification.STORE_NAME)
    matches = {key: entry for key, entry in (source.get("answers") or {}).items() if qualification.compatible(entry) and key not in held}
    return reads, matches


def apply(data: Path, reads: dict, matches: dict) -> int:
    jobs_path = data / "jobs" / "discovered_jobs.json"
    for job_id, facts in reads.items():
        paid_journal.append(paid_journal.reading_path(jobs_path), {"jobId": job_id, "facts": facts})
    recovered = enrich_jobs.recover_journal(jobs_path, job_history.ledger_path(jobs_path)) if reads else 0
    if matches:
        store = data / "cache" / qualification.STORE_NAME
        qualification.write_store(store, {**qualification.read_store(store), **matches})
    return recovered


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--data", type=Path, default=ROOT / "data")
    args = ap.parse_args(argv)
    lock = pipeline_lock.acquire() if args.apply else None
    if args.apply and lock is None:
        print(pipeline_lock.BUSY_MESSAGE, file=sys.stderr)
        return pipeline_lock.EXIT_LOCKED
    try:
        reads, matches = plan(args.data)
        print(f"to copy: {len(reads)} reads, {len(matches)} matches")
        if args.apply:
            print(f"copied: {apply(args.data, reads, matches)} reads, {len(matches)} matches. Press Re-score to show them.")
        else:
            print("nothing written; run again with --apply")
        return 0
    finally:
        if lock is not None:
            lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
