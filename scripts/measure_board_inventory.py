#!/usr/bin/env python3
"""Sources part 2, measurement B: the company boards the ledger's ad URLs name and nothing reads, from stored data only.

A board is (platform, slug) read off a URL the ledger holds for an ad: `jobUrl`, `applyUrl`, `alsoListedAt`, and the `jobUrl` of the `alsoPosted` records (and, as a
separate column, the URL of filtered ads). Platforms: the nine of `board_harvest` / `ats_boards` plus Workable. "Nothing reads it": the slug is not in `companies/*.json`
(curated), `data/jobs/harvested_boards.json` or `data/config/watchlist.json` (the last two do not exist on this server today). Workable is read by its public directory
search, not by slug, so a Workable board is flagged and never counted as unread with certainty.

Company: the board's company is the `company` field of the held ads whose URL names the board (the most common spelling), keyed with `company_key.key_of`. The ads
"from the company" are the ledger ads with that key, whatever their source (LinkedIn, Stapply, ...). Identity: `direct` (an ad's own `jobUrl` is on the board, one company key
among the ads naming it), `via copy` (only an `alsoListedAt` / `alsoPosted` URL names it), `conflict` (two or more company keys: an agency or shared board), `none` (no usable
company name). Availability of a board is NOT probed here, and no stored board-health file exists, so none is reported.

Per board: held ads of the company, in Active, matched at or above the lower threshold (Active, band high or main), in the window, highest and average JobOps score (scored
rows), and the filtered ads of the company the ledger does not hold. Duplicates: two boards with one company key. Nothing is written, no network, no model call.
Output: counts, ids, board slugs and the company name as the ads give it (public). Input: ACTIVE.json of `scripts/measure-sources-active.js`.

    .venv/bin/python scripts/measure_board_inventory.py --active ACTIVE.json [--out OUT.json]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlparse
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/srv/holojob/data")


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, CODE / rel)
    module = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


window = _load("_bi_window", "python/job_scoring/recommended_window.py")
company_key = _load("_bi_company_key", "python/job_scoring/company_key.py")
employer_key = _load("_bi_employer_key", "python/job_scoring/employer_key.py")

PATH_HOSTS = {
    "boards.greenhouse.io": "greenhouse", "job-boards.greenhouse.io": "greenhouse", "boards.eu.greenhouse.io": "greenhouse", "job-boards.eu.greenhouse.io": "greenhouse",
    "jobs.lever.co": "lever", "jobs.eu.lever.co": "lever", "jobs.ashbyhq.com": "ashby", "apply.workable.com": "workable",
}
SUBDOMAIN_HOSTS = (  # host suffix -> platform (the slug is the label before it)
    (".recruitee.com", "recruitee"), (".breezy.hr", "breezy"), (".bamboohr.com", "bamboohr"), (".pinpointhq.com", "pinpoint"),
    (".jobs.personio.de", "personio"), (".jobs.personio.com", "personio"), (".teamtailor.com", "teamtailor"),
)
RESERVED = {"embed", "jobs", "job", "careers", "api", "v1", "boards", "www", "apply"}


def board_of(url) -> tuple[str, str] | None:
    try:
        parsed = urlparse((url or "").strip())
    except ValueError:
        return None
    host = (parsed.hostname or "").lower()
    parts = [p for p in parsed.path.split("/") if p]
    if host in PATH_HOSTS and parts and parts[0].lower() not in RESERVED:
        return PATH_HOSTS[host], parts[0].lower()
    for suffix, platform in SUBDOMAIN_HOSTS:
        if host.endswith(suffix) and host != suffix[1:]:
            slug = host[: -len(suffix)].split(".")[-1]
            return (platform, slug) if slug not in RESERVED else None
    return None


def urls_of(job: dict):
    own = job.get("jobUrl")
    yield "own", own
    yield "own", job.get("applyUrl")
    for url in job.get("alsoListedAt") or []:
        yield "copy", url
    for rec in job.get("alsoPosted") or []:
        if isinstance(rec, dict):
            yield "copy", rec.get("jobUrl")


def curated() -> dict[str, set[str]]:
    out = {}
    for platform in ("ashby", "greenhouse", "lever"):
        rows = json.loads((Path("/srv/holojob") / "companies" / f"{platform}.json").read_text(encoding="utf-8"))
        out[platform] = {(r.get("board") if isinstance(r, dict) else r).lower() for r in rows}
    return out


def letters(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--active", type=Path, required=True)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    act = json.loads(args.active.read_text(encoding="utf-8"))
    settings = act["settings"]
    cuts = (settings["matchHighPercent"], settings["matchMainPercent"])
    rows = {}
    for r in act["active"]:
        row = dict(r)
        row["jobId"] = r["id"]
        row["blockedBy"] = r["blockedKinds"] or None
        rows[r["id"]] = row
    in_window = {i for i, r in rows.items() if r["inRecommended"] and not r["protectedAd"]}
    ledger = json.loads((DATA / "jobs" / "job_history.json").read_text(encoding="utf-8"))["jobs"]
    filtered = json.loads((DATA / "jobs" / "filtered_ads.json").read_text(encoding="utf-8"))["ads"]
    scored = {j["jobId"]: j.get("jobopsScore") for j in read_store(DATA / "jobs" / "scored_jobs.json")["jobs"]}

    key_of = {i: company_key.key_of({**e["job"], "companyKey": e.get("companyKey")}) for i, e in ledger.items()}
    placeholder = {i: employer_key.is_placeholder(e["job"].get("company")) for i, e in ledger.items()}
    by_company = defaultdict(list)
    for i, key in key_of.items():
        if key and not placeholder[i]:
            by_company[key].append(i)
    filtered_by_company = defaultdict(list)
    for fid, rec in filtered.items():
        if fid not in ledger and rec.get("companyKey"):
            filtered_by_company[rec["companyKey"]].append(fid)

    boards = defaultdict(lambda: {"own": set(), "copy": set(), "names": Counter(), "keys": Counter(), "providers": Counter()})
    for i, e in ledger.items():
        for how, url in urls_of(e["job"]):
            b = board_of(url)
            if not b:
                continue
            slot = boards[b]
            slot[how].add(i)
            if not placeholder[i]:
                slot["names"][e["job"].get("company") or ""] += 1
                slot["keys"][key_of[i]] += 1
            slot["providers"][e["provider"]] += 1
    filtered_url_boards = Counter(b for rec in filtered.values() if (b := board_of(rec.get("url"))))

    cur = curated()
    out_rows = []
    skipped_curated = Counter()
    for (platform, slug), slot in sorted(boards.items()):
        if slug in cur.get(platform, ()):
            skipped_curated[platform] += 1
            continue
        keys = slot["keys"]
        if not keys:
            identity = "none"
        elif len(keys) > 1:
            identity = "conflict"
        else:
            identity = "direct" if slot["own"] else "via copy"
        key = keys.most_common(1)[0][0] if keys else None
        name = slot["names"].most_common(1)[0][0] if slot["names"] else None
        held = by_company.get(key, []) if key and identity in ("direct", "via copy") else []
        active = [i for i in held if i in rows]
        matched = [i for i in active if window.match_band(rows[i], cuts) in ("high", "main")]
        win = [i for i in held if i in in_window]
        scores = [scored[i] for i in held if isinstance(scored.get(i), int)]
        out_rows.append({
            "platform": platform, "slug": slug, "company": name, "companyKey": key, "identity": identity,
            "slugMatchesCompany": bool(key and letters(slug) and (letters(slug) in letters(key) or letters(key) in letters(slug))),
            "adsNamingBoard": len(slot["own"] | slot["copy"]), "heldAds": len(held), "active": len(active), "matched": len(matched), "inWindow": len(win),
            "maxJobops": max(scores) if scores else None, "avgJobops": round(sum(scores) / len(scores), 1) if scores else None, "scored": len(scores),
            "filteredNotHeld": len(filtered_by_company.get(key, [])) if key else 0, "filteredUrlsOnBoard": filtered_url_boards.get((platform, slug), 0),
            "providers": dict(slot["providers"]), "windowIds": win[:3],
            "workableDirectory": platform == "workable",
        })

    by_key = defaultdict(list)
    for r in out_rows:
        if r["companyKey"] and r["identity"] in ("direct", "via copy"):
            by_key[r["companyKey"]].append(f"{r['platform']}/{r['slug']}")
    duplicates = {k: v for k, v in by_key.items() if len(v) > 1}

    # companies counted once for the "how much already reaches the window" answer (several boards may name one company)
    companies = {}
    for r in out_rows:
        if r["identity"] in ("direct", "via copy") and r["companyKey"] not in companies:
            companies[r["companyKey"]] = r
    held_all = {i for k in companies for i in by_company.get(k, [])}
    result = {
        "boardsNamedByLedgerUrls": len(boards), "curatedExcluded": dict(skipped_curated), "boardsUnread": len(out_rows),
        "byPlatform": dict(Counter(r["platform"] for r in out_rows)), "byIdentity": dict(Counter(r["identity"] for r in out_rows)),
        "slugMatchesCompany": sum(r["slugMatchesCompany"] for r in out_rows if r["identity"] in ("direct", "via copy")),
        "companies": len(companies), "duplicateBoards": {"companies": len(duplicates), "boards": sum(len(v) for v in duplicates.values()), "examples": dict(list(duplicates.items())[:10])},
        "heldAdsOfThoseCompanies": len(held_all), "activeOfThem": sum(1 for i in held_all if i in rows),
        "matchedOfThem": sum(1 for i in held_all if i in rows and window.match_band(rows[i], cuts) in ("high", "main")),
        "inWindowOfThem": sum(1 for i in held_all if i in in_window), "windowTotal": len(in_window),
        "windowBySourceOfThem": dict(Counter(ledger[i]["provider"] for i in held_all if i in in_window)),
        "heldBySourceOfThem": dict(Counter(ledger[i]["provider"] for i in held_all)),
        "boardsWithAnAdInWindow": sum(1 for r in out_rows if r["inWindow"]), "boardsWithMatched": sum(1 for r in out_rows if r["matched"]),
        "boards": out_rows,
    }
    text = json.dumps(result, indent=1, ensure_ascii=False)
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
