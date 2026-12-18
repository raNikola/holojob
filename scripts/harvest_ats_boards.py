#!/usr/bin/env python3
"""Find ATS boards (Ashby, Greenhouse, Lever) in the ads the owner has already seen, and add the live ones to the harvest file.

    .venv/bin/python scripts/harvest_ats_boards.py --measure          # counts only, no network, writes nothing
    .venv/bin/python scripts/harvest_ats_boards.py --verify           # asks each new board's public API; writes nothing
    .venv/bin/python scripts/harvest_ats_boards.py --apply            # same, then writes data/jobs/harvested_boards.json

Sources of a slug: URLs of ledger ads (`jobUrl`, `jobUrlDirect`), URLs of application records (the URL field only), and
the candidates a JobSpy search kept from `job_url_direct` (data/jobs/board_candidates.json). The output has counts and board
slugs (public company handles). It never prints an ad text, a note or a contact.
Workable is not harvested: its provider reads the public board directory, not a board by slug.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python" / "job_discovery"))

import board_harvest as bh  # noqa: E402
import discovery_config  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402


def _curated(root: Path) -> dict[str, set[str]]:
    out = {p: set() for p in bh.PLATFORMS}
    for platform in bh.PLATFORMS:
        path = root / "companies" / f"{platform}.json"
        try:
            rows = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for row in rows if isinstance(rows, list) else []:
            slug = row.get("board") if isinstance(row, dict) else row
            if isinstance(slug, str):
                out[platform].add(slug.lower())
    return out


def _json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


_URL_IN_TEXT = re.compile(r"https?://[^\s\"'<>)\]]+")


def text_urls(text: str) -> list[str]:
    """The links an ad's own text holds (an "apply at ..." line), without trailing punctuation."""
    return [u.rstrip(".,;:!") for u in _URL_IN_TEXT.findall(text or "")]


def gather(root: Path) -> dict:
    """What the sources hold: {"ledgerAds": n, "ledgerWithAts": {platform: n}, "textWithAts": {platform: n},
    "origins": {platform: {slug: set(origin)}}}. Origins: ledger (an ad's URL fields), adText (a link inside the ad's text),
    applications (an application's URL), scrape (a direct URL a search kept)."""
    ledger = _ledger(root / "data" / "jobs" / "job_history.json")
    try:
        store = read_store(root / "data" / "applications" / "applications.json")
    except (OSError, ValueError):
        store = {}
    origins: dict[str, dict[str, set[str]]] = {p: {} for p in bh.PLATFORMS}
    with_ats = {p: 0 for p in bh.PLATFORMS}
    with_text = {p: 0 for p in bh.PLATFORMS}
    ads = 0
    for entry in (ledger.get("jobs") or {}).values():
        job = entry.get("job") if isinstance(entry, dict) else None
        if not isinstance(job, dict):
            continue
        ads += 1
        hit = {bh.slug_from_url(job[k]) for k in ("jobUrl", "jobUrlDirect") if isinstance(job.get(k), str)} - {None}
        for platform, slug in hit:
            origins[platform].setdefault(slug.lower(), set()).add("ledger")
        for platform in {p for p, _ in hit}:
            with_ats[platform] += 1
        in_text = {bh.slug_from_url(u) for u in text_urls(job.get("description"))} - {None}
        for platform, slug in in_text:
            origins[platform].setdefault(slug.lower(), set()).add("adText")
        for platform in {p for p, _ in in_text}:
            with_text[platform] += 1
    applications = bh.application_urls(store)
    for platform, slugs in bh.extract(applications).items():
        for slug in slugs:
            origins[platform].setdefault(slug.lower(), set()).add("applications")
    for platform, slugs in bh.candidate_slugs(root).items():
        for slug in slugs:
            origins[platform].setdefault(slug.lower(), set()).add("scrape")
    return {"ledgerAds": ads, "ledgerWithAts": with_ats, "textWithAts": with_text, "applications": len(applications), "origins": origins}


def measure(root: Path, out=print) -> dict:
    found = gather(root)
    curated = _curated(root)
    harvested = {p: {r["slug"].lower() for r in rows} for p, rows in bh.current_harvested(root).items()}
    summary = {"ledgerAds": found["ledgerAds"], "applicationsWithUrl": found["applications"], "platforms": {}}
    out(f"Ledger ads: {found['ledgerAds']}; application records with a URL: {found['applications']}")
    for platform in bh.PLATFORMS:
        slugs = set(found["origins"][platform])
        new = slugs - curated[platform] - harvested[platform]
        summary["platforms"][platform] = {
            "adsWithUrl": found["ledgerWithAts"][platform], "adsWithLinkInText": found["textWithAts"][platform], "distinctBoards": len(slugs),
            "alreadyCurated": len(slugs & curated[platform]), "alreadyHarvested": len(slugs & harvested[platform]), "newCandidates": len(new),
        }
        out(f"  {platform}: ads with a board URL {found['ledgerWithAts'][platform]}, ads with a board link in their text {found['textWithAts'][platform]}, distinct boards {len(slugs)}, "
            f"already curated {len(slugs & curated[platform])}, already harvested {len(slugs & harvested[platform])}, new candidates {len(new)}")
    return summary


def run(root: Path, *, apply: bool, get, sleep=time.sleep, pause: float | None = None, out=print) -> dict:
    found = gather(root)
    curated = _curated(root)
    current = bh.current_harvested(root)
    known = {p: {r["slug"].lower() for r in rows} for p, rows in current.items()}
    pause = discovery_config.load()[0]["pauseBetweenSearchesSec"] if pause is None else pause
    boards = {p: list(rows) for p, rows in current.items()}
    stats = {"checked": 0, "added": 0, "notFound": 0}
    now = datetime.now(timezone.utc).isoformat()
    for platform in bh.PLATFORMS:
        for lower, origin in sorted(found["origins"][platform].items()):
            if lower in curated[platform] or lower in known[platform]:
                continue
            if stats["checked"]:
                sleep(pause)
            stats["checked"] += 1
            slug = next((s for s in bh.candidate_slugs(root)[platform] if s.lower() == lower), lower)
            ok, postings = bh.verify(platform, slug, get)
            if ok:
                stats["added"] += 1
                boards[platform].append({"slug": slug, "verifiedAt": now, "postings": postings, "origins": sorted(origin)})
                out(f"  + {platform}/{slug}: {postings} postings ({', '.join(sorted(origin))})")
            else:
                stats["notFound"] += 1
                out(f"  - {platform}/{slug}: the public API did not answer with a postings list")
    out(f"Checked {stats['checked']} new boards: {stats['added']} live, {stats['notFound']} not usable.")
    if apply and stats["added"]:
        bh.write_harvested(root, boards)
        out(f"Wrote {bh.harvested_path(root).relative_to(root)}")
    elif apply:
        out("Nothing new to write.")
    else:
        out("Dry run: nothing written (use --apply).")
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--measure", action="store_true")
    mode.add_argument("--verify", action="store_true")
    mode.add_argument("--apply", action="store_true")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    if args.measure:
        measure(args.root)
        return 0
    import requests

    run(args.root, apply=args.apply, get=lambda url: requests.get(url, timeout=30))
    return 0


def _ledger(path):
    """The job history ledger: the file, or the database's copy when the store is master there (stage 3; the file is frozen then)."""
    import sys  # noqa: PLC0415
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
    from storage import master  # noqa: PLC0415
    try:
        return master.read_ledger_raw(path)
    except (OSError, ValueError):
        return {}


if __name__ == "__main__":
    raise SystemExit(main())
