"""Source health of the company boards (owner brief 2026-12-10; benchmark ApplyPack `src/fetchers/source-health.ts`, ADR 0019).

One record per board, keyed `<platform>:<slug>`, in `data/jobs/board_health.json` (600). It is a health ledger, not a second registry: which boards
exist is still decided by `companies/*.json`, `harvested_boards.json` and the watchlist; this file only remembers how each one answered.

    { "version": 1, "updatedAt": "...", "boards": { "ashby:acme": {
        "platform", "slug", "firstSeenAt",
        "lastCheckedAt",     # the last attempt, a failed one too
        "lastReachableAt",   # the last time the board answered with a postings list (the "last successful check")
        "lastPostingsAt",    # the last time that list held at least one posting
        "status",            # the last attempt: ok | slug_gone | auth | rate_limit | server | network | bad_payload | demo | unknown
        "streak",            # consecutive failed attempts (an attempt that answered resets it)
        "postings" } } }

Two states that must never be confused (the brief):
  * **Failed**: the last `FAILED_STREAK` attempts all failed. The board cannot be read.
  * **Quiet**: the board answers, but has held no posting for `QUIET_DAYS` days. Reachable, nothing to read.
`state()` returns one of `unchecked`, `ok`, `quiet`, `failing` (a failure that has not yet repeated) or `failed`.

Differences from ApplyPack, all deliberate:
  * `FAILED_STREAK` is 2, not 3. ApplyPack ticks hourly, so three failures are three hours; Holojob reads a board once per manual Re-scrape (days apart), so
    two failed checks in a row, or a Re-probe after a failed read, already span days. One failed check is "failing", shown but not "Failed".
  * An attempt on a board that answered with the same list as before cannot be told apart (no ETag layer here), so `lastPostingsAt` moves on every attempt that finds postings.
  * A board the Re-scrape did not read (muted company, source switched off, run stopped) is not recorded at all: no attempt, no change.

Writers: `run_discovery` (after each source: `record_outcome`), the watchlist Re-probe and Look up (`record_probe`). Written under a lock, atomically, mode 600. Nothing
here makes a model call; `record_*` never raises into a run (a health file that cannot be written is logged and skipped).
"""

from __future__ import annotations

import fcntl
import importlib.util
import json
import logging
import os
import re
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
logger = logging.getLogger(__name__)

_spec = importlib.util.spec_from_file_location("_board_health_atomic", ROOT / "python" / "job_scoring" / "atomic_write.py")
_atomic = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_atomic)

VERSION = 1
QUIET_DAYS = 14  # ApplyPack SILENT_DAYS, kept: "reachable, no postings for 14 days" is the owner's definition
FAILED_STREAK = 2
HEALTHY = ("ok",)
STATUS_WORDS = ("ok", "slug_gone", "auth", "rate_limit", "server", "network", "bad_payload", "demo", "unknown")
STATES = ("unchecked", "ok", "quiet", "failing", "failed")


def path() -> Path:
    explicit = os.environ.get("HOLOJOB_BOARD_HEALTH")
    return Path(explicit) if explicit else ROOT / "data" / "jobs" / "board_health.json"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _parse(value) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def board_key(platform: str, slug: str) -> str:
    return f"{platform}:{str(slug).lower()}"


def empty() -> dict:
    return {"version": VERSION, "updatedAt": None, "boards": {}}


