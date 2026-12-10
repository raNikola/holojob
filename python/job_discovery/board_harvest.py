"""ATS boards found in ads the owner has already seen, merged into the Ashby, Greenhouse and Lever providers at run time.

Where a slug comes from (nothing is invented): the apply or job URL of an ad in the ledger, the `job_url_direct` JobSpy
reports for a LinkedIn ad (kept as a candidate while a search runs, `board_candidates.json`), and the URL of an application
record. Only URLs are read from applications, never notes, contacts or text. A slug is added to the harvested file only
after the board's public API answered with a postings list (`verify`).

    data/jobs/board_candidates.json   {"version": 1, "candidates": {"ashby": {"<slug>": {"firstSeen": "<ISO>"}}}}
    data/jobs/harvested_boards.json   {"version": 1, "updatedAt": "<ISO>", "boards": {"ashby": [{"slug", "verifiedAt",
                                       "postings", "origins": ["ledger"|"applications"|"scrape"]}]}}

The curated `companies/*.json` are never touched. The providers read both and put the curated boards first.
Workable is not harvested: its provider searches the public board directory, it does not read a board by slug.
"""

from __future__ import annotations

import importlib.util
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import ats_boards  # the six platforms added in phase 2: URLs, parsers (this directory is on sys.path wherever board_harvest is imported)

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("_board_harvest_atomic", Path(__file__).resolve().parent.parent / "job_scoring" / "atomic_write.py")
_atomic = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_atomic)

PLATFORMS = ("ashby", "greenhouse", "lever")  # the platforms whose slugs are harvested from ad URLs and guessed from a company name (Look up)
# Every platform a board can be on. The new ones are added by a pasted link or a starter pack only: a name-derived guess on them would cost 3 requests per platform
# and cannot tell whose board it is (ApplyPack ADR 0017: "wise" on Greenhouse is a farm-supply firm).
KNOWN_PLATFORMS = PLATFORMS + ats_boards.NEW_PLATFORMS
VERSION = 1
SLUG = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
RESERVED = {"embed", "jobs", "job", "careers", "api", "v1", "boards", "www", "apply"}

_ASHBY_HOSTS = {"jobs.ashbyhq.com"}
_GREENHOUSE_HOSTS = {"boards.greenhouse.io", "job-boards.greenhouse.io", "boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"}
_LEVER_HOSTS = {"jobs.lever.co", "jobs.eu.lever.co"}

API = {
    **ats_boards.LIST_URLS,
    "ashby": ["https://api.ashbyhq.com/posting-api/job-board/{slug}"],
    "greenhouse": ["https://boards-api.greenhouse.io/v1/boards/{slug}/jobs"],
    "lever": ["https://api.lever.co/v0/postings/{slug}?mode=json&limit=1", "https://api.eu.lever.co/v0/postings/{slug}?mode=json&limit=1"],
}


def harvested_path(root: Path | None = None) -> Path:
    return Path(root or ROOT) / "data" / "jobs" / "harvested_boards.json"


def candidates_path(root: Path | None = None) -> Path:
    return Path(root or ROOT) / "data" / "jobs" / "board_candidates.json"


def slug_from_url(url: str) -> tuple[str, str] | None:
    """(platform, slug) for a job or board URL of Ashby, Greenhouse or Lever; None for any other URL."""
    try:
        parsed = urlparse((url or "").strip())
    except ValueError:
        return None
    host = (parsed.hostname or "").lower()
    parts = [p for p in parsed.path.split("/") if p]
    platform = slug = None
    if host in _ASHBY_HOSTS and parts:
        platform, slug = "ashby", parts[0]
    elif host == "api.ashbyhq.com" and len(parts) >= 3 and parts[:2] == ["posting-api", "job-board"]:
        platform, slug = "ashby", parts[2]
    elif host in _GREENHOUSE_HOSTS:
        platform = "greenhouse"
        if parts and parts[0] == "embed":
            slug = (parse_qs(parsed.query).get("for") or [""])[0]
        elif parts:
            slug = parts[0]
    elif host in _LEVER_HOSTS and parts:
        platform, slug = "lever", parts[0]
    if not platform or not slug or slug.lower() in RESERVED or not SLUG.match(slug):
        return None
    return platform, slug


def extract(urls) -> dict[str, dict[str, int]]:
    """{platform: {slug: how many URLs named it}} for the URLs that carry a board slug. Slugs are compared in lower case; the first spelling is kept."""
    found: dict[str, dict[str, int]] = {p: {} for p in PLATFORMS}
    spelling: dict[tuple[str, str], str] = {}
    for url in urls:
        hit = slug_from_url(url) if isinstance(url, str) else None
        if not hit:
            continue
        platform, slug = hit
        slug = spelling.setdefault((platform, slug.lower()), slug)
        found[platform][slug] = found[platform].get(slug, 0) + 1
    return found


def ledger_urls(ledger: dict) -> list[str]:
    """Every URL the ledger holds for an ad: `jobUrl`, and `jobUrlDirect` where an ad has one."""
    urls: list[str] = []
    for entry in (ledger.get("jobs") or {}).values():
        job = entry.get("job") if isinstance(entry, dict) else None
        if isinstance(job, dict):
            urls += [job.get(key) for key in ("jobUrl", "jobUrlDirect") if isinstance(job.get(key), str)]
    return urls


