#!/usr/bin/env python3
"""List the ads the title filter kept through its text check (owner brief 2026-11-27, item 2), by id and tier, so they can be reviewed.

An ad that passed the text check carries `textCheck` on its ledger snapshot: `keptByText` (the title missed, an include phrase in the ad text let it in) or
`keptNoText` (the title missed and the text was empty). The stamp is written when a scan keeps the ad; ads kept before the stamp existed have none until a
scan finds them again. Nothing is changed by this script, scored or sent: it reads the ledger and the scored list in place and prints ids, source,
tier and the public ad title.

Tier is the Jobs list group (`run_budget.tier_rank` cut-offs plus "not read" for an ad with no readable text): strong, possible, weak, blocked,
not read, not scored, not in the scored list. Closed ads are marked.

Usage: .venv/bin/python scripts/list_text_check_ads.py [--kept keptByText|keptNoText|all] [--tier strong ...] [--data DIR]
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import run_budget  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

TIER_NAMES = {0: "strong", 1: "possible", 2: "not scored", 3: "weak", 4: "blocked"}
TIER_ORDER = ("strong", "possible", "weak", "blocked", "not read", "not scored", "not in the scored list")


def tier_of(row: dict | None) -> str:
    if row is None:
        return "not in the scored list"
    if row.get("dataStatus") == "not_read" or row.get("readStatus") == "not_read":
        return "not read"
    return TIER_NAMES[run_budget.tier_rank(row)]


def collect(ledger: dict, scored_rows: list[dict], kept: str = "all") -> list[dict]:
    """One record per ledger entry that carries a text-check stamp (of the kind asked for)."""
    scored = {str(r.get("jobId")): r for r in scored_rows if isinstance(r, dict)}
    out = []
    for job_id, entry in (ledger.get("jobs") or {}).items():
        job = (entry or {}).get("job") or {}
        stamp = job.get("textCheck")
        if stamp not in ("keptByText", "keptNoText") or (kept != "all" and stamp != kept):
            continue
        row = scored.get(str(job_id))
        out.append({"jobId": str(job_id), "textCheck": stamp, "tier": tier_of(row), "source": job.get("source") or job.get("site") or "",
                    "title": job.get("title") or "", "closed": bool(entry.get("closedAt"))})
    out.sort(key=lambda r: (TIER_ORDER.index(r["tier"]), r["textCheck"], r["jobId"]))
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=ROOT / "data", help="the data directory (default: this checkout's data/)")
    ap.add_argument("--kept", choices=("keptByText", "keptNoText", "all"), default="keptByText", help="which stamp to list (default: the ones kept by a phrase)")
    ap.add_argument("--tier", action="append", choices=TIER_ORDER, help="only this tier (repeatable)")
    args = ap.parse_args(argv)
    jobs_dir = args.data / "jobs"
    try:
        ledger = _ledger_document(jobs_dir / "job_history.json")
        scored = read_store(jobs_dir / "scored_jobs.json").get("jobs") or []
    except (OSError, ValueError) as exc:
        print(f"cannot read the ledger or the scored list: {type(exc).__name__}", file=sys.stderr)
        return 1
    rows = collect(ledger, scored, args.kept)
    stamped = sum(1 for e in (ledger.get("jobs") or {}).values() if ((e or {}).get("job") or {}).get("textCheck"))
    if args.tier:
        rows = [r for r in rows if r["tier"] in args.tier]
    print(f"{stamped} ads carry a text-check stamp; listing {len(rows)} ({args.kept}" + (f", tier {', '.join(args.tier)}" if args.tier else "") + ")")
    if not stamped:
        print("none yet: the stamp is written by a scan that keeps the ad, so it appears after the next Re-scrape")
    print("  " + ", ".join(f"{tier} {n}" for tier, n in sorted(Counter(r["tier"] for r in rows).items(), key=lambda kv: TIER_ORDER.index(kv[0]))))
    for r in rows:
        print(f"{r['jobId']}\t{r['tier']}\t{r['textCheck']}\t{r['source']}\t{'closed' if r['closed'] else 'open'}\t{r['title']}")
    return 0


def _ledger_document(path):
    """The job history ledger as a reader of the file saw it, but from the database when that store is master there (stage 3): same errors for a missing or damaged file, and a database trouble is raised, never read as "no ledger"."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[1] / "python")
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)


if __name__ == "__main__":
    raise SystemExit(main())