def read() -> dict:
    """The file's boards; a missing, unreadable or foreign file is an empty ledger (health is advice, never a gate)."""
    try:
        data = json.loads(path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return empty()
    if not (isinstance(data, dict) and isinstance(data.get("boards"), dict) and data.get("version") == VERSION):
        return empty()
    return {**empty(), **data, "boards": {k: v for k, v in data["boards"].items() if isinstance(v, dict)}}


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


# --- classifying ----------------------------------------------------------------------------------------------------------------------------------

_HTTP = re.compile(r"HTTP (\d{3})")


def status_from_reason(reason: str | None) -> str:
    """A status word from `base_provider.failure_reason` text ("board_not_found (HTTP 404)", "request_timeout (ReadTimeout)", ...). The codes are fixed words, so this is
    a lookup, not a guess: an exception is never re-classified here."""
    text = str(reason or "")
    http = _HTTP.search(text)
    if http:
        code = int(http.group(1))
        if code in (404, 410):
            return "slug_gone"
        if code in (401, 403):
            return "auth"
        if code == 429:
            return "rate_limit"
        if code >= 500:
            return "server"
        return "unknown"
    if text.startswith("board_not_found"):
        return "slug_gone"
    if text.startswith(("request_timeout", "connection_failed")):
        return "network"
    if text.startswith("bad_answer"):
        return "bad_payload"
    return "unknown"


# --- writing --------------------------------------------------------------------------------------------------------------------------------------

def _apply(boards: dict, platform: str, slug: str, status: str, postings: int | None, at: str) -> None:
    key = board_key(platform, slug)
    row = boards.get(key) or {"platform": platform, "slug": slug, "firstSeenAt": at, "lastReachableAt": None, "lastPostingsAt": None, "streak": 0, "postings": None}
    row.update(lastCheckedAt=at, status=status if status in STATUS_WORDS else "unknown")
    if row["status"] in HEALTHY:
        row.update(streak=0, lastReachableAt=at, postings=int(postings or 0))
        if postings:
            row["lastPostingsAt"] = at
    else:
        row["streak"] = int(row.get("streak") or 0) + 1
    boards[key] = row


def record_probe(platform: str, slug: str, status: str, postings: int | None = None, at: str | None = None) -> None:
    """One attempt on one board (Re-probe, Look up). Never raises."""
    record_many([(platform, slug, status, postings)], at=at)


def record_many(attempts, at: str | None = None) -> None:
    """[(platform, slug, status, postings)] in one locked write. Never raises."""
    attempts = list(attempts)
    if not attempts:
        return
    at = at or now_iso()
    try:
        with _locked():
            data = read()
            for platform, slug, status, postings in attempts:
                _apply(data["boards"], platform, slug, status, postings, at)
            data["updatedAt"] = at
            _atomic.write_private_text(path(), json.dumps(data, indent=1, sort_keys=True, ensure_ascii=False) + "\n")
    except Exception as exc:  # health is advice: a run is never stopped by it
        logger.warning("board health not written: %s", exc.__class__.__name__)


def record_outcome(platform: str, outcome, at: str | None = None) -> int:
    """The boards one provider read in one run, from its `ProviderOutcome`: a board that was read (`boards_read` with a class `ok`, `confirmed_empty` or `incomplete`) and a board
    that failed (`boards_read` row `failure`, else `boards_failed` with the run's error text). Returns how many boards were recorded. A skipped source records nothing."""
    if getattr(outcome, "status", None) == "skipped":
        return 0
    attempts = []
    failed = set()
    for row in getattr(outcome, "boards_read", None) or []:
        slug = str(row.get("board") or "")
        if not slug:
            continue
        if row.get("readClass") == "failed":
            failed.add(slug)
            attempts.append((platform, slug, status_from_reason(row.get("failure")), None))
        else:
            attempts.append((platform, slug, "ok", int(row.get("postings") or 0)))
    for slug in getattr(outcome, "boards_failed", None) or []:  # a provider that listed failures without per-board rows
        if slug not in failed and not any(a[1] == slug for a in attempts):
            attempts.append((platform, str(slug), status_from_reason(_error_for(outcome, slug)), None))
    record_many(attempts, at=at)
    return len(attempts)


def _error_for(outcome, slug: str) -> str:
    for part in str(getattr(outcome, "error", "") or "").split("; "):
        if part.startswith(f"{slug}: "):
            return part[len(slug) + 2:]
    return ""


# --- reading --------------------------------------------------------------------------------------------------------------------------------------

def state(row: dict | None, now: datetime | None = None) -> str:
    """unchecked | ok | quiet | failing | failed for one board's record."""
    if not row or not row.get("lastCheckedAt"):
        return "unchecked"
    streak = int(row.get("streak") or 0)
    if streak >= FAILED_STREAK:
        return "failed"
    if streak >= 1:
        return "failing"
    now = now or datetime.now(timezone.utc)
    if int(row.get("postings") or 0) > 0:
        return "ok"
    since = _parse(row.get("lastPostingsAt")) or _parse(row.get("firstSeenAt"))
    return "quiet" if since is not None and (now - since).days >= QUIET_DAYS else "ok"


def describe(platform: str, slug: str, data: dict | None = None, now: datetime | None = None) -> dict:
    row = (data if data is not None else read())["boards"].get(board_key(platform, slug))
    return {
        "state": state(row, now),
        "status": (row or {}).get("status"),
        "lastCheckedAt": (row or {}).get("lastCheckedAt"),
        "lastReachableAt": (row or {}).get("lastReachableAt"),
        "lastPostingsAt": (row or {}).get("lastPostingsAt"),
        "postings": (row or {}).get("postings"),
        "streak": int((row or {}).get("streak") or 0),
    }


def company_state(board_states: list[str]) -> str:
    """One state for a company that holds several boards: `ok` when any board has postings, `failed` only when every board failed,
    `quiet` when the boards that answer are all quiet, `failing` when a failure has not repeated yet, `unchecked` with no board checked."""
    states = [s for s in board_states if s != "unchecked"]
    if not states:
        return "unchecked"
    if "ok" in states:
        return "ok"
    if all(s == "failed" for s in states):
        return "failed"
    if "failing" in states or "failed" in states:
        return "failing"
    return "quiet"
