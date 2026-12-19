#!/usr/bin/env python3
"""Read-only measurement (owner brief 2026-12-11): the Matching walk's count against the Recommended view, on the real data.

No model call, no network, nothing written (except `--dump-settings`, which writes the numbers of Settings to a file you name). Counts only: no id,
title or company is printed. Sources:

  * the walk's side runs the walk's own functions over the stored answers: `jobops_fit.stamp` + `reading_rank_ids` (the order and the line),
    `same_posting.one_each` (one copy per posting), `enrich_jobs._Matching.counts` (what the walk counts toward its target, with matching on);
  * the list's side is `scripts/measure-recommended-list.js` (the route's own code path), read from a file;
  * the Active list's marks come from `scripts/list-active-groups.js --detail`, read from a file.

  scripts/node-sandbox node scripts/list-active-groups.js --detail > active.json
  .venv/bin/python scripts/measure_recommended_vs_walk.py --dump-settings scripts/.measure-settings.json
  scripts/node-sandbox node scripts/measure-recommended-list.js > list.json
  .venv/bin/python scripts/measure_recommended_vs_walk.py --active-json active.json --list-json list.json
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from pathlib import Path

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
os.environ.setdefault("HOLOJOB_AI_DIR", str(DATA / "ai"))
os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(DATA / "config"))  # the AI selection: without it no stored answer counts as current (the 196-of-200 error of 2026-12-14)
for sub in ("python", "python/job_scoring", "python/llm", "python/job_discovery"):
    sys.path.insert(0, str(CODE / sub))


def dump_settings(path: Path) -> None:
    import ai_gate

    settings = ai_gate.load_settings()
    numbers = {k: v for k, v in settings.items() if isinstance(v, (int, float, bool)) or v is None}
    path.write_text(json.dumps(numbers), encoding="utf-8")
    print(f"settings: {len(numbers)} numeric keys written to {path.name}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump-settings", type=Path)
    ap.add_argument("--active-json", type=Path)
    ap.add_argument("--list-json", type=Path)
    args = ap.parse_args()
    if args.dump_settings:
        dump_settings(args.dump_settings)
        return 0

    import ai_gate
    import enrich_jobs
    import jobops_fit
    import same_posting

    settings = ai_gate.load_settings()
    line, target, cuts = ai_gate.min_fit_score(settings), ai_gate.match_target(settings), ai_gate.match_thresholds(settings)
    print(f"settings read: minFitScore={line}, matchTarget={target}, match thresholds high/main={cuts[0]}/{cuts[1]}, allowQualification={settings.get('allowQualification')}")

    detail = {str(x["id"]): x for x in json.loads(args.active_json.read_text(encoding="utf-8"))}
    lst = json.loads(args.list_json.read_text(encoding="utf-8"))
    recommended, active_all = [str(i) for i in lst["recommended"]], {str(i) for i in lst["all"]}
    protected = {i for i, d in detail.items() if d.get("ownerProtected") or d.get("protectedAd")}
    applied = {i for i, d in detail.items() if d.get("applied")}
    print(f"Active list: {len(detail)} ads ({len(active_all)} in All active); protected (Applied, Saved, Keep) {len(protected)}, applied {len(applied)}")

    # --- the walk's side -------------------------------------------------------------------------------------------------------------------------
    scored = DATA / "jobs" / "scored_jobs.json"
    rows = jobops_fit.scored_rows(scored)
    argsns = argparse.Namespace(profile=DATA / "profile" / "candidate-profile.json", intelligence=DATA / "intelligence" / "candidate-intelligence.json", store=DATA / "cache" / "jobops-fit.json", scored=scored)
    ctx, _profile, _selection = jobops_fit._context(argsns)
    if ctx is None:
        print("no profile or intelligence: the walk's side cannot be read")
        return 1
    jobops_fit.stamp(rows, ctx, jobops_fit.read_store(argsns.store))
    active_before = {i for i, d in detail.items() if d.get("group") != "closed"}  # the walk's old rule: only closed was left out
    active_open = {i for i, d in detail.items() if d.get("group") != "closed" and not d.get("windowExcluded")}  # one rule with the window (owner decision 2026-12-14)
    by_reason = Counter(d.get("windowExcluded") for d in detail.values() if d.get("windowExcluded"))
    print(f"the window's own state exclusion in the Active list: {dict(by_reason)}")
    rank_ids = jobops_fit.reading_rank_ids(rows, line, active_open)
    by_id = {str(r.get("jobId")): r for r in rows}
    queue = [(n, by_id[i]) for n, i in enumerate(rank_ids) if i not in protected]  # the `rank` group: protected ads went first and take no place
    queue, copies = same_posting.one_each(queue, lambda item: item[1])
    ns = argparse.Namespace(jobs=DATA / "jobs" / "discovered_jobs.json", intelligence=argsns.intelligence, qualify=True, model=None, provider=None)
    matching = enrich_jobs._Matching(ns)
    read = counted = unread = 0
    walk_counted: list[str] = []
    for _, job in queue:
        if not enrich_jobs.has_current_facts(job):
            unread += 1
            continue
        read += 1
        if matching.counts(job):
            walk_counted.append(str(job["jobId"]))
    first = walk_counted[:target] if target >= 1 else walk_counted
    # the old rule, for the before / after: the same walk over the rank list that only left closed ads out
    old_queue = [(n, by_id[i]) for n, i in enumerate(jobops_fit.reading_rank_ids(rows, line, active_before)) if i not in protected]
    old_counted = [str(j["jobId"]) for _, j in old_queue if enrich_jobs.has_current_facts(j) and matching.counts(j)]
    old_first = old_counted[:target] if target >= 1 else old_counted
    print(f"WALK BEFORE (old rule, closed only left out): queue {len(old_queue)}, counted {len(old_counted)}, first {target}: {len(old_first)}; of those counted, in a window-excluded state: "
          f"{dict(Counter(detail[i].get('windowExcluded') for i in old_counted if detail.get(i, {}).get('windowExcluded')))}")
    unread_new = len([1 for _, j in queue if not enrich_jobs.has_current_facts(j)])
    print(f"WALK queue unread ads (a read each when reached): after {unread_new}, before {len([1 for _, j in old_queue if not enrich_jobs.has_current_facts(j)])}")
    print()
    print(f"WALK: rank list {len(rank_ids)} ads (open, at or above {line}, Active); without protected ads {len(rank_ids) - len([i for i in rank_ids if i in protected])}; one copy per posting {len(queue)} ({len(copies)} copies left out)")
    print(f"WALK: with current facts {read}, without {unread}; counted toward the target (matched high or main): {len(walk_counted)}; the walk stops at the first {target}: {len(first)}")

    # --- the list's side --------------------------------------------------------------------------------------------------------------------------
    shown = [i for i in recommended]
    shown_counted = [i for i in shown if i not in protected]
    print()
    print(f"LIST: Recommended shows {len(shown)} ads; Saved or Keep among them {len(shown) - len(shown_counted)}; excluding Saved and Keep {len(shown_counted)}")

    walk_set, list_set = set(first), set(shown_counted)
    print(f"BOTH: in the walk's first {target} and in Recommended: {len(walk_set & list_set)}; only in the walk's {len(walk_set - list_set)}; only in Recommended {len(list_set - walk_set)}")

    # the cause of every gap
    def why_not_listed(i: str) -> str:
        d, r = detail.get(i), by_id.get(i, {})
        if d is None:
            return "not in the Active list (muted, off the period, or not a list row)"
        if i in applied:
            return "Applied (History only)"
        if d.get("group") == "closed" or d.get("closed"):
            return "closed in the list"
        if r.get("blockedBy") or r.get("applyRecommendation") == "Blocked":
            return "Blocked in the scored view"
        score = r.get("jobopsScore")
        if not isinstance(score, int) or score < line:
            return "job-ops score missing or under minFitScore in the scored view"
        if r.get("qualification") != "matched":
            return f"scored view says qualification={r.get('qualification')!r}, the walk's live answer says matched"
        return "matched in the scored view too: outside the first N of the list's own rank (order or duplicates)"

    print("GAP walk-only ads, by cause:", dict(Counter(why_not_listed(i) for i in walk_set - list_set)))

    def why_not_walked(i: str) -> str:
        r = by_id.get(i, {})
        if i not in set(rank_ids):
            return "not in the walk's rank list (closed, Blocked unread, or under the line)"
        if i in {str(j["jobId"]) for _, j in queue}:
            if i in walk_counted:
                return f"counted by the walk but past its first {target}"
            return "in the walk's queue, not counted (no current facts, or no matched high/main answer now)"
        return "a copy of another posting (one copy per posting)"

    print("GAP list-only ads, by cause:", dict(Counter(why_not_walked(i) for i in list_set - walk_set)))

    # the ads of the two gaps, by id and the fields that decide (no text)
    for label, ids in (("walk-only", walk_set - list_set), ("list-only", list_set - walk_set)):
        for i in sorted(ids):
            r, d = by_id.get(i, {}), detail.get(i, {})
            print(f"  {label} {i}: jobops={r.get('jobopsScore')} current={r.get('jobopsCurrent')} match={r.get('matchPercent')} q={r.get('qualification')} closed={r.get('isClosed')} state={d.get('historyState')} group={d.get('group')} firstSeen={str(r.get('firstSeen'))[:10]} rankPos={rank_ids.index(i) if i in rank_ids else None} walkPos={first.index(i) if i in first else None} listPos={shown.index(i) if i in shown else None}")

    # --- minFitScore -----------------------------------------------------------------------------------------------------------------------------
    open_active = [by_id[i] for i in active_open if i in by_id and i not in protected and i not in applied]
    matched = [r for r in open_active if r.get("qualification") == "matched" and isinstance(r.get("matchPercent"), int) and r["matchPercent"] >= cuts[1]]
    under = [r for r in matched if not (isinstance(r.get("jobopsScore"), int) and r["jobopsScore"] >= line)]
    noscore = [r for r in under if not isinstance(r.get("jobopsScore"), int)]
    print()
    print(f"minFitScore {line}: open Active ads (not protected, not applied) matched at {cuts[1]}% or more: {len(matched)}; of them under the line: {len(under)} ({len(noscore)} with no job-ops score); the rest are above it: {len(matched) - len(under)}")
    print(f"list totals: Recommended {lst['totals']['recommended']}, All active {lst['totals']['all']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
