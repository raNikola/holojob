#!/usr/bin/env python3
"""Read-only report (owner brief 2026-12-14, item 5): per source, how many ads carry a usable `datePosted` and an expiry date, and how that date behaves.

    .venv/bin/python scripts/measure_date_fields.py [--history data/jobs/job_history.json]

Reads the job ledger (`job_history.json`, one canonical copy of every ad ever read) and prints counts and shares only: no title, company, link, text or id.
No network, writes nothing. A "usable" date parses (ISO, RFC 2822, or an epoch in seconds or milliseconds) and is not in the future: the rule of the Jobs list's
Date column (`src/modules/jobs/adDate.js`) and of Stapply's age cap.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EPOCH = re.compile(r"^\d{10}(\d{3})?(\.\d+)?$")


def parse(value, now: datetime) -> tuple[datetime | None, str]:
    """(moment, shape): the moment a stored `datePosted` names, or None; the shape says how it was written."""
    if value is None or value == "":
        return None, "empty"
    text = str(value).strip()
    if not text:
        return None, "empty"
    moment, shape = None, "other"
    if EPOCH.match(text):
        number = float(text)
        moment, shape = datetime.fromtimestamp(number / 1000 if number > 1e11 else number, timezone.utc), "epoch"
    else:
        try:
            moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
            shape = "iso-date" if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text) else "iso-datetime"
        except ValueError:
            try:
                moment, shape = parsedate_to_datetime(text), "rfc"
            except (TypeError, ValueError):
                return None, "other"
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    if moment > now + timedelta(hours=24):
        return None, "future"
    return moment, shape


def source_of(job: dict) -> str:
    """The provider; a Stapply row is split by the platform it came from (its `source`)."""
    provider = str(job.get("provider") or job.get("site") or "unknown")
    if provider == "stapply":
        return f"stapply/{job.get('source') or '?'}"
    return f"jobspy/{job.get('site') or '?'}" if provider == "jobspy" else provider


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--history", default=str(ROOT / "data" / "jobs" / "job_history.json"))
    parser.add_argument("--scored", default=str(ROOT / "data" / "jobs" / "scored_jobs.json"), help="the scored list: where a date read from the ad text (`applyDeadline`) is stored")
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    jobs = (json.loads(Path(args.history).read_text(encoding="utf-8")).get("jobs") or {}).values()
    scored = json.loads(Path(args.scored).read_text(encoding="utf-8")).get("jobs") or []
    deadline_of = {row.get("jobId"): (row.get("applyDeadlineSource") or "board") for row in scored if row.get("applyDeadline") or row.get("expiresAt")}

    rows: dict[str, dict] = defaultdict(lambda: {"n": 0, "usable": 0, "expiry": 0, "text_expiry": 0, "forward": 0, "shapes": Counter(), "gap_found": []})
    for entry in jobs:
        job = entry.get("job") or {}
        group = rows[source_of(job)]
        group["n"] += 1
        moment, shape = parse(job.get("datePosted"), now)
        group["shapes"][shape] += 1
        if moment:
            group["usable"] += 1
            first = entry.get("firstSeen")
            try:
                seen = datetime.fromisoformat(str(first)) if first else None
            except ValueError:
                seen = None
            if seen:
                seen = seen if seen.tzinfo else seen.replace(tzinfo=timezone.utc)
                group["gap_found"].append((seen - moment).total_seconds() / 86400)
                group["forward"] += (moment - seen).total_seconds() > 86400  # dated more than a day AFTER the ad was first seen
        if job.get("expiresAt") or job.get("applyDeadline") or job.get("jobId") in deadline_of:
            group["expiry"] += 1
            group["text_expiry"] += deadline_of.get(job.get("jobId")) == "ad_text"

    def share(a: int, b: int) -> str:
        return f"{100 * a / b:5.1f}%" if b else "   n/a"

    print(f"{'source':34} {'ads':>6} {'datePosted':>11} {'expiry':>8}  shapes (expiry = a board date or a date read from the ad text; text = of those, read from the text)")
    for name, g in sorted(rows.items(), key=lambda kv: -kv[1]["n"]):
        gaps = sorted(g["gap_found"])
        median = f"{gaps[len(gaps) // 2]:.1f}" if gaps else "-"
        before = f"{100 * g['forward'] / len(gaps):.0f}%" if gaps else "-"
        shapes = ", ".join(f"{k} {v}" for k, v in g["shapes"].most_common())
        print(f"{name:34} {g['n']:6d} {share(g['usable'], g['n']):>11} {share(g['expiry'], g['n']):>8}  {shapes}; median {median} d; dated >1 day after first seen {before}; {g['text_expiry']} expiry dates from the text")
    return 0


if __name__ == "__main__":
    sys.exit(main())
