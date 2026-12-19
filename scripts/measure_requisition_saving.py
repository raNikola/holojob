#!/usr/bin/env python3
"""Read-only, counts only (owner brief 2026-12-14): what grouping Greenhouse ads by requisition would have saved on the real ledger. No run, no model, no network.

Two figures. (1) Ledger ads that already carry `requisitionId` (only ads imported after the provider change do). (2) The same thing seen through what the old rule cannot see:
open Greenhouse ledger ads of one board with the SAME ad text in different places, which is what a requisition posted in several cities looks like before the id is stored.
Saving = (ads in such groups) - (groups), each at the average reading + matching price of the stored usage ledger, only for ads not yet read (read ones cost nothing more).

    .venv/bin/python scripts/measure_requisition_saving.py
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
for sub in ("python/job_scoring", "python/job_discovery"):
    sys.path.insert(0, str(CODE / sub))
import dedupe_jobs  # noqa: E402
import same_posting  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

PRICE_PER_AD = 0.0023  # reading 0.00154 + matching 0.00077, averages of the stored usage ledger (DECISIONS 2026-12-14); the Fin ads of the isolated run cost 0.0036 each


def main() -> int:
    ledger = read_store(DATA / "jobs" / "job_history.json")["jobs"]
    open_gh = [(i, e) for i, e in ledger.items() if isinstance(e, dict) and isinstance(e.get("job"), dict) and e["job"].get("provider") == "greenhouse" and not e.get("closedAt")]
    with_id = [(i, e) for i, e in open_gh if e["job"].get("requisitionId")]
    by_req: dict[str, list] = defaultdict(list)
    for i, e in open_gh:
        key = same_posting.requisition_key(e["job"])
        if key:
            by_req[key].append((i, e))
    by_text: dict[tuple, list] = defaultdict(list)
    for i, e in open_gh:
        job = e["job"]
        text = dedupe_jobs.text_hash(job)
        if text:
            by_text[(str(job.get("source") or "").lower(), text)].append((i, e, dedupe_jobs._norm(job.get("location"))))
    multi_place = {k: v for k, v in by_text.items() if len({p for *_, p in v}) > 1}
    unread = lambda group: sum(1 for item in group if not (item[1].get("llmFacts") or {}).get("_fingerprint"))  # noqa: E731
    print(f"open Greenhouse ledger ads: {len(open_gh)}; carrying a requisition id: {len(with_id)}; in requisition groups of 2 or more: {sum(len(v) for v in by_req.values() if len(v) > 1)} ads in {sum(1 for v in by_req.values() if len(v) > 1)} groups")
    extra = sum(len(v) - 1 for v in multi_place.values())
    print(f"same board and same text in more than one place (what a requisition group looks like without the id): {sum(len(v) for v in multi_place.values())} ads in {len(multi_place)} groups; copies beyond the first: {extra}; of the groups, with no read ad among the copies: {sum(1 for v in multi_place.values() if unread(v) == len(v))}")
    print(f"estimated saving once every ad carries its id, at USD {PRICE_PER_AD} per ad, if none of the copies were read yet: USD {extra * PRICE_PER_AD:.3f}; at the Fin run's USD 0.0036: USD {extra * 0.0036:.3f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
