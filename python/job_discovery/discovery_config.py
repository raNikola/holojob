"""The discovery search settings: window overlap, retry pause, pacing, the bound on extra searches, how a capped search is cut.

Defaults live in `discovery_defaults.json` (tracked); the owner overrides any key in `data/config/discovery.json`
(`HOLOJOB_DISCOVERY_CONFIG` moves it). A missing file, an unreadable one, or a key of the wrong kind falls back to the
default for that key and is reported in `problems`; discovery never stops for a bad setting. Nothing here is a limit
written into code: the numbers are read from these two files.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULTS_PATH = Path(__file__).resolve().parent / "discovery_defaults.json"

# key -> (kind, minimum, maximum) for numbers; ("choice", names), "bool", "strlist" and "map" for the rest.
_SCHEMA: dict[str, tuple] = {
    "resultsPerSearch": ("int", 1, 500),
    "defaultWindowHours": ("int", 1, 24 * 90),
    "windowOverlapHours": ("num", 0, 24 * 14),
    "maxWindowHours": ("int", 1, 24 * 90),
    "rateLimitRetryPauseSec": ("num", 0, 3600),
    "pauseBetweenSearchesSec": ("num", 0, 600),
    "maxExtraSearchesPerRun": ("int", 0, 1000),
    # How the extra searches are chosen (owner decision 2026-12-03, search_yield.py): the slots of the budget kept for one first-level piece of every
    # capped base search, then the slots for places never tried or low yield (mean at or under extraSearchLowYieldKept); the rest go by yield.
    # extraSearchRepeatDecay: the factor for each piece already picked in the same place.
    "extraSearchCoverageSlots": ("int", 0, 1000),
    "extraSearchRecheckSlots": ("int", 0, 1000),
    "extraSearchLowYieldKept": ("num", 0, 500),
    "extraSearchRepeatDecay": ("num", 0.05, 1),
    "splitByLocation": ("bool",),
    "splitByTerm": ("bool",),
    "locationSplits": ("map",),
    "noSplitLocations": ("strlist",),
    # A place searched with only some of the profile's terms (owner decision 2026-12-02): place -> the terms it keeps. The terms themselves are never changed or added.
    "locationTerms": ("map",),
    # Search-only places added to the LinkedIn searches beside the profile's own (owner decision 2026-12-02): they are not preferences, scoring never reads them.
    "linkedinExtraLocations": ("strlist",),
    "locationSplitRegions": ("regionmap",),
    "termQualifiers": ("strlist",),
    # LinkedIn engine (owner decision 2026-12-02): "jobdrop" (default, own virtualenv, subprocess) or "jobspy" (the rollback).
    "linkedinEngine": ("choice", ("jobdrop", "jobspy")),
    # Deferred description fetch (JobDrop engine only): search without descriptions, title filter, then one detail request per ad that
    # passed and has no stored text. The cap, the pause and the stop are for those detail requests.
    "deferDescriptions": ("bool",),
    "maxDescriptionFetchesPerRun": ("int", 0, 5000),
    "descriptionPauseSec": ("num", 0, 60),
    "descriptionStopAfter429": ("int", 1, 50),
    # Stapply dataset source (owner decision 2026-12-02): the row cap of one query, the query time limit, the bounded description fallback.
    "stapplyMaxRows": ("int", 100, 50000),
    "stapplyMaxAgeDays": ("int", 1, 3650),  # an ad whose reliable posting date is older than this is dropped with the reason too_old
    "stapplyQueryTimeoutSec": ("num", 30, 3600),
    "stapplyMaxDescriptionFetches": ("int", 0, 500),
    "stapplyDescriptionPauseSec": ("num", 0, 60),
}


def config_path() -> Path:
    override = os.environ.get("HOLOJOB_DISCOVERY_CONFIG")
    return Path(override) if override else ROOT / "data" / "config" / "discovery.json"


def _valid(key: str, value):
    spec = _SCHEMA[key]
    kind = spec[0]
    if kind in ("int", "num"):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return False
        if kind == "int" and int(value) != value:
            return False
        return spec[1] <= value <= spec[2]
    if kind == "bool":
        return isinstance(value, bool)
    if kind == "choice":
        return isinstance(value, str) and value in spec[1]
    if kind == "strlist":
        return isinstance(value, list) and all(isinstance(item, str) and item.strip() for item in value)
    if kind == "map":
        return isinstance(value, dict) and all(
            isinstance(name, str) and isinstance(items, list) and all(isinstance(i, str) and i.strip() for i in items)
            for name, items in value.items()
        )
    if kind == "regionmap":
        return isinstance(value, dict) and all(isinstance(name, str) and isinstance(code, str) for name, code in value.items())
    return False


def load(path: Path | None = None) -> tuple[dict, list[str]]:
    """(settings, problems). `settings` always holds every key."""
    defaults = json.loads(DEFAULTS_PATH.read_text(encoding="utf-8"))
    settings = {key: defaults[key] for key in _SCHEMA}
    problems: list[str] = []
    target = Path(path) if path else config_path()
    if target.exists():
        try:
            owner = json.loads(target.read_text(encoding="utf-8"))
            if not isinstance(owner, dict):
                raise ValueError("not an object")
        except (OSError, ValueError) as exc:
            owner = {}
            problems.append(f"discovery config unreadable ({type(exc).__name__}); defaults used")
        for key, value in owner.items():
            if key.startswith("_"):
                continue
            if key not in _SCHEMA:
                problems.append(f"discovery config: unknown key {key[:40]!r} ignored")
            elif _valid(key, value):
                settings[key] = value
            else:
                problems.append(f"discovery config: {key} has an invalid value; the default is used")
    if settings["maxWindowHours"] < settings["defaultWindowHours"]:
        settings["maxWindowHours"] = settings["defaultWindowHours"]
    return settings, problems
