"""Adding boards to the watchlist by pasted link, and starter packs (owner brief 2026-12-10, phase 2).

Benchmark: ApplyPack `src/web/add-company.ts` (several links, one board each), `src/ats-probe.ts` (probe before adding) and `src/starter-packs/` with ADR 0017 (a catalog of
hand-verified pinned boards; a board is accepted only with at least one posting; every company not added is listed, never dropped). The store and the key are `watchlist.py`'s:
there is no second registry. No AI call and no LinkedIn request anywhere in here; the only requests are one public board request per link or pinned board.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path

import ats_boards
import board_harvest
import board_health
import watchlist as wl

MAX_LINKS = 40  # per paste
PACKS_FILE = Path(__file__).resolve().parent / "starter_packs.json"
SAY = {
    "slug_gone": "no board answers under this address (404 or redirect)",
    "auth": "the board is gated (401/403)",
    "rate_limit": "the vendor answered 429: try again later",
    "server": "the vendor answered with a server error",
    "network": "the vendor could not be reached",
    "bad_payload": "the answer is not this platform's posting list",
    "demo": "the vendor's shared demo board, not this company's",
    "unknown": "the vendor answered in a way that is not understood",
}


def verdict(platform: str, status: str, postings) -> str:
    """The three states of a board, kept distinct: `postings` (it holds ads), `valid_empty` (it answers with an empty list on a vendor that 404s a dead slug), `unverified` (an empty
    answer on a vendor that cannot tell a dead slug from an empty board), `not_found` (the vendor says no such board), `cannot_verify` (gated, rate-limited, server error, no
    answer or an unreadable answer: nothing is known about the board)."""
    if status == "ok":
        if (postings or 0) > 0:
            return "postings"
        return "valid_empty" if platform in ats_boards.DEAD_SLUG_ANSWER else "unverified"
    return "not_found" if status == "slug_gone" else "cannot_verify"


def board_of_link(link: str) -> tuple[str, str] | None:
    """(platform, slug) of a board or posting link on any of the nine platforms; None for any other link."""
    return board_harvest.slug_from_url(link) or ats_boards.board_from_url(link)


def split_links(text) -> list[str]:
    """The links in a pasted text, in order, once each. Anything that is not a link is kept as it is (it is reported, never dropped)."""
    seen: list[str] = []
    for part in re.split(r"[\s,;]+", str(text or "")):
        part = part.strip().strip("<>\"'")
        if part and part not in seen:
            seen.append(part)
    return seen


def _board_name(platform: str, slug: str, hint: str, get) -> str:
    if platform == "greenhouse":
        try:
            reply = get(wl.GREENHOUSE_NAME.format(slug=slug))
            title = reply.json().get("name") if reply.status_code == 200 else None
            if title:
                return " ".join(str(title).split())[: wl.MAX_NAME]
        except Exception:
            pass
    return " ".join(str(hint or "").split())[: wl.MAX_NAME] or ats_boards.humanise(slug)[: wl.MAX_NAME]


def _put_board(data: dict, name: str, board: dict, origin: str, at: str) -> str:
    """Add the board to the company of that name (created when new). Returns "added", "board_added" (the company was already watched) or "exists"."""
    key = wl.company_key(name)
    entry = data["companies"].get(key)
    state = "added"
    if entry is None:
        entry = data["companies"][key] = {"name": name, "names": [name], "addedAt": at, "resolvedAt": at, "linkedin": None, "boards": [], "origin": origin}
    else:
        state = "board_added"
        if name not in entry.get("names", []):
            entry["names"] = [*entry.get("names", []), name][-10:]
    boards = entry.setdefault("boards", [])
    if any(b.get("platform") == board["platform"] and str(b.get("slug")).lower() == board["slug"].lower() for b in boards if isinstance(b, dict)):
        return "exists"
    boards.append(board)
    entry["resolvedAt"] = entry.get("resolvedAt") or at
    return state


def _store(results: list[dict], origin_of, extra: dict) -> dict:
    """Write every `found` row under the lock; a row that does not fit gets `limit`, a read failure of the file stops it with the file untouched."""
    with wl._locked():
        try:
            data = wl.read()
        except wl.WatchlistError as exc:
            return {"ok": False, "errors": [f"{exc}; fix or remove the file, it was left as it is"]}
        at = wl.now_iso()
        for row in results:
            if row["state"] != "found":
                continue
            if wl.company_key(row["name"]) not in data["companies"] and len(data["companies"]) >= wl.MAX_COMPANIES:
                row.update(state="limit", reason=f"the watchlist holds {wl.MAX_COMPANIES} companies at most")
                continue
            empty = {"emptyBoard": row["verdict"]} if row.get("verdict") in ("valid_empty", "unverified") else {}  # shown beside the board; absent once it holds ads
            board = {"platform": row["platform"], "slug": row["slug"], "postings": row["postings"], "verifiedAt": at, "nameMatch": None, **empty, **extra}
            row["state"] = _put_board(data, row["name"], board, origin_of(row), at)
        wl._write(data)
    return {"ok": True, "results": results, **wl.view(data)}


def add_links(text, get=wl._http_get, sleep=time.sleep) -> dict:
    """Watch the companies behind several pasted board links at once. Each link is read as a board of one of nine platforms and asked once (`board_harvest.probe`); it is stored
    only when the vendor says the board exists (a postings list, even an empty one: `verdict`). A link that is not a board, a board that does not answer and a vendor demo board are reported with the reason, never dropped
    silently. A board with no posting is stored (the owner pasted it on purpose): its health will say Quiet."""
    links = split_links(text)
    if not links:
        return {"ok": False, "errors": ["paste at least one link to a company's job board"]}
    if len(links) > MAX_LINKS:
        return {"ok": False, "errors": [f"at most {MAX_LINKS} links at a time ({len(links)} pasted)"]}
    results, probes = [], []
    for i, link in enumerate(links):
        board = board_of_link(link)
        if board is None:
            results.append({"link": link, "state": "not_a_board", "reason": "not a board link of Ashby, Greenhouse, Lever, Recruitee, Breezy, BambooHR, Pinpoint, Personio or Teamtailor"})
            continue
        platform, slug = board
        if i:
            sleep(0.4)
        info: dict = {}
        status, postings = board_harvest.probe(platform, slug, get, info)
        probes.append((platform, slug, status, postings if status == "ok" else None))
        said = verdict(platform, status, postings)
        if status != "ok":
            results.append({"link": link, "state": "unreachable", "platform": platform, "slug": slug, "status": status, "verdict": said, "reason": SAY.get(status, SAY["unknown"])})
            continue
        results.append({"link": link, "state": "found", "platform": platform, "slug": slug, "postings": postings, "verdict": said,
                        "name": _board_name(platform, slug, info.get("name", ""), get)})
    board_health.record_many(probes)
    return _store(results, lambda row: "link", {})


def add_named_board(name, platform, slug, get=wl._http_get, sleep=time.sleep) -> dict:
    """Watch one company under the NAME the owner gives, bound to an explicit board (owner decision 2026-12-14). For a company whose board address is not its name (Fin's
    Greenhouse board is `intercom`), which a name guess would never find. The board is asked once and stored only when the vendor says it exists (`verdict`); the entry is
    marked `explicit: true`, so the screen and the file say the binding was the owner's, not a guess. The company key, the store and the reading of the board are the
    watchlist's own: ads from this board carry the given name as their company. No LinkedIn request, no AI call, no other board."""
    text = " ".join(str(name or "").split())[: wl.MAX_NAME]
    platform, slug = str(platform or "").strip().lower(), str(slug or "").strip()
    if not text or not wl.company_key(text) or wl._employer_key.is_placeholder(text):
        return {"ok": False, "errors": ["a company name is needed"]}
    if platform not in board_harvest.KNOWN_PLATFORMS or not board_harvest.SLUG.match(slug):
        return {"ok": False, "errors": ["the board needs one of the nine platforms and a valid board address"]}
    info: dict = {}
    status, postings = board_harvest.probe(platform, slug, get, info)
    board_health.record_many([(platform, slug, status, postings if status == "ok" else None)])
    said = verdict(platform, status, postings)
    if status != "ok":
        return {"ok": False, "errors": [f"{platform}/{slug}: {SAY.get(status, SAY['unknown'])}"], "verdict": said}
    row = {"link": f"{platform}/{slug}", "state": "found", "platform": platform, "slug": slug, "postings": postings, "verdict": said, "name": text}
    return _store([row], lambda r: "named", {"explicit": True})


