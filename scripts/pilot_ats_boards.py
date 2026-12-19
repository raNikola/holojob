#!/usr/bin/env python3
"""One-time, read-only pilot of public ATS boards (owner approved 2026-12-14). A MEASUREMENT, not a decision to enable a source.

What it does: one request per board to the public Ashby, Greenhouse or Lever board endpoint (the same URLs the providers use), a polite delay between requests,
a provider is stopped for the rest of the run on its first HTTP 429, and a hard cap on the total number of requests. Everything stays in memory; the optional
`--out` file (counts, board slugs, public ad titles only) goes where you point it, never under data/. It changes no filter, setting, pipeline step or source
configuration, follows no pagination, and writes no ledger or discovered file. No model, no paid call.

Boards (from the board inventory `scripts/measure_board_inventory.py`, over the Active list of `scripts/measure-sources-active.js`):
  group A  the board's company already has an ad in the Recommended window (inWindow > 0)
  group B  no window ad yet, and a held ad of the company scored 80 or more (JobOps)
Only Ashby, Greenhouse and Lever boards; identity must be `direct` (an ad's own URL is on the board, one company key); a board that shares a company key with another
board is left out; lever/jobgether (an aggregator) is never read.

Per board: postings found; distinct postings (by job id); overlap with the ledger (the ad's job id, or one of its URLs, is a ledger key: `jobId`, `jobUrl`, `applyUrl`,
`alsoListedAt`, `alsoPosted`; no new rule); new ads (not in the ledger); how many new ones pass the existing discovery filters (`providers.base_provider.split_by_filter`,
with the run's own search config from the candidate intelligence, read here and never printed); of those, how many look relevant by title (`role_filter.role_tier`
Target or Near) and place; up to 3 titles; and, as a secondary count only, how many open ledger ads of that board are no longer on it (what the ledger snapshot rule would
close; nothing is closed).

    .venv/bin/python scripts/pilot_ats_boards.py --inventory INV.json --active ACTIVE.json [--out OUT.json] [--max-requests 20] [--delay 2.5] [--dry-run]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlparse

import requests

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
for sub in ("python/job_discovery", "python/job_discovery/providers", "python/llm", "python/job_scoring"):
    sys.path.insert(0, str(CODE / sub))
sys.dont_write_bytecode = True

from discovery_common import load_intelligence, resolve_search_config  # noqa: E402
from providers import role_filter  # noqa: E402
from providers.base_provider import in_searched_place, matches_country, split_by_filter  # noqa: E402
from providers.ashby_provider import API_URL as ASHBY_URL, AshbyProvider  # noqa: E402
from providers.greenhouse_provider import API_URL as GREENHOUSE_URL, GreenhouseProvider  # noqa: E402
from providers.lever_provider import API_URL as LEVER_URL, LeverProvider  # noqa: E402

PROVIDERS = ("ashby", "greenhouse", "lever")
AGGREGATORS = {("lever", "jobgether")}
USER_AGENT = "board-read-pilot/1"


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, CODE / rel)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


company_key = _load("_pilot_company_key", "python/job_scoring/company_key.py")
board_of = _load("_pilot_inventory", "scripts/measure_board_inventory.py").board_of


def select_boards(inventory: dict) -> tuple[list[dict], dict]:
    """Group A and B as the owner defined them, and the counts of what was left out and why."""
    boards = inventory["boards"]
    by_key = defaultdict(list)
    for r in boards:
        if r["companyKey"] and r["identity"] in ("direct", "via copy"):
            by_key[r["companyKey"]].append(r)
    shared = {(r["platform"], r["slug"]) for rows in by_key.values() if len(rows) > 1 for r in rows}
    chosen, left_out = [], Counter()
    for r in boards:
        group = "A" if r["inWindow"] > 0 else "B" if (r["maxJobops"] or 0) >= 80 else None
        if group is None:
            continue
        ident = (r["platform"], r["slug"])
        if ident in AGGREGATORS:
            left_out["aggregator (lever/jobgether), handled separately"] += 1
        elif r["platform"] not in PROVIDERS:
            left_out[f"{group}: platform not in the pilot ({r['platform']})"] += 1
        elif r["identity"] != "direct":
            left_out[f"{group}: identity not confirmed ({r['identity']})"] += 1
        elif ident in shared:
            left_out[f"{group}: shares a company key with another board"] += 1
        else:
            chosen.append({**r, "group": group})
    return chosen, dict(left_out)


def fetch(platform: str, slug: str) -> tuple[list[dict] | None, int | None, str | None]:
    """One request. (postings, http status, error text)."""
    if platform == "ashby":
        url, params = ASHBY_URL.format(slug=slug), {"includeCompensation": "true"}
    elif platform == "greenhouse":
        url, params = GREENHOUSE_URL.format(board=slug), None
    else:
        url, params = LEVER_URL.format(company=slug), None
    try:
        resp = requests.get(url, params=params, headers={"User-Agent": USER_AGENT}, timeout=30)
    except requests.RequestException as exc:
        return None, None, type(exc).__name__
    if resp.status_code != 200:
        return None, resp.status_code, f"HTTP {resp.status_code}"
    try:
        data = resp.json()
    except ValueError:
        return None, 200, "not JSON"
    postings = data.get("jobs") if isinstance(data, dict) else data
    if not isinstance(postings, list):
        return None, 200, "no postings list"
    return postings, 200, None


def normalize(platform: str, slug: str, company: str, postings: list[dict]) -> list[dict]:
    jobs = []
    if platform == "ashby":
        p = AshbyProvider()
        jobs = [p._normalize_posting(x, slug, "", "") for x in postings]
    elif platform == "greenhouse":
        p = GreenhouseProvider()
        jobs = [p._normalize_posting(x, company or slug, slug, "", "") for x in postings]
    else:
        p = LeverProvider()
        jobs = [p._normalize_posting(x, slug, "", "") for x in postings]
    return [j for j in jobs if j and j.get("title")]


def ledger_index(ledger: dict) -> tuple[set, dict, dict]:
    """(job ids, url -> ledger id, (company key, title) -> ledger id), all from the ledger's own fields."""
    urls, copies = {}, {}
    for i, e in ledger.items():
        job = e.get("job") or {}
        for url in (job.get("jobUrl"), job.get("applyUrl"), *(job.get("alsoListedAt") or []), *(r.get("jobUrl") for r in (job.get("alsoPosted") or []) if isinstance(r, dict))):
            if url:
                urls.setdefault(url.strip().rstrip("/").lower(), i)
        key = company_key.key_of({**job, "companyKey": e.get("companyKey")})
        title = re.sub(r"[^a-z0-9]", "", (job.get("title") or "").lower())
        if key and title:
            copies.setdefault((key, title), i)
    return set(ledger), urls, copies


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--inventory", type=Path, required=True)
    ap.add_argument("--active", type=Path, required=True)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--max-requests", type=int, default=20)
    ap.add_argument("--delay", type=float, default=2.5)
    ap.add_argument("--dry-run", action="store_true", help="list the boards and the cap; no request")
    args = ap.parse_args()
    if args.out and DATA in args.out.resolve().parents:
        raise SystemExit("--out must not be under data/")

    inventory = json.loads(args.inventory.read_text(encoding="utf-8"))
    active = json.loads(args.active.read_text(encoding="utf-8"))
    boards, left_out = select_boards(inventory)
    window = [r for r in active["active"] if r["inRecommended"] and not r["protectedAd"]]
    weakest = min((r["jobopsScore"] for r in window if isinstance(r["jobopsScore"], int)), default=None)
    print(f"boards selected {len(boards)} (A {sum(b['group'] == 'A' for b in boards)}, B {sum(b['group'] == 'B' for b in boards)}); left out: {left_out}; request cap {args.max_requests}; weakest window score {weakest} of {len(window)} window ads")
    if args.dry_run:
        for b in boards:
            print(f"  {b['group']} {b['platform']}/{b['slug']}")
        return 0

    intelligence = load_intelligence(DATA / "intelligence" / "candidate-intelligence.json")
    config = resolve_search_config(intelligence, country=None, locations=None)
    terms, locations, remote, country = config["search_terms"], config["locations"], config["remote_filters"], config["country"]
    ledger = _ledger(DATA / "jobs" / "job_history.json")["jobs"]
    ids, urls, copies = ledger_index(ledger)
    site_of = {i: (e.get("job") or {}).get("site") or e.get("provider") for i, e in ledger.items()}

    results, requests_made, stopped = [], 0, set()
    for n, b in enumerate(boards):
        platform, slug = b["platform"], b["slug"]
        row = {"group": b["group"], "platform": platform, "slug": slug, "company": b["company"], "maxJobopsHeld": b["maxJobops"], "windowAdsOfCompany": b["inWindow"]}
        if platform in stopped:
            results.append({**row, "status": "not read: provider stopped on a 429"})
            continue
        if requests_made >= args.max_requests:
            results.append({**row, "status": "not read: request cap reached"})
            continue
        if requests_made:
            time.sleep(args.delay)
        requests_made += 1
        postings, status, error = fetch(platform, slug)
        if status == 429:
            stopped.add(platform)
        if postings is None:
            results.append({**row, "status": f"failed: {error}"})
            continue
        jobs = normalize(platform, slug, b["company"], postings)
        distinct = {j["jobId"]: j for j in jobs}
        in_ledger = {i for i in distinct if i in ids}
        by_url = {i for i, j in distinct.items() if i not in in_ledger and (j.get("jobUrl") or "").strip().rstrip("/").lower() in urls}
        new = {i: j for i, j in distinct.items() if i not in in_ledger and i not in by_url}
        company = company_key.key_of({"company": b["company"], "companyKey": b["companyKey"]})
        possible_copies = {i for i, j in new.items() if (company, re.sub(r"[^a-z0-9]", "", j["title"].lower())) in copies}
        kept, _ = split_by_filter(list(new.values()), terms, locations, remote, country)
        relevant = [j for j in kept if role_filter.role_tier(j["title"])[0] in (role_filter.TARGET, role_filter.NEAR)]
        target = [j for j in relevant if role_filter.role_tier(j["title"])[0] == role_filter.TARGET]
        seen = set(distinct) | {u for j in jobs if (u := (j.get("jobUrl") or "").strip().rstrip("/").lower())}
        gone = [i for i, e in ledger.items() if not e.get("closedAt") and e.get("provider") == platform and board_of((e.get("job") or {}).get("jobUrl")) == (platform, slug)
                and i not in distinct and ((e.get("job") or {}).get("jobUrl") or "").strip().rstrip("/").lower() not in seen]
        row.update(
            status="read", http=status, postings=len(postings), normalised=len(jobs), distinct=len(distinct),
            overlapById=len(in_ledger), overlapByUrl=len(by_url), overlapBySource=dict(Counter(site_of[i] for i in in_ledger)),
            new=len(new), newPossibleCopyOfLedgerAd=len(possible_copies), newPassFilters=len(kept), newRelevant=len(relevant), newRelevantTarget=len(target),
            relevantTitles=[j["title"] for j in sorted(relevant, key=lambda j: j["title"])[:3]], ledgerOpenNoLongerOnBoard=len(gone),
            newRelevantIds=[j["jobId"] for j in relevant],
        )
        results.append(row)
        print(f"{b['group']} {platform}/{slug}: {row['postings']} postings, {row['distinct']} distinct, ledger {row['overlapById']}+{row['overlapByUrl']}, new {row['new']}, pass {row['newPassFilters']}, relevant {row['newRelevant']}, gone {row['ledgerOpenNoLongerOnBoard']}", flush=True)

    read = [r for r in results if r["status"] == "read"]
    all_new_relevant = {i for r in read for i in r["newRelevantIds"]}
    summary = {
        "requestCap": args.max_requests, "requestsMade": requests_made, "stoppedProviders": sorted(stopped), "boardsSelected": len(boards), "boardsRead": len(read),
        "boardsFailed": sum(r["status"].startswith("failed") for r in results), "leftOut": left_out, "weakestWindowScore": weakest, "windowAds": len(window),
        "postings": sum(r["postings"] for r in read), "distinct": sum(r["distinct"] for r in read),
        "overlap": sum(r["overlapById"] + r["overlapByUrl"] for r in read), "new": sum(r["new"] for r in read),
        "newPossibleCopies": sum(r["newPossibleCopyOfLedgerAd"] for r in read), "newPassFilters": sum(r["newPassFilters"] for r in read),
        "newRelevantUnique": len(all_new_relevant), "ledgerOpenNoLongerOnBoard": sum(r["ledgerOpenNoLongerOnBoard"] for r in read),
    }
    print(json.dumps(summary, indent=1))
    if args.out:
        args.out.write_text(json.dumps({"summary": summary, "boards": results}, indent=1, ensure_ascii=False), encoding="utf-8")
    return 0


def _ledger(path):
    """The job history ledger: the file, or the database's copy when the store is master there (stage 3; the file is frozen then)."""
    import sys  # noqa: PLC0415
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)


if __name__ == "__main__":
    raise SystemExit(main())
