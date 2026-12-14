"""The company watchlist (owner brief 2026-12-02): companies the owner follows, with the LinkedIn company id and the ATS boards each one resolves to.

    data/config/watchlist.json  { "version": 1, "updatedAt": "...",
                                  "companies": { "<companyKey>": { "name", "names": [spellings seen], "addedAt", "resolvedAt",
                                      "linkedin": { "id": int | null, "status", "displayName", "checkedAt", "jobsSeen" },
                                      "boards": [ { "platform", "slug", "postings", "verifiedAt", "nameMatch": true | false | null } ] } } }

The server is the master; the browser keeps no copy (the API reaches this through the CLI at the bottom, scripts/watchlist-handler.js). Written atomically, under
a lock, mode 600. A company is matched by `company_key` (the same key the ledger uses), so "Acme Inc." and "ACME" are one entry.

Where each part comes from (owner brief 2026-12-02 asks for reliability before use):
  * ATS board: a slug is guessed from the company name (`slug_guesses`) and stored only after the platform's public API answered with a postings list
    (`board_harvest.verify`, ApplyPack `ats-probe.ts` `probeAts` is the benchmark for "verify the slug with a real fetch"). Greenhouse also names the board
    (`/v1/boards/<slug>`), which is compared with the company (`nameMatch`); Ashby and Lever answer no name, so `nameMatch` is null there and the screen says
    "name not confirmed". A slug can belong to another company of the same name: that is why the match state is stored, shown and removable.
  * LinkedIn id: the public guest typeahead (`jobs-guest/api/typeaheadHits`) names candidates with their numeric id. An id is stored only when exactly one
    candidate carries the company's key AND a guest search filtered on that id returns ads whose company is that company (`verified`). One exact name with no
    ads to check is `unverified` (not used); several equal names are `ambiguous`; none is `not_found`. Nothing is guessed. No candidate data is sent: only
    the company's public name and the id.
Re-scrape reads `linkedin_ids()` and `board_slugs()`; only `verified` ids are used.
"""

from __future__ import annotations

import fcntl
import importlib.util
import json
import os
import re
import sys
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

if str(Path(__file__).resolve().parent) not in sys.path:  # run as a script by the Node API
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import ats_boards  # noqa: E402
import board_harvest  # noqa: E402
import board_health  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"_watchlist_{name}", ROOT / "python" / "job_scoring" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_atomic = _load("atomic_write")
_backup = _load("auto_backup")
company_key = _load("company_key").company_key
_employer_key = _load("employer_key")

VERSION = 1
MAX_COMPANIES = 300  # was 200: a starter-pack import adds up to about a hundred
MAX_NAME = 120
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
TYPEAHEAD = "https://www.linkedin.com/jobs-guest/api/typeaheadHits?typeaheadType=COMPANY&query={query}"
GUEST_SEARCH = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords={keywords}&f_C={company_id}&start=0"
GREENHOUSE_NAME = "https://boards-api.greenhouse.io/v1/boards/{slug}"
PAUSE_SEC = 2.0  # between two requests to LinkedIn
MAX_SLUGS = 4  # name-derived guesses per company


class WatchlistError(RuntimeError):
    """The file exists but cannot be used. It is left as it is."""


def path() -> Path:
    explicit = os.environ.get("HOLOJOB_WATCHLIST")
    return Path(explicit) if explicit else ROOT / "data" / "config" / "watchlist.json"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def empty() -> dict:
    return {"version": VERSION, "updatedAt": None, "companies": {}}


def read() -> dict:
    target = path()
    if not target.exists():
        return empty()
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise WatchlistError(f"{target.name} is unreadable ({exc.__class__.__name__})") from exc
    if not (isinstance(data, dict) and isinstance(data.get("companies"), dict) and data.get("version") == VERSION):
        raise WatchlistError(f"{target.name} has an unexpected shape")
    return {**empty(), **data, "companies": {k: v for k, v in data["companies"].items() if isinstance(v, dict)}}


