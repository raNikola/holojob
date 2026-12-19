#!/usr/bin/env python3
"""Rule A simulation (owner brief 2026-11-28): what the backlog pass would send if the ledger-only ads of the Active list became paid candidates.

Read only. No model call, no network, no write, no copy of data: the real files are opened in place and only counts, ids-free totals and USD figures are
printed (never a title, text or id). The candidates are `run_budget.backlog_candidates`, the same function Re-scrape uses, over the Active list as the screen's
own code builds it (`scripts/list-active-groups.js --detail`); classification is `classify_new.plan` on the real class store, reading is the checks
`enrich_jobs` makes (stored facts fingerprint, allowed places, the class), the engine is read off the scored rows (no engine plan is replayed). Costs are the
real per-ad costs of the AI ledger (sum of the result rows of an ad's allowed calls, per feature): median and 90th percentile.

Usage: .venv/bin/python scripts/simulate_backlog_rule_a.py [--active-json FILE]   (FILE: the output of `list-active-groups.js --detail`)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
os.environ.setdefault("HOLOJOB_AI_DIR", str(DATA / "ai"))
for sub in ("cv_analysis", "llm", "job_scoring", "job_discovery"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import ai_gate  # noqa: E402
import backlog_rows  # noqa: E402
import classify_new  # noqa: E402
import enrich_jobs  # noqa: E402
import job_history  # noqa: E402
import pasted_descriptions  # noqa: E402
from match_engine import fit3  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

JOBS = DATA / "jobs" / "discovered_jobs.json"
SCORED = DATA / "jobs" / "scored_jobs.json"
MANUAL = DATA / "jobs" / "manual_jobs.json"
KEPT = DATA / "jobs" / "rescored_kept.json"
INTELLIGENCE = DATA / "intelligence" / "candidate-intelligence.json"
RUNS = DATA / "analytics" / "runs"
FEATURES = {"classification": "fit3-classify", "reading": "enrichment", "engine": "evidence-matcher"}


def active_detail(path: str | None) -> list[dict]:
    if path:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    done = subprocess.run([str(ROOT / "scripts" / "node-sandbox"), "node", "scripts/list-active-groups.js", "--root", str(DATA.parent), "--detail"],
                          cwd=ROOT, capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit("could not build the Active list (run list-active-groups.js --detail and pass --active-json): " + done.stderr.strip()[:200])
    return json.loads(done.stdout)


def per_ad_costs() -> dict[str, list[float]]:
    """{ledger feature: the cost of each ad that was paid for under it}: the result rows of the allowed calls, summed per ad."""
    rows = ai_gate.read_ledger()
    calls = {r["id"]: (r.get("feature"), str(r.get("jobId") or "")) for r in rows
             if r.get("type") == "call" and r.get("decision") == "allowed" and r.get("jobId")}
    total: dict[tuple, float] = defaultdict(float)
    for r in rows:
        if r.get("type") == "result" and r.get("ok", True) and r.get("id") in calls:
            total[calls[r["id"]]] += float(r.get("cost") or 0)
    out: dict[str, list[float]] = defaultdict(list)
    for (feature, _), cost in total.items():
        if cost > 0:
            out[feature].append(cost)
    return out


def p90(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, math.ceil(0.9 * len(ordered)) - 1)] if ordered else 0.0


def run_loads() -> list[dict]:
    """Per past Re-scrape: what the new and existing groups handled (done per step), and what waited in the backlog group."""
    out = []
    for path in sorted(RUNS.glob("*.json")):
        try:
            paid = json.loads(path.read_text(encoding="utf-8")).get("paid")
        except (OSError, ValueError):
            continue
        groups = (paid or {}).get("groups") or {}
        if not groups or not (paid.get("limits")):
            continue
        done = {step: sum(((groups.get(g) or {}).get(step) or {}).get("done") or 0 for g in ("new", "existing")) for step in FEATURES}
        waiting = sum(((groups.get("backlog") or {}).get(step) or {}).get("waiting") or 0 for step in ("classification", "reading"))
        out.append({"name": path.stem[:15], "done": done, "backlogWaiting": waiting, "spent": paid.get("spentUsd"), "ads": paid.get("ads"), "limits": paid.get("limits")})
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--active-json")
    args = ap.parse_args()

    active = active_detail(args.active_json)
    tier_of = {str(r["id"]): r["group"] for r in active}
    ids = backlog_rows.select(JOBS, active, MANUAL, KEPT)
    rows = backlog_rows.rows(JOBS, set(ids))
    by_tier = Counter(tier_of[i] for i in ids)
    settings = ai_gate.load_settings()
    limit_usd, limit_ads = settings.get("runLimitUsd"), settings.get("runLimitAds")
    print(f"Active list {len(active)} ads: Strong {sum(1 for r in active if r['group'] == 'strong')}, Possible {sum(1 for r in active if r['group'] == 'possible')}")
    print(f"rule A candidates (ledger-only, Active, Strong or Possible, no history state, no owner work, stored text): {len(ids)}  "
          f"(Strong {by_tier['strong']}, Possible {by_tier['possible']}); rows built {len(rows)}")
    print(f"limits today: ${limit_usd} and {limit_ads} ads per scan; engine fill allowed: {settings.get('allowEngineFill')}; retries for an unusable class: {ai_gate.classify_retries(settings)}")

    scored = {str(r["jobId"]): r for r in read_store(SCORED)["jobs"]}
    prefs = (json.loads(INTELLIGENCE.read_text(encoding="utf-8")).get("jobFitPreferences")) or {}
    ledger = job_history.load(job_history.ledger_path(JOBS), read_only=True).get("jobs") or {}
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(JOBS))
    store_path = DATA / "cache" / "fit3.json"  # not role_class.store_path(): that is under the code root, which has no data in a worktree
    _, entries = classify_new.read_store(store_path)
    retries = classify_new.read_retries(classify_new.retries_path(store_path))

    tier_n = lambda ids_: {t: sum(1 for i in ids_ if tier_of.get(str(i)) == t) for t in ("strong", "possible")}  # noqa: E731
    with fit3.production_candidate():
        roles, comps = fit3.load_roles(), fit3.closed_competencies("product")
        plan = classify_new.plan(rows, entries, roles, comps, retries, ai_gate.classify_retries(settings))
        todo_ids = [str(r.get("jobId")) for _, r in plan["todo"]]
        retry_ids = [str(r.get("jobId")) for k, r in plan["todo"] if k in plan["retry"]]
        fresh_ids = [i for i in todo_ids if i not in set(retry_ids)]
        classes: dict[str, str] = {}
        for row in rows:
            copy = dict(row)
            fit3.role_labels([copy], entries, roles, comps)
            classes[str(row["jobId"])] = copy["roleClass"]

    print("\n== classification (no entry, plus a retry of an unusable entry; one call per class key)")
    print(f"   candidates {len(todo_ids)}: no entry {len(fresh_ids)} {tier_n(fresh_ids)}; retry of an entry that anchors no class {len(retry_ids)} {tier_n(retry_ids)}")
    print(f"   not candidates: already classed {plan['classed']}, unusable and out of retries {len(plan['anchoringFailed'])}, no text {plan['noText']}")
    known = [c for c in classes.values() if c not in ("not available", None)]
    p_read = sum(1 for c in known if c in ("target", "adjacent")) / len(known) if known else None
    if p_read is None:
        known_all = [r.get("roleClass") for r in scored.values() if r.get("roleClass") not in ("not available", None)]
        p_read = sum(1 for c in known_all if c in ("target", "adjacent")) / max(1, len(known_all))
        print(f"   share Target/Adjacent: {p_read:.2f} (no candidate is classified: the whole scored list)")
    else:
        print(f"   share Target/Adjacent among the {len(known)} classified candidates: {p_read:.2f}")

    def unread(i: str) -> bool:
        entry = ledger[i]
        job = pasted_descriptions.effective({**entry["job"], "jobId": i}, overlay)
        return (entry.get("llmFacts") or {}).get("_fingerprint") != enrich_jobs._fingerprint(job)

    def outside(i: str) -> bool:
        entry = ledger[i]
        return bool(enrich_jobs.outside_allowed_before_enrichment(pasted_descriptions.effective({**entry["job"], "jobId": i}, overlay), prefs))

    unread_ids = [i for i in ids if unread(i) and not outside(i)]
    read_sure = [i for i in unread_ids if classes.get(i) in ("target", "adjacent")]
    read_maybe = [i for i in unread_ids if classes.get(i) in ("not available", None)]
    print("\n== reading (Target / Adjacent, unread, inside the allowed places)")
    print(f"   certain {len(read_sure)} {tier_n(read_sure)} (already classed Target / Adjacent); after classification about {round(len(read_maybe) * p_read)} of "
          f"{len(read_maybe)} not classified yet; already read {len(ids) - len(unread_ids)}")
    # engine: the scored row carries engineCoverage; not_evaluated = read, requirements present, no current answer
    eng_sure = [i for i in ids if (scored.get(i, {}).get("engineCoverage") or {}).get("status") == "not_evaluated"]
    read_total = len(read_sure) + round(len(read_maybe) * p_read)
    have_req = [i for i in ids if (ledger[i].get("llmFacts") or {}).get("requirements")]
    p_req = 1.0
    eng_after = round(read_total * p_req)
    print("\n== engine fill (Strong / Possible with requirements and no current answer)")
    print(f"   certain {len(eng_sure)} {tier_n(eng_sure)} (read, no answer); after reading about {eng_after} more (assuming every read ad yields requirements); "
          f"ads with stored requirements now {len(have_req)}")

    costs = per_ad_costs()
    stat = {step: (statistics.median(costs[f]), p90(costs[f]), len(costs[f])) for step, f in FEATURES.items() if costs.get(f)}
    print("\n== real cost per ad from the ledger (USD; median, p90, ads paid)")
    for step, (m, q, n) in stat.items():
        print(f"   {step:15} median {m:.4f}  p90 {q:.4f}  over {n} ads")
    n_cls, n_read, n_eng = len(todo_ids), len(read_sure) + round(len(read_maybe) * p_read), len(eng_sure) + eng_after
    low = n_cls * stat["classification"][0] + n_read * stat["reading"][0] + n_eng * stat["engine"][0]
    high = n_cls * stat["classification"][1] + n_read * stat["reading"][1] + n_eng * stat["engine"][1]
    print(f"\n== estimated cost to drain the rule A candidates once: ${low:.2f} (medians) to ${high:.2f} (p90); calls: classification {n_cls}, reading {n_read}, engine {n_eng}")
    for t in ("strong", "possible"):
        share = by_tier[t] / max(1, len(ids))
        print(f"   {t}: about {share:.0%} of it (${low * share:.2f} to ${high * share:.2f})")

    loads = run_loads()
    print(f"\n== scans to drain at ${limit_usd} / {limit_ads} ads per scan, new and existing ads first ({len(loads)} past Re-scrapes with a run limit)")
    if not loads or not limit_usd or not limit_ads:
        print("   no past run with limits, or no limit set: not estimated")
        return 0
    for l in loads:
        load_ads = max(l["done"].values()) if l["done"] else 0
        load_usd = sum(l["done"][s] * stat[s][0] for s in l["done"] if s in stat)
        print(f"   {l['name']}: new+existing done {l['done']}, about {load_ads} ads and ${load_usd:.2f} at median cost; old backlog waiting {l['backlogWaiting']}; run record spent ${l['spent']}")

    def loadf(l):
        return max(l["done"].values()), sum(l["done"][s] * stat[s][0] for s in l["done"] if s in stat)

    def scans(total_ads: int, total_usd: float, load: tuple) -> str:
        ads_cap, usd_cap = limit_ads - load[0], limit_usd - load[1]
        if ads_cap <= 0 or usd_cap <= 0.01:
            return "never, the new and existing ads use the whole limit; "
        return str(max(math.ceil(total_ads / ads_cap), math.ceil(total_usd / usd_cap))) + " scans"

    ordered = sorted(loads, key=lambda l: loadf(l)[1])
    light, typical, heavy = loadf(ordered[0]), loadf(ordered[len(ordered) // 2]), loadf(ordered[-1])
    waiting_ahead = loads[-1]["backlogWaiting"]
    extra_ads = waiting_ahead
    extra_usd_hi = waiting_ahead * (stat["classification"][1] + stat["reading"][1])
    print(f"   light load (${light[1]:.2f} a scan, medians, rule A ads only): {scans(len(ids), low, light)}")
    print(f"   typical load (${typical[1]:.2f} a scan, medians): {scans(len(ids), low, typical)}")
    print(f"   typical load, p90 costs, and the {waiting_ahead} older backlog ads that waited at the last run go first: {scans(len(ids) + extra_ads, high + extra_usd_hi, typical)}")
    print(f"   heavy load (${heavy[1]:.2f} a scan, p90 costs, older backlog first): {scans(len(ids) + extra_ads, high + extra_usd_hi, heavy)}")
    print("   (a scan with no new ads would need about " + f"{math.ceil(low / limit_usd)} to {math.ceil(high / limit_usd)} scans for the money alone; the {limit_ads}-ad limit is not the binding one;"
          " new ads and their cost vary scan to scan)")
    month = ai_gate.totals(None, settings)["thisMonth"]["cost"]
    print(f"   money check: the month's AI budget is ${settings.get('monthlyLimit')}, ${month:.2f} spent so far; the daily budget is ${settings.get('dailyLimit')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