def application_urls(store: dict) -> list[str]:
    """The URL of each application's posting, and nothing else from the record."""
    apps = store.get("applications") if isinstance(store, dict) else None
    records = list(apps.values()) if isinstance(apps, dict) else apps if isinstance(apps, list) else []
    urls: list[str] = []
    for record in records:
        posting = record.get("posting") if isinstance(record, dict) else None
        if isinstance(posting, dict) and isinstance(posting.get("url"), str):
            urls.append(posting["url"])
    return urls


def _read(path: Path) -> dict:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def harvested_slugs(platform: str, root: Path | None = None) -> list[str]:
    boards = (_read(harvested_path(root)).get("boards") or {}).get(platform)
    out = []
    for row in boards if isinstance(boards, list) else []:
        slug = row.get("slug") if isinstance(row, dict) else None
        if isinstance(slug, str) and SLUG.match(slug):
            out.append(slug)
    return out


def merge_boards(curated: list[str], harvested: list[str]) -> tuple[list[str], set[str]]:
    """(boards to read, the harvested ones among them): curated first, a harvested slug the curated list already has is not added."""
    seen = {slug.lower() for slug in curated}
    added: list[str] = []
    for slug in harvested:
        if slug.lower() not in seen:
            seen.add(slug.lower())
            added.append(slug)
    return list(curated) + added, set(added)


def record_candidates(root: Path | None, urls) -> int:
    """Remember the board slugs a search's direct URLs name, for the next harvest. Returns how many were new."""
    found = extract(urls)
    if not any(found.values()):
        return 0
    path = candidates_path(root)
    data = _read(path)
    mine = data.setdefault("candidates", {})
    now = datetime.now(timezone.utc).isoformat()
    new = 0
    for platform, slugs in found.items():
        known = mine.setdefault(platform, {})
        lower = {s.lower() for s in known}
        for slug in slugs:
            if slug.lower() not in lower:
                known[slug] = {"firstSeen": now}
                new += 1
    if new:
        data["version"] = VERSION
        _atomic.write_private_text(path, json.dumps(data, indent=1, sort_keys=True))
    return new


def candidate_slugs(root: Path | None = None) -> dict[str, list[str]]:
    mine = _read(candidates_path(root)).get("candidates") or {}
    return {p: sorted(s for s in (mine.get(p) or {}) if isinstance(s, str) and SLUG.match(s)) for p in PLATFORMS}


def probe(platform: str, slug: str, get, info: dict | None = None) -> tuple[str, int]:
    """(status, postings) from the board's public API: the same request `verify` makes, with the reason it failed.

    Status words are the ones `board_health` stores: `ok` (a postings list, possibly empty), `slug_gone` (404 / 410, or a redirect where the platform answers a dead slug with one),
    `auth` (401 / 403), `rate_limit` (429), `server` (5xx), `network` (no answer), `bad_payload` (200 with another shape), `demo` (a vendor's shared demo board), `unknown`. When a
    platform has more than one host (Lever's EU instance) the first host that answers with a list wins, else the most telling failure of the hosts. No AI, no LinkedIn.
    `info`, when given, receives `name` when the answer itself names the company (`ats_boards.company_hint`): no extra request."""
    worst = "unknown"
    rank = {"slug_gone": 1, "bad_payload": 2, "demo": 2, "auth": 3, "server": 4, "rate_limit": 5, "network": 6}  # a later one says more about a board that may be alive
    no_redirect = platform in ats_boards.NO_REDIRECT
    for template in API[platform]:
        try:
            url = template.format(slug=slug)
            response = get(url, allow_redirects=False) if no_redirect else get(url)
        except Exception:  # a network error: this host did not answer
            status = "network"
        else:
            code = getattr(response, "status_code", 0)
            if code == 200:
                try:
                    if platform in ats_boards.NEW_PLATFORMS:
                        postings = ats_boards.postings_of(platform, response)
                    else:
                        data = response.json()
                        postings = data.get("jobs") if isinstance(data, dict) else data if platform == "lever" else None
                except ats_boards.DemoBoard:
                    return "demo", 0
                except Exception:
                    postings = None
                if isinstance(postings, list):
                    if info is not None and platform in ats_boards.NEW_PLATFORMS:
                        info["name"] = ats_boards.company_hint(platform, postings, response)
                    return "ok", len(postings)
                status = "bad_payload"
            elif code in (404, 410) or (no_redirect and 300 <= code < 400):
                status = "slug_gone"
            elif code in (401, 403):
                status = "auth"
            elif code == 429:
                status = "rate_limit"
            elif code >= 500:
                status = "server"
            else:
                status = "unknown"
        if rank.get(status, 0) > rank.get(worst, 0):
            worst = status
    return worst, 0


def verify(platform: str, slug: str, get) -> tuple[bool, int]:
    """(answered, postings) from the board's public API. `get(url)` returns an object with `.status_code` and `.json()`. A board
    that answers with a postings list, even an empty one, is real; a 404, an error or any other shape is not."""
    status, postings = probe(platform, slug, get)
    return status == "ok", postings


def write_harvested(root: Path | None, boards: dict[str, list[dict]]) -> None:
    payload = {"version": VERSION, "updatedAt": datetime.now(timezone.utc).isoformat(), "boards": boards}
    _atomic.write_private_text(harvested_path(root), json.dumps(payload, indent=1, sort_keys=True))


def current_harvested(root: Path | None = None) -> dict[str, list[dict]]:
    boards = _read(harvested_path(root)).get("boards") or {}
    return {p: [row for row in boards.get(p) or [] if isinstance(row, dict) and isinstance(row.get("slug"), str)] for p in PLATFORMS}