@contextmanager
def _locked():
    target = path()
    _atomic.make_private_dirs(target.parent)
    private = lambda name, flags: os.open(name, flags, _atomic.PRIVATE_FILE_MODE)  # noqa: E731
    with open(target.with_name(f".{target.name}.lock"), "a", opener=private) as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _write(data: dict) -> None:
    data["updatedAt"] = now_iso()
    text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    _backup.backup_before_write(path(), text, data_root=ROOT / "data")  # a failed backup raises: nothing is written
    _atomic.write_private_text(path(), text)


def view(data: dict | None = None, error: str | None = None) -> dict:
    """The rows the screen shows. Each board carries its `health` and each company a `health` of its own (board_health.py): the state (`unchecked`, `ok`, `quiet`,
    `failing`, `failed`), the last successful check, the last time a board held a posting. Quiet (answers, no postings for 14 days) is never Failed."""
    data = data or empty()
    ledger = board_health.read()
    rows = []
    for key, entry in sorted(data["companies"].items(), key=lambda kv: str(kv[1].get("name") or "").lower()):
        boards = [{**b, "health": board_health.describe(b.get("platform"), b.get("slug"), ledger)} for b in entry.get("boards") or [] if isinstance(b, dict)]
        healths = [b["health"] for b in boards]
        reachable = [h["lastReachableAt"] for h in healths if h["lastReachableAt"]]
        health = {
            "state": board_health.company_state([h["state"] for h in healths]) if boards else "no_boards",
            "lastCheckedAt": max((h["lastCheckedAt"] for h in healths if h["lastCheckedAt"]), default=None),
            "lastSuccessAt": max(reachable, default=None),
            "lastPostingsAt": max((h["lastPostingsAt"] for h in healths if h["lastPostingsAt"]), default=None),
            "postings": sum(int(h["postings"] or 0) for h in healths) if healths and any(h["postings"] is not None for h in healths) else None,
        }
        rows.append({
            "key": key, "name": entry.get("name"), "names": entry.get("names") or [], "addedAt": entry.get("addedAt"), "resolvedAt": entry.get("resolvedAt"),
            "linkedin": entry.get("linkedin"), "boards": boards, "health": health, "origin": entry.get("origin"),
        })
    return {"companies": rows, "updatedAt": data.get("updatedAt"), "limit": MAX_COMPANIES, **({"error": error} if error else {})}


def get() -> dict:
    try:
        return {"ok": True, **view(read())}
    except WatchlistError as exc:
        return {"ok": False, **view(None, f"{exc}; the watchlist is empty until it is fixed or removed")}


def add(name, now: str | None = None) -> dict:
    """Follow a company. No network call: `resolve` does that. Adding a company already followed adds its spelling as another name."""
    text = " ".join(str(name or "").split())[:MAX_NAME]
    if not text:
        return {"ok": False, "errors": ["a company name is needed"]}
    key = company_key(text)
    if not key:
        return {"ok": False, "errors": ["that name has no letters or digits"]}
    if _employer_key.is_placeholder(text):  # "Unknown" is what a feed writes for no employer: following it would follow every employer-less ad
        return {"ok": False, "errors": ["that name says no company (an ad with no employer), so it cannot be followed"]}
    with _locked():
        try:
            data = read()
        except WatchlistError as exc:
            return {"ok": False, "errors": [f"{exc}; fix or remove the file, it was left as it is"]}
        entry = data["companies"].get(key)
        if entry is None and len(data["companies"]) >= MAX_COMPANIES:
            return {"ok": False, "errors": [f"the watchlist holds {MAX_COMPANIES} companies at most"]}
        if entry is None:
            entry = data["companies"][key] = {"name": text, "names": [text], "addedAt": now or now_iso(), "resolvedAt": None, "linkedin": None, "boards": []}
        elif text not in entry["names"]:
            entry["names"] = [*entry["names"], text][-10:]
        _write(data)
    return {"ok": True, "key": key, **view(data)}