def packs() -> dict:
    """The starter-pack segments with how many of their companies are already watched. No network."""
    catalog = json.loads(PACKS_FILE.read_text(encoding="utf-8"))
    data = wl._safe_read()
    boards = {(b.get("platform"), str(b.get("slug")).lower()) for e in data["companies"].values() for b in e.get("boards") or [] if isinstance(b, dict)}
    segments = []
    for segment in catalog["segments"]:
        members = [c for c in catalog["companies"] if c["segment"] == segment["id"]]
        segments.append({**segment, "total": len(members), "watched": sum(1 for c in members if (c["platform"], c["slug"].lower()) in boards), "names": [c["name"] for c in members]})
    return {"ok": True, "segments": segments, "source": catalog["$comment"]}


def import_pack(segment_ids, get=wl._http_get, sleep=time.sleep) -> dict:
    """Watch the companies of the chosen starter-pack segments. Each pinned board is asked once and stored when the vendor says it exists (ADR 0017 asked for a posting; that was replaced 2026-12-10: every vendor
    here answers a dead slug with a 404 or redirect, so an empty list is a valid empty board; the pins themselves are checked by `scripts/verify_starter_packs.py`). Pinpoint's demo board is refused. Every company that is not added is listed with its reason. Nothing is guessed: no other slug is tried."""
    catalog = json.loads(PACKS_FILE.read_text(encoding="utf-8"))
    wanted = [str(x) for x in segment_ids] if isinstance(segment_ids, list) else []
    known = {s["id"] for s in catalog["segments"]}
    if not wanted or any(w not in known for w in wanted):
        return {"ok": False, "errors": ["choose one or more of the starter-pack segments: " + ", ".join(sorted(known))]}
    results, probes = [], []
    for i, entry in enumerate(c for c in catalog["companies"] if c["segment"] in wanted):
        if i:
            sleep(0.4)
        status, postings = board_harvest.probe(entry["platform"], entry["slug"], get)
        probes.append((entry["platform"], entry["slug"], status, postings if status == "ok" else None))
        base = {"name": entry["name"], "platform": entry["platform"], "slug": entry["slug"], "segment": entry["segment"]}
        said = verdict(entry["platform"], status, postings)
        if status != "ok":
            results.append({**base, "state": "unresolved", "status": status, "verdict": said, "reason": SAY.get(status, SAY["unknown"])})
        else:
            results.append({**base, "state": "found", "postings": postings, "verdict": said})
    board_health.record_many(probes)
    return _store(results, lambda row: f"pack:{row['segment']}", {"pinned": True})
