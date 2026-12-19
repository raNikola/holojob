#!/usr/bin/env python3
"""Experiment (owner brief 2026-11-28): what happens to Strong ads that are only partly processed when they get the full pipeline.

Stages (each one is a subcommand; the real files are read in place, nothing is copied; the stage files are mode 600 under data/analytics/experiments/):

  snapshot   every Active Strong ad: score, tier, rank and percentile in Active, and which paid steps it has (classified, read, engine).
  sample     a seeded random sample of the Active Strong ads that are not fully processed, stratified by score band, by source and by ledger-only vs job-list.
  ageout     free: when the ledger-only backlog candidates leave the Active window.
  plan       free: what each paid step would take for the whole sample (estimate-only runs of the real steps), against the snapshot, and the USD estimate.
  run        the paid run: the sample in random-order chunks, each chunk through classification, reading, a scratch scoring and engine fill (the steps' own
             `main()`, restricted to the chunk's ids), then the normal re-score. Hard cap --max-usd; stops on the cap, on 3 provider failures in a row or a gate refusal.
  report     before / after from the snapshot, the ledger and the new Active list.

The paid stages (experiment_partial_strong_run.py) need the worktree's `data` to be the real data folder (a directory link; the stage checks it), because
every step resolves its paths from the code root.

Reads only. No model call here. Prints counts, never an id, title or text (the stage files hold ids; they stay in the git-ignored data folder).

Usage: .venv/bin/python scripts/experiment_partial_strong.py snapshot|sample|ageout [--tag NAME] [--seed N] [--n N]
"""

from __future__ import annotations