def remove(key) -> dict:
    with _locked():
        try:
            data = read()
        except WatchlistError as exc:
            return {"ok": False, "errors": [f"{exc}; fix or remove the file, it was left as it is"]}
        if key not in data["companies"]:
            return {"ok": False, "errors": ["that company is not on the watchlist"]}
        del data["companies"][key]
        _write(data)
    return {"ok": True, **view(data)}


# --- what Re-scrape reads ------------------------------------------------------------------------------------------------------------------------

def linkedin_ids(data: dict | None = None) -> list[int]:
    """The verified LinkedIn company ids, sorted. An unverified, ambiguous or missing id is never used."""
    data = data if data is not None else _safe_read()
    ids = {int(e["linkedin"]["id"]) for e in data["companies"].values()
           if isinstance(e.get("linkedin"), dict) and e["linkedin"].get("status") == "verified" and isinstance(e["linkedin"].get("id"), int)}
    return sorted(ids)


def board_slugs(platform: str, data: dict | None = None) -> list[tuple[str, str]]:
    """[(slug, company name)] of the watched companies' verified boards on one platform."""
    data = data if data is not None else _safe_read()
    out = []
    for entry in data["companies"].values():
        for board in entry.get("boards") or []:
            if isinstance(board, dict) and board.get("platform") == platform and isinstance(board.get("slug"), str) and board_harvest.SLUG.match(board["slug"]):
                out.append((board["slug"], str(entry.get("name") or board["slug"])))
    return out


def _safe_read() -> dict:
    try:
        return read()
    except WatchlistError:
        return empty()


# --- resolving -----------------------------------------------------------------------------------------------------------------------------------

def slug_guesses(name: str) -> list[str]:
    """Board slugs a company's name suggests, most likely first: the company key joined ("acme-labs" -> acmelabs, acme-labs), then its first word."""
    words = company_key(name).split()
    if not words:
        return []
    guesses = ["".join(words), "-".join(words), words[0]]
    seen: list[str] = []
    for g in guesses:
        if g and board_harvest.SLUG.match(g) and g not in seen:
            seen.append(g)
    return seen[:MAX_SLUGS]


def _http_get(url: str, **kwargs):
    import requests
    return requests.get(url, timeout=25, headers={"User-Agent": USER_AGENT, "Accept": "application/json, text/xml, text/html"}, **kwargs)


def resolve_boards(name: str, get=_http_get, sleep=time.sleep) -> list[dict]:
    """Verified boards for a company: on each platform the first guess that answers with a postings list. Never raises.

    The same three states as the pasted-link path (`watchlist_boards.verdict`): a guess that holds ads is stored plainly; an EMPTY answer is stored only with a marker,
    `emptyBoard: "valid_empty"` (the vendor 404s a dead slug, so the guess is a real board that has no ads now) or `"unverified"` (the vendor cannot tell a dead slug
    from an empty board), and only when no other guess of that platform holds ads: a guessed slug that answers empty is weak evidence and never beats one with ads. A guess the
    vendor 404s (not found) or cannot answer (gated, rate-limited, unreachable: cannot verify) is not stored; the board health records how it answered."""
    key = company_key(name)
    found: list[dict] = []
    for platform in board_harvest.PLATFORMS:
        empty_hit = None
        chosen = None
        for slug in slug_guesses(name):
            status, postings = board_harvest.probe(platform, slug, get)
            sleep(0.4)
            if status != "ok":
                continue
            if postings > 0:
                chosen = (slug, postings, None)
                break
            if empty_hit is None:
                empty_hit = (slug, 0, "valid_empty" if platform in ats_boards.DEAD_SLUG_ANSWER else "unverified")
        chosen = chosen or empty_hit
        if not chosen:
            continue
        slug, postings, empty = chosen
        match: bool | None = None
        if platform == "greenhouse":
            try:
                reply = get(GREENHOUSE_NAME.format(slug=slug))
                title = reply.json().get("name") if reply.status_code == 200 else None
                match = bool(title) and company_key(str(title)) == key
            except Exception:
                match = None
        board_health.record_probe(platform, slug, "ok", postings)
        found.append({"platform": platform, "slug": slug, "postings": postings, "verifiedAt": now_iso(), "nameMatch": match, **({"emptyBoard": empty} if empty else {})})
    return found


