#!/usr/bin/env python3
"""Replay the extra-search ranking (python/job_discovery/search_yield.py) on one finished run, offline. Read only, no request, no write.

    .venv/bin/python scripts/replay-extra-search-ranking.py [--run RUNID] [--budget N] [--staging-dir DIR]

History is every run record that started BEFORE the replayed run (the replayed run itself is never used to rank, so what it returned is
a fair test). The pieces are the countries of every capped search of that run that was cut by location; the ranking picks `budget` of them,
as the provider would, and the result is set beside what the run actually searched.

Prints terms, places and counts only. With --staging-dir (the run's folder under data/jobs/staging, plus its ledger-before file beside it) the
unique and the new ads of the pieces that ran are counted by id; ids are never printed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "python" / "job_discovery"), str(ROOT / "python" / "job_discovery" / "providers"), str(ROOT / "python" / "job_scoring"), str(ROOT / "python")]

import discovery_config  # noqa: E402
import run_log  # noqa: E402
import search_split  # noqa: E402
import search_yield  # noqa: E402


def pieces_of(record: dict, settings: dict) -> list[tuple[str, list[str]]]:
    """[(term, countries)] for every capped base search of the run that is cut by location, in the provider's order."""
    source = next(s for s in record["sources"] if s["name"] == "jobspy")
    from providers import jobspy_provider
    geography = jobspy_provider._geography_path()
    out = []
    for row in source["searches"]:
        if row["kind"] == "base" and row["state"] == "capped" and row.get("splitBy") == "location":
            out.append((row["term"], search_split.location_children(row["location"], settings, geography)))
    return out


def actual_pieces(record: dict) -> dict[tuple[str, str], dict]:
    source = next(s for s in record["sources"] if s["name"] == "jobspy")
    rows = source["searches"]
    return {(r["term"], r["location"]): r for r in rows if r["kind"] == "split" and rows[r["parent"]].get("splitBy") == "location"}


def staged_ads(staging: Path) -> dict[str, set[str]]:
    """{"term @ place": ad ids kept} of the jobspy part of a staging folder."""
    found: dict[str, set[str]] = {}
    for line in (staging / "jobspy.jsonl").read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        if "part" in row:
            found[row["part"]] = {job["jobId"] for job in row["jobs"] if job.get("jobId")}
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--run", help="run id (default: the latest finished run with narrower LinkedIn searches)")
    parser.add_argument("--budget", type=int)
    parser.add_argument("--staging-dir", type=Path)
    args = parser.parse_args()

    settings, _ = discovery_config.load()
    budget = args.budget if args.budget is not None else int(settings["maxExtraSearchesPerRun"])
    records = run_log.records()

    def has_pieces(r):
        s = next((s for s in r["sources"] if s["name"] == "jobspy"), None)
        return bool(s and any(x["kind"] == "split" for x in s.get("searches") or []))

    target = next((r for r in sorted(records, key=lambda r: r["startedAt"], reverse=True) if (r["runId"] == args.run if args.run else has_pieces(r) and r["status"] not in ("running", "interrupted"))), None)
    if target is None:
        print("no such run with narrower LinkedIn searches")
        return 1
    history = search_yield.observations(records, before=target["startedAt"])
    print(f"history signal: {sum(o.signal == 'new' for o in history)} counted as new, {sum(o.signal == 'kept' for o in history)} as kept")
    print(f"replayed run {target['runId']}; history: {len(history)} narrower searches of {len({o.started for o in history})} earlier runs; budget {budget}")

    def ranker():
        return search_yield.Ranker(history, budget=budget, coverage_slots=settings["extraSearchCoverageSlots"], recheck_slots=settings["extraSearchRecheckSlots"],
                                   low_yield_kept=settings["extraSearchLowYieldKept"], repeat_decay=settings["extraSearchRepeatDecay"])

    # The pool, in the provider's order: each group starts at its own point of the country list (golden ratio).
    groups = []
    for number, (term, countries) in enumerate(pieces_of(target, settings)):
        start = int(number * 0.6180339887 * len(countries)) % len(countries) if countries else 0
        groups.append({"order": number, "served": 0, "term": term, "pieces": [(term, place) for place in countries[start:] + countries[:start]]})
    rank, picks = ranker(), []
    for _ in range(budget):
        candidates = [search_yield.Candidate(t, p, 1, g["served"], g["order"], (g, (t, p))) for g in groups for t, p in g["pieces"]]
        if not candidates:
            break
        chosen, why, value = rank.choose(candidates)
        group, piece = chosen.ref
        group["pieces"].remove(piece)
        group["served"] += 1
        picks.append((piece, why, value))

    actual = actual_pieces(target)
    actual_expected = ranker()  # the same model, scored on what the run really searched (no repeat decay: a calibration of the estimate itself)
    ran = [piece for piece in actual]
    est_of_actual = [actual_expected.estimate(t, p) for t, p in ran]
    ids = {}
    if args.staging_dir:
        ids = staged_ads(args.staging_dir)
        ledger_file = args.staging_dir.with_name(args.staging_dir.name + ".ledger-before.json")
        old = set(json.loads(ledger_file.read_text(encoding="utf-8"))["jobs"]) if ledger_file.exists() else set()

    print("\nWhat the run searched (the old rotation): %d narrower searches" % len(ran))
    print("  kept (sum over searches): %d; expected by the history model: %.0f" % (sum(actual[k]["kept"] for k in ran), sum(est_of_actual)))
    if ids:
        union = set().union(*(ids.get(f"{t} @ {p}", set()) for t, p in ran))
        print("  unique kept ads: %d, of them new to the ledger: %d" % (len(union), len(union - old)))
        print("  places that returned 0 kept: %d; 4 or fewer: %d" % (sum(1 for k in ran if actual[k]["kept"] == 0), sum(1 for k in ran if actual[k]["kept"] <= 4)))

    print("\nWhat the ranking would have picked (%d):" % len(picks))
    seen, observed_kept, observed_n = {}, 0, 0
    for (term, place), why, value in picks:
        row = actual.get((term, place))
        seen[place] = seen.get(place, 0) + 1
        tail = f"ran then: kept {row['kept']}" if row else "not observed (the run did not search it)"
        print(f"  {why:9} expected {value:5.1f}  {term} @ {place}  [{tail}]")
        if row:
            observed_kept += row["kept"]
            observed_n += 1
    print("  expected kept (sum, with the repeat decay): %.0f; places: %d distinct" % (sum(v for _, _, v in picks), len(seen)))
    print("  of the picks, %d were really searched then: kept %d (expected %.0f for those)" % (observed_n, observed_kept, sum(v for (t, p), _, v in picks if (t, p) in actual)))
    reasons = {}
    for _, why, _ in picks:
        reasons[why] = reasons.get(why, 0) + 1
    print("  by reason:", reasons)
    zero_then = [k for k in ran if actual[k]["kept"] == 0]
    print("  of the %d searches that returned 0 then, the ranking picks %d (re-check slots only: %s)" % (len(zero_then), sum(1 for (t, p), _, _ in picks if (t, p) in zero_then), sum(1 for (t, p), w, _ in picks if (t, p) in zero_then and w != search_yield.YIELD)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