import argparse
import json
import os
import random
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
os.environ.setdefault("HOLOJOB_AI_DIR", str(DATA / "ai"))
for sub in ("cv_analysis", "llm", "job_scoring", "job_discovery"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

sys.path.insert(0, str(ROOT / "scripts"))
import ai_gate  # noqa: E402
import backlog_rows  # noqa: E402
import job_history  # noqa: E402
import pasted_descriptions  # noqa: E402
from atomic_write import make_private_dirs, write_private_text  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

JOBS = DATA / "jobs" / "discovered_jobs.json"
SCORED = DATA / "jobs" / "scored_jobs.json"
MANUAL = DATA / "jobs" / "manual_jobs.json"
KEPT = DATA / "jobs" / "rescored_kept.json"
OUT = DATA / "analytics" / "experiments"
BANDS = (("70-74", 70, 74), ("75-79", 75, 79), ("80+", 80, 10**6))
OVERLAY = pasted_descriptions.load(pasted_descriptions.path_for(JOBS))
READ_CLASSES = ("target", "adjacent")


def band_of(score: float) -> str | None:
    return next((name for name, lo, hi in BANDS if lo <= score <= hi), None)


def active_detail() -> list[dict]:
    done = subprocess.run([str(ROOT / "scripts" / "node-sandbox"), "node", "scripts/list-active-groups.js", "--root", str(DATA.parent), "--detail"],
                          cwd=ROOT, capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit("could not build the Active list: " + done.stderr.strip()[:200])
    return json.loads(done.stdout)


def load_scored() -> dict[str, dict]:
    return {str(r["jobId"]): r for r in read_store(SCORED)["jobs"]}


def list_ids() -> set[str]:
    doc = json.loads(JOBS.read_text(encoding="utf-8"))
    return {str(j.get("jobId")) for j in (doc.get("jobs") if isinstance(doc, dict) else doc) or []}


def steps_of(row: dict) -> dict:
    """Which paid steps an ad has, read off its scored row: a class (anything but 'not available'), facts from a reading, an engine answer."""
    cls = row.get("roleClass")
    has_class = cls not in (None, "not available")
    has_read = bool(row.get("llmFacts"))
    has_engine = (row.get("engineCoverage") or {}).get("status") == "answered"
    return {"roleClass": cls, "classified": has_class, "read": has_read, "engine": has_engine}


def missing_of(steps: dict) -> list[str]:
    """What the pipeline would still do for this ad. Reading and engine fill only exist for Target / Adjacent ads, so a classified 'other' ad misses nothing
    and an unclassified ad misses the class (what it needs after that is not known until it has one)."""
    if not steps["classified"]:
        return ["classification"]
    if steps["roleClass"] not in READ_CLASSES:
        return []
    return [name for name, have in (("reading", steps["read"]), ("engine", steps["engine"])) if not have]


def percentile_table(active_scores: dict[str, float]) -> dict[str, tuple[int, float]]:
    """id -> (rank, percentile) among the Active ads by score: rank = 1 + ads with a higher score; percentile = share of Active ads with a lower score."""
    values = sorted(active_scores.values())
    n = len(values)
    import bisect
    out = {}
    for job_id, score in active_scores.items():
        higher = n - bisect.bisect_right(values, score)
        lower = bisect.bisect_left(values, score)
        out[job_id] = (1 + higher, round(100 * lower / n, 2))
    return out


def stage_dir(tag: str) -> Path:
    path = OUT / tag
    make_private_dirs(path)
    return path


def build_snapshot(active: list[dict], scored: dict[str, dict], in_list: set[str]) -> dict:
    scores = {str(a["id"]): float(scored[str(a["id"])].get("matchScore") or 0) for a in active if str(a["id"]) in scored}
    ranks = percentile_table(scores)
    rows = []
    for a in active:
        job_id = str(a["id"])
        row = scored.get(job_id)
        if a.get("group") != "strong" or row is None:
            continue
        steps = steps_of(row)
        rows.append({"id": job_id, "score": scores[job_id], "band": band_of(scores[job_id]), "tier": a["group"], "rank": ranks[job_id][0], "percentile": ranks[job_id][1],
                     "ledgerOnly": job_id not in in_list, "provider": row.get("site") or row.get("source") or row.get("provider") or "unknown", "worked": bool(a.get("worked")),
                     "protectedAd": bool(a.get("protectedAd")), "historyState": a.get("historyState"), "closed": bool(a.get("closed")), "filtered": bool(a.get("filtered")),
                     "manualEntry": bool(a.get("manualEntry")), "hasText": bool((pasted_descriptions.effective(row, OVERLAY).get("description") or "").strip()),
                     "lastSeen": row.get("lastSeen"), **steps, "missing": missing_of(steps)})
    return {"takenAt": datetime.now(timezone.utc).isoformat(), "activeCount": len(active), "activeScores": scores, "strong": rows}


def cmd_snapshot(args) -> int:
    snap = build_snapshot(active_detail(), load_scored(), list_ids())
    rows = snap["strong"]
    path = stage_dir(args.tag) / "snapshot.json"
    write_private_text(path, json.dumps(snap))
    print(f"Active {snap['activeCount']}, Active Strong {len(rows)} (ledger-only {sum(r['ledgerOnly'] for r in rows)}); snapshot: {path}")
    for name, key in (("classified", "classified"), ("read", "read"), ("engine", "engine")):
        print(f"  has {name}: {sum(1 for r in rows if r[key])}")
    print("  by band:", {b: sum(1 for r in rows if r["band"] == b) for b, _, _ in BANDS})
    print("  roleClass:", dict(Counter(r["roleClass"] for r in rows)))
    print("  missing (pipeline view):", dict(Counter("+".join(r["missing"]) or "nothing" for r in rows)))
    return 0


def eligible(r: dict) -> bool:
    return (bool(r["missing"]) and r["hasText"] and not (r["worked"] or r["protectedAd"] or r["historyState"] or r["closed"] or r["filtered"] or r["manualEntry"]))


def systematic(pool: list[dict], k: int, rng: random.Random) -> list[dict]:
    """k ads from the pool in proportion to source: shuffle, order by source, take every (len/k)-th from a random start."""
    if k <= 0:
        return []
    if k >= len(pool):
        return list(pool)
    pool = sorted(rng.sample(pool, len(pool)), key=lambda r: r["provider"])
    step = len(pool) / k
    start = rng.random() * step
    return [pool[int(start + i * step)] for i in range(k)]


def allocate(sizes: dict, n: int) -> dict:
    """Largest-remainder proportional allocation of n over the strata."""
    total = sum(sizes.values())
    raw = {s: n * size / total for s, size in sizes.items()}
    out = {s: min(sizes[s], int(v)) for s, v in raw.items()}
    for s in sorted(raw, key=lambda s: raw[s] - int(raw[s]), reverse=True):
        if sum(out.values()) >= n:
            break
        if out[s] < sizes[s]:
            out[s] += 1
    return out


def cmd_sample(args) -> int:
    snap = json.loads((stage_dir(args.tag) / "snapshot.json").read_text(encoding="utf-8"))
    pop = [r for r in snap["strong"] if eligible(r)]
    strata: dict[tuple, list[dict]] = defaultdict(list)
    for r in pop:
        strata[(r["band"], r["ledgerOnly"])].append(r)
    rng = random.Random(args.seed)
    alloc = allocate({s: len(v) for s, v in strata.items()}, args.n)
    chosen = [r for s in sorted(strata) for r in systematic(strata[s], alloc[s], rng)]
    path = stage_dir(args.tag) / "sample.json"
    write_private_text(path, json.dumps({"seed": args.seed, "n": args.n, "ids": [r["id"] for r in chosen]}))

    def share(rows, key):
        c = Counter(key(r) for r in rows)
        return {k: f"{v} ({100 * v / len(rows):.0f}%)" for k, v in sorted(c.items(), key=lambda kv: -kv[1])}

    print(f"population: {len(pop)} Active Strong ads not fully processed, no owner work, with text (of {len(snap['strong'])} Active Strong); sample {len(chosen)} (seed {args.seed}); {path}")
    for label, key in (("band", lambda r: r["band"]), ("origin", lambda r: "ledger-only" if r["ledgerOnly"] else "job list"),
                       ("missing", lambda r: "+".join(r["missing"])), ("source", lambda r: r["provider"])):
        print(f"  {label}\n    population {share(pop, key)}\n    sample     {share(chosen, key)}")
    return 0


def parse_time(value) -> datetime | None:
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc)


def cmd_ageout(args) -> int:
    """How long the ledger-only candidates stay in Active. The screen's rule (allActs `seenRecently`, `historyStateOf`): an absent ad stays while
    now - lastSeen <= activeWindowDays, and leaves at once when its deadline has passed; a new sighting would move lastSeen (the ads here are the ones not seen)."""
    active = active_detail()
    scored = load_scored()
    ids = backlog_rows.select(JOBS, active, MANUAL, KEPT)
    window = ai_gate.load_settings().get("activeWindowDays") or 14
    now = datetime.now(timezone.utc)
    left, unknown, by_deadline = [], 0, 0
    for job_id in ids:
        row = scored.get(job_id) or {}
        seen = parse_time(row.get("lastSeen"))
        if seen is None:
            unknown += 1
            continue
        days = window - (now - seen).total_seconds() / 86400
        deadline = parse_time(row.get("expiresAt"))
        if deadline is not None and (deadline - now).total_seconds() / 86400 < days:
            days, by_deadline = (deadline - now).total_seconds() / 86400, by_deadline + 1
        left.append(days)
    print(f"candidates {len(ids)} (ledger-only, Active, Strong or Possible, with text); window {window} days after the last sighting; {unknown} without a usable lastSeen")
    for horizon in (1, 3, 7, 14):
        n = sum(1 for d in left if d <= horizon)
        print(f"  leave Active within {horizon:>2} days from now (no new sighting): {n} ({100 * n / len(left):.0f}%)")
    print(f"  already past the window or deadline: {sum(1 for d in left if d <= 0)}; the deadline decided for {by_deadline}")
    age = [window - d for d in left]
    print("  days since the last sighting, now: " + ", ".join(f"{label} {v:.1f}" for label, v in (("min", min(age)), ("median", sorted(age)[len(age) // 2]), ("max", max(age)))))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stage", choices=("snapshot", "sample", "ageout", "plan", "run", "report"))
    ap.add_argument("--tag", default="partial-strong-20261128")
    ap.add_argument("--seed", type=int, default=20261128)
    ap.add_argument("--n", type=int, default=60)
    ap.add_argument("--max-usd", type=float, default=0.20)
    ap.add_argument("--chunk", type=int, default=15)
    args = ap.parse_args()
    table = {"snapshot": cmd_snapshot, "sample": cmd_sample, "ageout": cmd_ageout}
    if args.stage not in table:  # the paid stages live beside this file
        import experiment_partial_strong_run as paid  # noqa: PLC0415
        table = {"plan": paid.cmd_plan, "run": paid.cmd_run, "report": paid.cmd_report}
    return table[args.stage](args)


if __name__ == "__main__":
    sys.exit(main())