_CARD_COMPANY = re.compile(r'hidden-nested-link"[^>]*>\s*([^<]+?)\s*</a>')


def _fold(text: str) -> str:
    return " ".join(str(text or "").casefold().split())


def _check_ads(company_id: int, key: str, get, sleep) -> tuple[str, int]:
    """("verified" | "mismatch" | "no_ads" | "rate_limited", ads seen): a guest search filtered on the id, whose ads must name the company."""
    sleep(PAUSE_SEC)
    try:
        cards = get(GUEST_SEARCH.format(keywords="", company_id=company_id))
        if cards.status_code == 429:
            return "rate_limited", 0
        names = _CARD_COMPANY.findall(cards.text) if cards.status_code == 200 else []
    except Exception:
        names = []
    if not names:
        return "no_ads", 0
    return ("verified" if all(company_key(n) == key for n in names) else "mismatch"), len(names)


def resolve_linkedin(name: str, get=_http_get, sleep=time.sleep) -> dict:
    """{"id", "status", "displayName", "checkedAt", "jobsSeen"}. The id is stored only as `verified`.

    Candidates are the typeahead hits with exactly the company's name (else those with its key: "Google Israel" folds to "google"); at most three are checked.
    `verified`: exactly one candidate's guest search returns ads that all name the company. `ambiguous`: more than one does. `unverified`: one exact name and no
    ad to check it against. `mismatch`: its ads belong to another company. `not_found`, `failed`, `rate_limited` as they say. A 429 stops the checks at once."""
    key = company_key(name)
    base = {"id": None, "displayName": None, "checkedAt": now_iso(), "jobsSeen": 0}
    try:
        reply = get(TYPEAHEAD.format(query=_quote(name)))
        if reply.status_code == 429:
            return {**base, "status": "rate_limited"}
        if reply.status_code != 200:
            return {**base, "status": "failed"}
        hits = reply.json()
    except Exception:
        return {**base, "status": "failed"}
    named = [h for h in hits if isinstance(h, dict) and str(h.get("id") or "").isdigit()] if isinstance(hits, list) else []
    candidates = [h for h in named if _fold(h.get("displayName")) == _fold(name)] or [h for h in named if company_key(str(h.get("displayName") or "")) == key]
    if not candidates:
        return {**base, "status": "not_found"}
    verified, results = [], []
    for hit in candidates[:3]:
        state, seen = _check_ads(int(hit["id"]), key, get, sleep)
        if state == "rate_limited":
            return {**base, "status": "rate_limited"}
        results.append(state)
        if state == "verified":
            verified.append((int(hit["id"]), str(hit.get("displayName") or "")[:120], seen))
    if len(verified) == 1:
        company_id, display, seen = verified[0]
        return {**base, "id": company_id, "displayName": display, "status": "verified", "jobsSeen": seen}
    if len(verified) > 1:
        return {**base, "status": "ambiguous"}
    if len(candidates) == 1:
        only = candidates[0]
        return {**base, "id": int(only["id"]), "displayName": str(only.get("displayName") or "")[:120], "status": "mismatch" if results == ["mismatch"] else "unverified"}
    return {**base, "status": "ambiguous" if len(candidates) > 1 and "mismatch" not in results else "mismatch"}


def _quote(text: str) -> str:
    from urllib.parse import quote
    return quote(text, safe="")


