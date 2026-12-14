#!/usr/bin/env python3
"""Isolated JobOps score of the ATS pilot's relevant ads (owner approved 2026-12-14). A MEASUREMENT: no source is enabled, nothing is written under data/.

  prepare  re-read the pilot's boards (the pilot's own requests: one GET per board, the same URLs, a polite delay), rebuild the pilot's "new, passes the filters, looks
           relevant by title" set, drop what is already in the ledger (job id, URL, or the same company key and title), and write the rest as a scored-list file
           with the ad text into a scratch directory, plus `meta.json` (group, platform, slug, company per id). No model call.
  score    the existing JobOps mechanism (`python/job_scoring/jobops_fit.py`, same prompt, same configuration) over that scratch list. The answer store, its journal, the AI
           gate's usage ledger (a COPY of the real one, so the owner's daily and monthly limits still count), the settings (a copy) and the pipeline lock all live in the scratch
           directory; no run record is written. Without `--confirm` it only estimates. `--max-usd` and `--max-ads` are required.
  report   the distribution and the comparison with the weakest ad of the Recommended window, from the scratch store and the read-only list measurement.

    .venv/bin/python scripts/ats_pilot_jobops.py prepare --inventory INV.json --active ACTIVE.json --dir SCRATCH
    .venv/bin/python scripts/ats_pilot_jobops.py score --dir SCRATCH --max-usd 0.05 --max-ads 32 [--confirm]
    .venv/bin/python scripts/ats_pilot_jobops.py report --dir SCRATCH --active-json ACTIVE_DETAIL.json --list-json LIST.json
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/srv/holojob/data")
for sub in ("python", "python/job_scoring", "python/llm", "python/job_discovery", "python/job_discovery/providers", "scripts"):
    sys.path.insert(0, str(CODE / sub))
sys.dont_write_bytecode = True


def _pilot():
    spec = importlib.util.spec_from_file_location("pilot_ats_boards", CODE / "scripts" / "pilot_ats_boards.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["pilot_ats_boards"] = module
    spec.loader.exec_module(module)
    return module


def _outside_data(path: Path) -> Path:
    path = path.resolve()
    if path == DATA or DATA in path.parents:
        raise SystemExit("the scratch directory must not be under data/")
    return path


def prepare(args) -> int:
    p = _pilot()
    scratch = _outside_data(args.dir)
    scratch.mkdir(parents=True, exist_ok=True)
    from discovery_common import load_intelligence, resolve_search_config
    from providers import role_filter
    from providers.base_provider import split_by_filter

    inventory = json.loads(args.inventory.read_text(encoding="utf-8"))
    boards, _ = p.select_boards(inventory)
    config = resolve_search_config(load_intelligence(DATA / "intelligence" / "candidate-intelligence.json"), country=None, locations=None)
    ledger = json.loads((DATA / "jobs" / "job_history.json").read_text(encoding="utf-8"))["jobs"]
    ids, urls, copies = p.ledger_index(ledger)
    rows, meta, dropped, relevant_total = [], {}, Counter(), 0
    for n, b in enumerate(boards[: args.max_requests]):
        if n:
            time.sleep(args.delay)
        postings, status, error = p.fetch(b["platform"], b["slug"])
        if postings is None:
            print(f"{b['platform']}/{b['slug']}: not read ({error})")
            continue
        jobs = p.normalize(b["platform"], b["slug"], b["company"], postings)
        distinct = {j["jobId"]: j for j in jobs}
        new = {i: j for i, j in distinct.items() if i not in ids and (j.get("jobUrl") or "").strip().rstrip("/").lower() not in urls}
        kept, _ = split_by_filter(list(new.values()), config["search_terms"], config["locations"], config["remote_filters"], config["country"])
        relevant = [j for j in kept if role_filter.role_tier(j["title"])[0] in (role_filter.TARGET, role_filter.NEAR)]
        company = p.company_key.key_of({"company": b["company"], "companyKey": b["companyKey"]})
        for j in relevant:
            relevant_total += 1
            if (company, re.sub(r"[^a-z0-9]", "", j["title"].lower())) in copies:
                dropped["same company and title as a ledger ad"] += 1
                continue
            if not (j.get("description") or "").strip():
                dropped["no ad text"] += 1
                continue
            rows.append(j)
            meta[str(j["jobId"])] = {"group": b["group"], "platform": b["platform"], "slug": b["slug"], "company": b["company"]}
    # one copy of a posting across boards (same company and title) is scored once
    seen, unique = set(), []
    for j in rows:
        k = (meta[str(j["jobId"])]["company"], re.sub(r"[^a-z0-9]", "", j["title"].lower()))
        if k in seen:
            dropped["same company and title twice in the set"] += 1
            continue
        seen.add(k)
        unique.append(j)
    (scratch / "scored.json").write_text(json.dumps({"meta": {"scratch": True}, "jobs": unique}, ensure_ascii=False), encoding="utf-8")
    (scratch / "discovered_jobs.json").write_text(json.dumps({"jobs": []}), encoding="utf-8")
    (scratch / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"boardsRead": min(len(boards), args.max_requests), "relevantFound": relevant_total, "dropped": dict(dropped), "toScore": len(unique)}, indent=1))
    return 0


def score(args) -> int:
    scratch = _outside_data(args.dir)
    ai = scratch / "ai"
    ai.mkdir(parents=True, exist_ok=True)
    for name in ("settings.json", "usage-ledger.jsonl"):  # copies: the gate's limits count the owner's real usage, and nothing is written back
        if (DATA / "ai" / name).exists() and not (ai / name).exists():
            shutil.copyfile(DATA / "ai" / name, ai / name)
    os.environ["HOLOJOB_AI_DIR"] = str(ai)
    os.environ["HOLOJOB_PIPELINE_LOCK"] = str(scratch / ".pipeline.lock")
    os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(DATA / "config"))  # the AI selection (read only)
    os.environ.setdefault("HOLOJOB_SECRETS_DIR", str(DATA / "secrets"))  # the provider's key, read by the gate; never printed
    import jobops_fit

    jobops_fit.WRITE_RECORD = False  # no run record (it would be written under data/)
    argv = ["--scored", str(scratch / "scored.json"), "--store", str(scratch / "jobops-fit.json"), "--ledger-jobs", str(scratch / "discovered_jobs.json"),
            "--profile", str(DATA / "profile" / "candidate-profile.json"), "--intelligence", str(DATA / "intelligence" / "candidate-intelligence.json"),
            "--max-usd", str(args.max_usd), "--max-ads", str(args.max_ads), "--workers", "2"]
    if args.confirm:
        argv.append("--confirm")
    return jobops_fit.main(argv)


def report(args) -> int:
    import jobops_fit

    scratch = _outside_data(args.dir)
    meta = json.loads((scratch / "meta.json").read_text(encoding="utf-8"))
    rows = {str(r["jobId"]): r for r in jobops_fit.scored_rows(scratch / "scored.json")}
    store = jobops_fit.read_store(scratch / "jobops-fit.json")
    answers = {str(e.get("jobId")): e for e in store.values() if isinstance(e, dict)}
    # the weakest ad of the current Recommended window: read-only, from the stored answers stamped on the real scored list
    detail = {str(x["id"]): x for x in json.loads(args.active_json.read_text(encoding="utf-8"))}
    recommended = [str(i) for i in json.loads(args.list_json.read_text(encoding="utf-8"))["recommended"]]
    window = [i for i in recommended if not detail.get(i, {}).get("ownerProtected") and not detail.get(i, {}).get("protectedAd")]
    argsns = argparse.Namespace(profile=DATA / "profile" / "candidate-profile.json", intelligence=DATA / "intelligence" / "candidate-intelligence.json", store=DATA / "cache" / "jobops-fit.json", scored=DATA / "jobs" / "scored_jobs.json")
    ctx, _profile, _selection = jobops_fit._context(argsns)
    real = jobops_fit.scored_rows(argsns.scored)
    jobops_fit.stamp(real, ctx, jobops_fit.read_store(argsns.store))
    scores = {str(r["jobId"]): r.get("jobopsScore") for r in real}
    weakest = min(s for i in window if isinstance((s := scores.get(i)), int))
    scored = {i: answers[i]["score"] for i in rows if i in answers}
    bands = Counter("90-100" if s >= 90 else "80-89" if s >= 80 else "70-79" if s >= 70 else "below 70" for s in scored.values())
    print(f"ads scored {len(scored)} of {len(rows)} prepared; window ads {len(window)}; the weakest window ad's JobOps score: {weakest}")
    print("distribution:", {k: bands.get(k, 0) for k in ("90-100", "80-89", "70-79", "below 70")})
    above = {i: s for i, s in scored.items() if s > weakest}
    print(f"above the weakest window ad ({weakest}): {len(above)}; at or above it: {sum(1 for s in scored.values() if s >= weakest)}; at or above Settings minFitScore 70: {sum(1 for s in scored.values() if s >= 70)}")
    for label, key in (("company", lambda i: meta[i]["company"]), ("provider", lambda i: meta[i]["platform"]), ("group", lambda i: meta[i]["group"])):
        table = defaultdict(list)
        for i, s in scored.items():
            table[key(i)].append(s)
        print(f"by {label}:")
        for k, v in sorted(table.items(), key=lambda kv: -len(kv[1])):
            print(f"  {k}: {len(v)} scored, {sum(1 for s in v if s > weakest)} above {weakest}, max {max(v)}")
    print("above the weakest, id | score | company | title:")
    for i, s in sorted(above.items(), key=lambda kv: -kv[1]):
        print(f"  {i} | {s} | {meta[i]['company']} | {rows[i]['title']}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("--inventory", type=Path, required=True)
    a.add_argument("--active", type=Path, required=True)
    a.add_argument("--dir", type=Path, required=True)
    a.add_argument("--max-requests", type=int, default=20)
    a.add_argument("--delay", type=float, default=2.5)
    b = sub.add_parser("score")
    b.add_argument("--dir", type=Path, required=True)
    b.add_argument("--max-usd", type=float, required=True)
    b.add_argument("--max-ads", type=int, required=True)
    b.add_argument("--confirm", action="store_true")
    c = sub.add_parser("report")
    c.add_argument("--dir", type=Path, required=True)
    c.add_argument("--active-json", type=Path, required=True)
    c.add_argument("--list-json", type=Path, required=True)
    args = ap.parse_args()
    return {"prepare": prepare, "score": score, "report": report}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
