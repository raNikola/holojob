#!/usr/bin/env python3
"""OWNER-RUN, READ ONLY, COUNTS ONLY: how many ads does the Active-list deadline rule (owner decision 2026-12-18) affect?

    env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/measure_deadline_hold.py

Works out Active twice on the current database, without and with the rule (`membership` of measure_active_drop.py, the Python mirror of `composeJobList` in
src/modules/jobs/allAds.js), and prints how many ads have a known deadline, how many the rule keeps in Active (by the reason that kept them out before, by class
and by source) and why the other ads with a deadline ahead stay out. Numbers, class names and source names only: no id, title, company, URL or note. The database is
opened read only; nothing is written. Not modelled, as in measure_active_drop.py: muted companies and hand-entered jobs.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("_deadline_active_drop", ROOT / "scripts" / "measure_active_drop.py")
drop = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(drop)

DEFAULT_WINDOW_DAYS = 14  # ai_gate.DEFAULT_SETTINGS: the period when Settings holds none


def _breakdown(title: str, counts: Counter) -> None:
    print(f"  {title}:")
    for name, n in counts.most_common():
        print(f"    {n:>8,}  {name}")


def report(data: dict, now: float, window: int, cut: int) -> None:
    rows = {r["jobId"]: r for r in data["rows"]}
    before = drop.membership(data, now, window, deadline_holds=False)
    after = drop.membership(data, now, window)
    ends = {job_id: drop._time(r.get("expiresAt")) for job_id, r in rows.items()}
    known = [j for j, t in ends.items() if t is not None]
    ahead = [j for j in known if ends[j] >= now]
    kept = [j for j, v in after.items() if v == "active" and before[j] != "active"]
    lost = [j for j, v in before.items() if v == "active" and after[j] != "active"]
    print(f"Active period: {window} days. {len(rows):,} ads known; {len(known):,} with a known deadline, {len(ahead):,} of them not passed "
          f"({sum(1 for j in ahead if ends[j] - now > window * drop.DAY):,} more than {window} days ahead).")
    print(f"In Active without the rule: {sum(1 for v in before.values() if v == 'active'):,}; with it: {sum(1 for v in after.values() if v == 'active'):,}.")
    print(f"\nAds the rule keeps in Active: {len(kept):,} ({sum(1 for j in kept if drop.is_matched(data['scored'], j, cut)):,} matched at {cut}% or more)")
    if kept:
        _breakdown("why they were out without the rule", Counter(before[j] for j in kept))
        _breakdown("by class", Counter(rows[j].get("class") or "none" for j in kept))
        _breakdown("by source", Counter(rows[j].get("provider") or "unknown" for j in kept))
    if lost:
        print(f"\nAds that leave Active because another copy is now shown: {len(lost):,}")
    still = Counter(after[j] for j in ahead if after[j] != "active")
    if still:
        print("")
        _breakdown("ads with a deadline not passed that stay out, by reason", still)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--now", help="ISO time for 'now' (default: the clock)")
    a = p.parse_args(argv)
    now = drop._time(a.now) if a.now else datetime.now(timezone.utc).timestamp()
    db = a.data_dir / "db" / "holojob.db"
    if not db.is_file():
        print(f"refused: no database at {db} (check --data-dir / HOLOJOB_DATA_DIR)", file=sys.stderr)
        return 2
    settings_file = a.data_dir / "ai" / "settings.json"
    settings = json.loads(settings_file.read_text(encoding="utf-8")) if settings_file.exists() else {}
    window = settings.get("activeWindowDays")
    window = window if isinstance(window, int) and 1 <= window <= 365 else DEFAULT_WINDOW_DAYS
    cut = settings.get("matchMainPercent") if isinstance(settings.get("matchMainPercent"), int) else 65
    report(drop.load(db), now, window, cut)
    return 0


if __name__ == "__main__":
    sys.exit(main())
