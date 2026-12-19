#!/usr/bin/env python3
"""Sources part 2, measurement A: why the ATS and curated-board sources put (almost) nothing into the Recommended window.

One reason per ad, per source, in the owner's order of precedence (brief 2026-12-11):
  1  removed or never matched: a pipeline filter dropped it (role, location, seniority, other), or it left Active (closed, stale, absent, older search key, ...)
  2  Blocked (the block kind)
  3  duplicate of an ad from another source (existing keys only: `alsoPosted` records and `dedupe_jobs.posting_key`)
  4  not read or not scored yet (no JobOps score; or a score at the line and no match yet; or the match is "unclear")
  5  scored low (JobOps score under minFitScore) or matched below the lower threshold
  6  matched well but outside the window (rank below matchTarget)
  7  in the window
Three cases the brief's list does not have are their own named rows, never folded in: `P` protected Saved / Keep ads (outside the window by rule), `U` ledger ads
with no scored row, `R` ads inside Active but flagged by the window's own rule (closed, expired, rank-excluded).

An ad of a source is one of: a ledger entry (provider = source), a filtered ad the ledger does not hold (`filtered_ads.json`, inLedger false), or a copy folded into
another source's ad at import (`alsoPosted` record whose provider = source, not itself a ledger entry). Reads are NOT ads: the run analytics count every read of
every run, so one board of 29 postings read 36 times is 1,034 reads.

Inputs: the real data, read in place (no copy, no write), and ACTIVE.json from `scripts/measure-sources-active.js` (the list route's own Active rows and Recommended
view). The window rule is `python/job_scoring/recommended_window.py` itself; the script checks that it reproduces the route's window exactly.
No model call, no network. Output: counts, ids and (with --titles) public ad titles only.

    scripts/node-sandbox node scripts/measure-sources-active.js > ACTIVE.json
    .venv/bin/python scripts/measure_sources_diagnosis.py --active ACTIVE.json [--titles] [--out OUT.json]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, CODE / rel)
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


window = _load("_sd_window", "python/job_scoring/recommended_window.py")
all_ads = _load("_sd_all_ads", "python/job_discovery/all_ads.py")
dedupe = all_ads._dedupe

ROLE_REASONS = ("title_not_matched", "search_terms_not_matched")
SENIORITY_TITLES = ("title_excluded:junior", "title_excluded:intern", "title_excluded:praktikant")
LOCATION_REASONS = ("location_not_matched", "country_not_matched")
PRODUCT_TITLE = re.compile(r"\bproduct\b|\bproizvod|\bpm\b|\bprogram(me)?\b|\bproject\b|\bdelivery\b|\bowner\b", re.I)


def filter_name(code: str) -> str:
    if code in SENIORITY_TITLES:
        return "seniority"
    if code in ROLE_REASONS or code.startswith("title_excluded:"):
        return "role"
    if code in LOCATION_REASONS:
        return "location"
    if code == "too_old":
        return "other: age (too_old)"
    return f"other: {code}"


def load(name: str):
    return read_store(DATA / "jobs" / name)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--active", type=Path, required=True)
    ap.add_argument("--titles", action="store_true", help="add public ad titles to the samples of the role / location filters")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    act = json.loads(args.active.read_text(encoding="utf-8"))
    settings = act["settings"]
    line, target = settings["minFitScore"], settings["matchTarget"]
    cuts = (settings["matchHighPercent"], settings["matchMainPercent"])
    ledger = load("job_history.json")
    filtered = load("filtered_ads.json")["ads"]
    scored = {j["jobId"]: j for j in load("scored_jobs.json")["jobs"]}
    jobs = ledger["jobs"]
    store = None
    classes = {r["jobId"]: r["class"] for r in all_ads.build(ledger, store, "ok")["rows"] if r.get("from") == "ledger"}

    rows = {}
    for r in act["active"]:
        row = dict(r)
        row["jobId"] = r["id"]
        row["blockedBy"] = r["blockedKinds"] or None
        rows[r["id"]] = row
    matching = any(window.match_band(r, cuts) in ("high", "main") for r in rows.values())
    ids = window.recommended_window_ids(list(rows.values()), matching=matching, target=target, line=line, cuts=cuts)
    route_window = {r["id"] for r in act["active"] if r["inRecommended"] and not r["protectedAd"]}
    assert set(ids) == route_window, f"window rule {len(ids)} vs route {len(route_window)}: the script does not reproduce the route"
    in_window = set(ids)

    # same-posting copies between ledger ads of different sources (existing key only)
    by_key = defaultdict(list)
    for job_id, entry in jobs.items():
        key = dedupe.posting_key(entry["job"])
        if key:
            by_key[key].append(job_id)

    def other_source_copies(job_id: str, provider: str) -> list[str]:
        key = dedupe.posting_key(jobs[job_id]["job"])
        return [i for i in by_key.get(key, []) if i != job_id and jobs[i]["provider"] != provider] if key else []

    result: dict[str, dict] = {}

    def put(source: str, reason: str, ad_id: str, sub: str = "", extra: dict | None = None):
        slot = result.setdefault(source, {"total": 0, "reasons": {}})
        slot["total"] += 1
        bucket = slot["reasons"].setdefault(reason, {"n": 0, "sub": Counter(), "examples": []})
        bucket["n"] += 1
        if sub:
            bucket["sub"][sub] += 1
        if len(bucket["examples"]) < 3:
            bucket["examples"].append(ad_id)

    ledger_ads = {}
    for job_id, entry in jobs.items():
        src = entry["provider"]
        ledger_ads[job_id] = src
        copies = other_source_copies(job_id, src)
        if job_id not in rows:
            sc = scored.get(job_id)
            sub = f"class {classes.get(job_id, '?')}" + ("" if sc else ", no scored row")
            put(src, "1 removed (left Active)", job_id, sub)
            continue
        row = rows[job_id]
        if row["protectedAd"]:
            put(src, "P protected (Saved/Keep, outside the window by rule)", job_id)
            continue
        if row["blockedBy"] or row["applyRecommendation"] == "Blocked" or row["qualification"] == "blocked":
            kinds = row["blockedKinds"]
            put(src, "2 Blocked", job_id, kinds[0] if kinds else "blocked, no kind stored")
            continue
        holders = [i for i in copies if i in in_window]
        if holders:
            put(src, "3 duplicate (a copy of another source is in the window)", job_id, "held by " + jobs[holders[0]]["provider"])
            continue
        if row["isClosed"] or row["historyState"] == "expired" or row["rankExcluded"]:
            put(src, "R closed / expired / rank-excluded inside Active", job_id)
            continue
        score = row["jobopsScore"]
        band = window.match_band(row, cuts)
        if not isinstance(score, int):
            put(src, "4 not read or not scored yet", job_id, "no JobOps score" + ("" if job_id in scored else ", no scored row"))
        elif score < line:
            put(src, "5 scored low / matched low", job_id, "JobOps score below line")
        elif band in ("high", "main"):
            put(src, "7 in the window" if job_id in in_window else "6 matched well, outside the window (rank)", job_id,
                "" if job_id in in_window else f"score {score}, band {band}")
        elif band == "low":
            put(src, "5 scored low / matched low", job_id, "matched below the lower threshold")
        elif band == "unclear":
            put(src, "4 not read or not scored yet", job_id, "read, qualification unclear (no percent)")
        else:
            put(src, "4 not read or not scored yet", job_id, "JobOps score at the line, no match yet")

    # filtered ads the ledger does not hold
    filtered_samples: dict[str, list] = defaultdict(list)
    for fid, rec in filtered.items():
        if fid in jobs:
            continue
        src, code = rec["source"], rec["reason"]
        name = filter_name(code)
        put(src, "1 removed by a filter", fid, f"{name} ({code})")
        title = rec.get("title") or ""
        if args.titles and name in ("role", "location") and PRODUCT_TITLE.search(title):
            filtered_samples[src].append({"id": fid, "reason": code, "title": title, "location": rec.get("location")})

    # copies folded into another source's ad (the loser of the import dedupe exists only as an alsoPosted record)
    folded_seen = set()
    for job_id, entry in jobs.items():
        for rec in entry["job"].get("alsoPosted") or []:
            src, cid = rec.get("provider"), rec.get("jobId")
            if not src or src == entry["provider"] or cid in jobs or cid in folded_seen or cid in filtered:
                continue
            folded_seen.add(cid)
            held_in = "window" if job_id in in_window else "Active, not in window" if job_id in rows else "not in Active"
            put(src, "3 duplicate (folded into another source's ad)", cid, f"held by {entry['provider']}, holder {held_in}")

    # a ledger ad that carries a copy of another source (the winner), per source
    holders = Counter()
    for job_id, entry in jobs.items():
        for rec in entry["job"].get("alsoPosted") or []:
            if rec.get("provider") and rec.get("provider") != entry["provider"]:
                holders[(entry["provider"], rec["provider"], "window" if job_id in in_window else "other")] += 1

    out = {
        "settings": settings, "window": len(in_window), "matching": matching,
        "sources": {s: {"total": v["total"], "reasons": {k: {"n": b["n"], "sub": dict(b["sub"].most_common()), "examples": b["examples"]} for k, b in sorted(v["reasons"].items())}} for s, v in sorted(result.items())},
        "windowBySource": dict(Counter(ledger_ads[i] for i in in_window)),
        "foldedHolders": {f"{a} holds a copy from {b} ({w})": n for (a, b, w), n in sorted(holders.items())},
        "filteredProductTitleSamples": {s: v for s, v in filtered_samples.items()},
    }
    text = json.dumps(out, indent=1, ensure_ascii=False)
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
