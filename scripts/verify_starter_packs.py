#!/usr/bin/env python3
"""Check that each pinned starter-pack board belongs to the company it is named after (owner brief 2026-12-10, correction 5). Read only: one GET per board to the vendor's
public listing (and, for Greenhouse, its public board-name endpoint). No AI call, nothing is written unless --write-report is given.

    .venv/bin/python scripts/verify_starter_packs.py                 # prints one line per board: company, platform/slug, verdict
    .venv/bin/python scripts/verify_starter_packs.py --only php-laravel

Verdicts, in the order they are tried:
  name_match      the vendor's own name for the board (Greenhouse board name, Recruitee / Breezy / Personio / Teamtailor name, Pinpoint / BambooHR company field) has the company's employer key
  page_match      the board's public careers page names the company (og:site_name or the page title): the company's own words, not a guess
  text_mention    the vendor gives no name and the page does not either; the listing itself names the company (its words, as a whole phrase, in the postings' titles, urls or texts)
  not_matched     the board answers and holds postings, but nothing in it names the company: to be removed or marked
  empty           the board answers with no posting: nothing to check against (kept, marked unverified)
  gone            the vendor says there is no such board (404 or redirect)
  unreachable     no answer, a gated board or a server error: not decided
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for sub in ("job_discovery", "job_scoring"):
    sys.path.insert(0, str(ROOT / "python" / sub))

import ats_boards  # noqa: E402
import board_harvest  # noqa: E402
import watchlist as wl  # noqa: E402
from employer_key import employer_key  # noqa: E402

PACKS = ROOT / "python" / "job_discovery" / "starter_packs.json"


def fold(text: str) -> str:
    text = unicodedata.normalize("NFKD", str(text or ""))
    text = "".join(ch for ch in text if not unicodedata.category(ch).startswith("M")).lower().replace("&", " and ")
    return " " + " ".join(re.sub(r"[\W_]+", " ", text).split()) + " "


PAGES = {
    "greenhouse": "https://boards.greenhouse.io/{slug}", "lever": "https://jobs.lever.co/{slug}", "ashby": "https://jobs.ashbyhq.com/{slug}",
    "recruitee": "https://{slug}.recruitee.com/", "breezy": "https://{slug}.breezy.hr/", "bamboohr": "https://{slug}.bamboohr.com/careers",
    "pinpoint": "https://{slug}.pinpointhq.com/", "personio": "https://{slug}.jobs.personio.de/", "teamtailor": "https://{slug}.teamtailor.com/",
}
GENERIC = {"bamboohr", "careers", "jobs", "careers homepage", "job board", "personio", "teamtailor"}


def page_names(platform: str, slug: str, get) -> list[str]:
    """What the board's own careers page calls itself: og:site_name, og:title and the page title, minus the vendor's generic words."""
    try:
        html = get(PAGES[platform].format(slug=slug), allow_redirects=True).text[:200000]
    except Exception:
        return []
    found = []
    for pattern in (r'og:site_name"[^>]*content="([^"]+)"', r'content="([^"]+)"[^>]*og:site_name', r"<title[^>]*>(.*?)</title>"):
        for hit in re.findall(pattern, html, re.S | re.I):
            text = " ".join(hit.split())
            if text and text.lower() not in GENERIC:
                found.append(text)
    return found


def check(entry: dict, get) -> tuple[str, str]:
    platform, slug, company = entry["platform"], entry["slug"], entry["name"]
    key = employer_key(company) or fold(company).strip()
    info: dict = {}
    status, postings = board_harvest.probe(platform, slug, get, info)
    if status == "slug_gone":
        return "gone", ""
    if status != "ok":
        return "unreachable", status
    named = info.get("name") or ""
    if platform == "greenhouse":
        try:
            reply = get(wl.GREENHOUSE_NAME.format(slug=slug))
            named = reply.json().get("name") if reply.status_code == 200 else ""
        except Exception:
            named = ""
    if named and (employer_key(named) == key or f" {key} " in fold(named) or fold(named).strip() in key):
        return "name_match", named
    for page in page_names(platform, slug, get):
        if employer_key(page) == key or f" {key} " in fold(page):
            return "page_match", page
    if postings == 0:
        return "empty", named
    # No usable vendor name (or one that differs): look for the company inside the listing itself.
    blob = ""
    try:
        template = board_harvest.API[platform][0].format(slug=slug)
        blob = fold(get(template).text[:400000])
    except Exception:
        pass
    if f" {key} " in blob:
        return "text_mention", named
    return "not_matched", named


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--only", help="one segment id")
    args = parser.parse_args()
    catalog = json.loads(PACKS.read_text(encoding="utf-8"))
    counts: dict[str, int] = {}
    for i, entry in enumerate(c for c in catalog["companies"] if not args.only or c["segment"] == args.only):
        if i:
            time.sleep(0.5)
        verdict, note = check(entry, wl._http_get)
        counts[verdict] = counts.get(verdict, 0) + 1
        print(f"{verdict:12} {entry['segment']:14} {entry['name']} ({entry['platform']}/{entry['slug']}) {('vendor name: ' + note) if note and verdict != 'unreachable' else note}")
    print(json.dumps(counts))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