def resolve(key: str, get=_http_get, sleep=time.sleep) -> dict:
    """Resolve one followed company (network). The file is not locked while the requests run; the result is merged in afterwards."""
    try:
        data = read()
    except WatchlistError as exc:
        return {"ok": False, "errors": [str(exc)]}
    entry = data["companies"].get(key)
    if not entry:
        return {"ok": False, "errors": ["that company is not on the watchlist"]}
    name = entry["name"]
    linkedin = resolve_linkedin(name, get, sleep)
    boards = resolve_boards(name, get, sleep)
    with _locked():
        data = read()
        if key not in data["companies"]:
            return {"ok": False, "errors": ["that company was removed meanwhile"]}
        data["companies"][key].update(linkedin=linkedin, boards=boards, resolvedAt=now_iso())
        _write(data)
    return {"ok": True, **view(data)}


def reprobe(key: str, get=_http_get, sleep=time.sleep) -> dict:
    """Re-check the boards already stored for one company: one public request per board (`board_harvest.probe`), nothing else. No AI call, no LinkedIn request, no new
    slug guess, no change to which boards the company has: it records how each board answered (`board_health`) and refreshes its posting count when it answered. A board
    that no longer answers stays on the list, marked by its health, so the owner decides whether to remove it."""
    try:
        data = read()
    except WatchlistError as exc:
        return {"ok": False, "errors": [str(exc)]}
    entry = data["companies"].get(key)
    if not entry:
        return {"ok": False, "errors": ["that company is not on the watchlist"]}
    boards = [b for b in entry.get("boards") or [] if isinstance(b, dict) and b.get("platform") in board_harvest.KNOWN_PLATFORMS and isinstance(b.get("slug"), str)]
    if not boards:
        return {"ok": False, "errors": ["this company has no stored board to re-check: use Look up first"]}
    results = []
    for i, board in enumerate(boards):
        if i:
            sleep(0.4)
        status, postings = board_harvest.probe(board["platform"], board["slug"], get)
        results.append((board["platform"], board["slug"], status, postings if status == "ok" else None))
    board_health.record_many(results)
    with _locked():
        data = read()
        if key not in data["companies"]:
            return {"ok": False, "errors": ["that company was removed meanwhile"]}
        answered = {(p, s): n for p, s, status, n in results if status == "ok"}
        for board in data["companies"][key].get("boards") or []:
            hit = answered.get((board.get("platform"), board.get("slug")))
            if hit is not None:
                board.update(postings=hit, verifiedAt=now_iso())
        _write(data)
    return {"ok": True, "key": key, **view(data)}


def _cli(argv: list[str]) -> int:
    """`get`, `add` ({name}), `remove` ({key}), `resolve` ({key}), `reprobe` ({key}), `add-links` ({text}), `add-board` ({name, platform, slug}), `packs`, `import-pack` ({segments}): JSON on stdin, one JSON object on stdout."""
    command = argv[0] if argv else ""
    raw = sys.stdin.read() if command not in ("get", "packs") else ""
    try:
        args = json.loads(raw) if raw.strip() else {}
    except ValueError:
        args = None
    if not isinstance(args, dict):
        print(json.dumps({"ok": False, "errors": ["input must be a JSON object"]}))
        return 0
    if command == "get":
        print(json.dumps(get()))
    elif command == "add":
        print(json.dumps(add(args.get("name"))))
    elif command == "remove":
        print(json.dumps(remove(args.get("key"))))
    elif command == "resolve":
        print(json.dumps(resolve(args.get("key"))))
    elif command == "reprobe":
        print(json.dumps(reprobe(args.get("key"))))
    elif command in ("add-links", "packs", "import-pack", "add-board"):
        import watchlist_boards  # noqa: PLC0415 - it imports this module; loaded only for these commands

        if command == "add-links":
            print(json.dumps(watchlist_boards.add_links(args.get("text"))))
        elif command == "add-board":
            print(json.dumps(watchlist_boards.add_named_board(args.get("name"), args.get("platform"), args.get("slug"))))
        elif command == "packs":
            print(json.dumps(watchlist_boards.packs()))
        else:
            print(json.dumps(watchlist_boards.import_pack(args.get("segments"))))
    else:
        print("usage: watchlist.py get|add|remove|resolve|reprobe|add-links|packs|import-pack  (JSON on stdin)", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
