"""How one search ended, and how a search that hit the results cap is cut into narrower ones. Pure functions, no network.

States of a search (separate on purpose; none of them is "complete" except the first):

    complete       the answer was shorter than the cap and no 429 was seen: everything the window holds was read
    capped         the answer reached the cap (`resultsPerSearch`): the window holds more ads than were read
    rate_limited   JobSpy logged an HTTP 429 during the search (after the one retry, when the retry did not clear it)
    failed         every site that could answer raised: nothing was read, and an empty answer proves nothing

A round count (10, 20, ...) is a LinkedIn page boundary and may mean a cut-short read; it is only `roundCount`, a note,
and never changes the state.

A capped search is cut by location first (a region into its countries: the discovery config's `locationSplits`, or the
members of the region in the shared geography table via `locationSplitRegions`), then by term (the term plus each of the
config's `termQualifiers`). A child that is capped is cut by the other dimension. Every split ad also stays in the parent's
own result; the importer's dedupe merges the overlap.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

COMPLETE = "complete"
CAPPED = "capped"
RATE_LIMITED = "rate_limited"
FAILED = "failed"
STATES = (COMPLETE, CAPPED, RATE_LIMITED, FAILED)

ROUND_PAGE = 10  # LinkedIn answers in pages of this many cards


def classify(rows: int, *, rate_limited: bool, every_site_failed: bool, cap: int) -> tuple[str, bool]:
    """(state, roundCount). `rows` is the raw answer, before any title filter or dedupe. A 429 outranks the cap: a throttled
    search that happens to reach the cap is still one that was throttled."""
    if every_site_failed and rows == 0:
        return FAILED, False
    round_count = rows > 0 and rows % ROUND_PAGE == 0 and rows < cap
    if rate_limited:
        return RATE_LIMITED, round_count
    if rows >= cap:
        return CAPPED, False
    return COMPLETE, round_count


def _geography_countries(region_code: str, geography_path: Path) -> list[str]:
    try:
        table = json.loads(Path(geography_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    names = [c.get("name") for c in table.get("countries") or [] if region_code in (c.get("regions") or [])]
    return [n for n in names if isinstance(n, str) and n]


def _fold(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def kept_whole(location: str, settings: dict) -> bool:
    """True for a location the owner keeps from being cut at all, by place or by term (`noSplitLocations`): its capped search stays one search."""
    key = _fold(location)
    return any(_fold(name) == key for name in settings.get("noSplitLocations") or [])


def terms_for(location: str, terms: list[str], settings: dict) -> list[str]:
    """The profile's terms a place is searched with: all of them, or (`locationTerms`) only the ones the config keeps for it. The config never adds a term the
    profile does not have, and a list that keeps none of them keeps all of them (a place is never silently left unsearched)."""
    key = _fold(location)
    allowed = {_fold(name): items for name, items in (settings.get("locationTerms") or {}).items()}.get(key)
    if allowed is None:
        return list(terms)
    wanted = {_fold(term) for term in allowed}
    kept = [term for term in terms if _fold(term) in wanted]
    return kept or list(terms)


def location_children(location: str, settings: dict, geography_path: Path) -> list[str]:
    """The narrower locations a broad one is cut into, from the config; empty when the location has no split."""
    if not settings.get("splitByLocation"):
        return []
    key = _fold(location)
    explicit = {_fold(name): items for name, items in (settings.get("locationSplits") or {}).items()}
    if key in explicit:
        return list(explicit[key])
    region = {_fold(name): code for name, code in (settings.get("locationSplitRegions") or {}).items()}.get(key)
    return _geography_countries(region, geography_path) if region else []


def term_children(term: str, settings: dict) -> list[str]:
    """The more specific terms a broad one is cut into: the term plus each qualifier it does not already contain."""
    if not settings.get("splitByTerm"):
        return []
    folded = _fold(term)
    out, seen = [], set()
    for qualifier in settings.get("termQualifiers") or []:
        if _fold(qualifier) and _fold(qualifier) not in folded and _fold(qualifier) not in seen:
            seen.add(_fold(qualifier))
            out.append(f"{term} {qualifier}".strip())
    return out
