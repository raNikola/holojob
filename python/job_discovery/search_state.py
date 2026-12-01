"""When each search last read everything it should have: the base of the search window.

`data/jobs/search_state.json`: {"version": 1, "providers": {"jobspy": {"<term>|<location>": {"completeAt": "<ISO>"}}}}.
`completeAt` is the moment the search STARTED, on a run that was imported: ads posted before it were in what it read.
The next window is the time since then plus the overlap from the discovery config; a search with no entry gets the
default window. A search that hit the results cap, was rate limited, or failed is never recorded, so its next window
still reaches back to the last time it really was complete.

Written only after an import that was not cancelled (run_discovery), so a run that saved nothing moves nothing.
"""

from __future__ import annotations

import importlib.util
import json
import math
from datetime import datetime, timezone
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("_search_state_atomic", _HERE.parent / "job_scoring" / "atomic_write.py")
_atomic = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_atomic)

VERSION = 1
FILE_NAME = "search_state.json"


def state_path(root: Path) -> Path:
    return Path(root) / "data" / "jobs" / FILE_NAME


def search_key(term: str, location: str) -> str:
    return f"{(term or '').strip().lower()}|{(location or '').strip().lower()}"


def load(root: Path) -> dict:
    """The state, or an empty one when the file is missing or damaged (then every search gets the default window)."""
    try:
        data = json.loads(state_path(root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"version": VERSION, "providers": {}}
    if not isinstance(data, dict) or not isinstance(data.get("providers"), dict):
        return {"version": VERSION, "providers": {}}
    return data


def _parse(moment: str | None) -> datetime | None:
    try:
        value = datetime.fromisoformat(str(moment))
    except (TypeError, ValueError):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def window_hours(state: dict, provider: str, key: str, now: datetime, settings: dict) -> tuple[int, str]:
    """(hours, basis) for one search. basis: "default" (no earlier complete run) or "since_last" (time since it + overlap)."""
    entry = (state.get("providers", {}).get(provider) or {}).get(key)
    last = _parse(entry.get("completeAt")) if isinstance(entry, dict) else None
    default = int(settings["defaultWindowHours"])
    if last is None or last > now:
        return default, "default"
    hours = (now - last).total_seconds() / 3600 + float(settings["windowOverlapHours"])
    return max(1, min(int(settings["maxWindowHours"]), math.ceil(hours))), "since_last"


def record(root: Path, provider: str, completed: dict[str, str]) -> None:
    """Remember `completed` ({search key: start moment}) for `provider`. An older moment never replaces a newer one."""
    if not completed:
        return
    state = load(root)
    mine = state["providers"].setdefault(provider, {})
    for key, moment in completed.items():
        new, old = _parse(moment), _parse((mine.get(key) or {}).get("completeAt"))
        if new is not None and (old is None or new > old):
            mine[key] = {"completeAt": new.isoformat()}
    state["version"] = VERSION
    _atomic.write_private_text(state_path(root), json.dumps(state, indent=1, sort_keys=True))
