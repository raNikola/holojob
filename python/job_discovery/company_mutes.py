"""Muted companies (owner brief 2026-12-10, phase 3; benchmark ApplyPack ADR 0056, `src/employer.ts`, `src/employer-store.ts`).

    data/config/company-mutes.json  { "version": 1, "updatedAt": "...", "muted": { "<companyKey>": { "name", "mutedAt" } } }

A mute is a standing instruction about a company, not a status of any ad: **no ad's status ever changes**, and Unmute restores everything because nothing was removed.
  * Paid steps: a muted company's ads are left out of every paid step of Re-scrape (`excluded_ids`, read by `run_budget.in_group`), so new ads of a muted company are turned
    away before any paid step. They are still discovered, filtered and kept in the ledger, so Unmute really restores them.
  * Screens: the Active list (and so Recommended, the counts and the reading walk, which all read it) hides them (`composeJobList` `mutedKeys`); History / All still lists them,
    marked `mutedCompany`.
  * **Protected ads are never muted away:** an ad that is Applied, Saved or Kept, and a hand-entered ad, stays visible and stays in the paid steps' first pass.
The key is the STRICT `employer_key` (ApplyPack `employerKey`, ADR 0056): accents, case, "&", punctuation, a leading "the" and a closed list of trailing legal forms are folded, nothing else, so "Acme Group", "Acme Labs" and "Acme Technologies" stay other companies than "Acme". It is not `company_key` (the lenient key the ledger and the watchlist use). A mute never changes the watchlist. A name that says no company (an aggregator's placeholder such as "Unknown") cannot be muted: it would mute a
whole feed (ApplyPack `hiringKey` leaves it unkeyed for the same reason). Written atomically, under a lock, mode 600; the API reaches it through the CLI (scripts/mutes-handler.js).
"""

from __future__ import annotations

import fcntl
import importlib.util
import json
import os
import sys
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"_mutes_{name}", ROOT / "python" / "job_scoring" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_atomic = _load("atomic_write")
employer_key = _load("employer_key").employer_key

VERSION = 1
MAX_MUTED = 500
MAX_NAME = 120
# What the providers write when a feed names no employer (`remoteok`, `wwr`: "Unknown"; `yc`: "YC Startup"). Not companies: never muted, never matched.
PLACEHOLDERS = frozenset({"unknown", "yc startup", "unspecified", "not named", "n a", "none", "confidential", "anonymous"})


class MutesError(RuntimeError):
    """The file exists but cannot be used. It is left as it is."""


def path() -> Path:
    explicit = os.environ.get("HOLOJOB_MUTES")
    return Path(explicit) if explicit else ROOT / "data" / "config" / "company-mutes.json"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def empty() -> dict:
    return {"version": VERSION, "updatedAt": None, "muted": {}}


def read() -> dict:
    target = path()
    if not target.exists():
        return empty()
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise MutesError(f"{target.name} is unreadable ({exc.__class__.__name__})") from exc
    if not (isinstance(data, dict) and isinstance(data.get("muted"), dict) and data.get("version") == VERSION):
        raise MutesError(f"{target.name} has an unexpected shape")
    return {**empty(), **data, "muted": _rekeyed(data["muted"])}


def _rekeyed(muted: dict) -> dict:
    """The entries under the strict key, computed from each stored name: a mute stored under the old lenient `company_key` ("acme" for "Acme Group") is moved to the key
    of its own name, so it keeps muting exactly the company it was set on. Two entries that now share a key keep the earlier `mutedAt`. An entry with no name keeps its key."""
    out: dict = {}
    for old_key, item in muted.items():
        if not isinstance(item, dict):
            continue
        key = employer_key(item.get("name")) or old_key
        if key not in out or str(item.get("mutedAt") or "") < str(out[key].get("mutedAt") or ""):
            out[key] = item
    return out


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
    _atomic.write_private_text(path(), json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def is_placeholder(name) -> bool:
    key = employer_key(name)
    return key is None or key in PLACEHOLDERS


def view(data: dict | None = None, error: str | None = None) -> dict:
    data = data or empty()
    rows = [{"key": k, "name": v.get("name"), "mutedAt": v.get("mutedAt")} for k, v in sorted(data["muted"].items(), key=lambda kv: str(kv[1].get("name") or "").lower())]
    return {"muted": rows, "updatedAt": data.get("updatedAt"), "limit": MAX_MUTED, **({"error": error} if error else {})}


def migrate() -> bool:
    """Write the file once under the strict keys when it still holds the old ones. True when it was rewritten. An unreadable file is left as it is."""
    with _locked():
        try:
            data = read()
            stored = json.loads(path().read_text(encoding="utf-8")) if path().exists() else None
        except (MutesError, OSError, ValueError):
            return False
        if stored is None or set(stored.get("muted") or {}) == set(data["muted"]):
            return False
        _write(data)
        return True


def get() -> dict:
    try:
        migrate()
        return {"ok": True, **view(read())}
    except MutesError as exc:
        return {"ok": False, **view(None, f"{exc}; nothing is muted until it is fixed or removed")}


def mute(name) -> dict:
    text = " ".join(str(name or "").split())[:MAX_NAME]
    if not text:
        return {"ok": False, "errors": ["a company name is needed"]}
    if is_placeholder(text):
        return {"ok": False, "errors": ["that is not a company name (an aggregator's placeholder): muting it would hide a whole feed"]}
    key = employer_key(text)
    with _locked():
        try:
            data = read()
        except MutesError as exc:
            return {"ok": False, "errors": [f"{exc}; fix or remove the file, it was left as it is"]}
        if key not in data["muted"]:
            if len(data["muted"]) >= MAX_MUTED:
                return {"ok": False, "errors": [f"at most {MAX_MUTED} companies can be muted"]}
            data["muted"][key] = {"name": text, "mutedAt": now_iso()}
            _write(data)
    return {"ok": True, "key": key, **view(data)}


def unmute(key) -> dict:
    with _locked():
        try:
            data = read()
        except MutesError as exc:
            return {"ok": False, "errors": [f"{exc}; fix or remove the file, it was left as it is"]}
        if key not in data["muted"]:
            return {"ok": False, "errors": ["that company is not muted"]}
        del data["muted"][key]
        _write(data)
    return {"ok": True, **view(data)}


def muted_keys(data: dict | None = None) -> set[str]:
    """The muted company keys. An unreadable file mutes nothing (a mute is advice about hiding and saving, never a reason to lose an ad)."""
    try:
        return set((data if data is not None else read())["muted"])
    except MutesError:
        return set()


def is_muted(company, keys: set[str] | None = None) -> bool:
    keys = muted_keys() if keys is None else keys
    return bool(keys) and not is_placeholder(company) and employer_key(company) in keys


def excluded_ids(ledger_jobs: dict, protected_ids: set[str], keys: set[str] | None = None) -> set[str]:
    """The ids of the ledger's ads that the paid steps leave out: those of a muted company, **less** every protected ad (Applied, Saved, Keep) and every hand-entered
    one, which are never left out. `ledger_jobs` is the ledger's `jobs` ({jobId: entry}); the key is the strict one of the ad's company name."""
    keys = muted_keys() if keys is None else keys
    if not keys:
        return set()
    out = set()
    for job_id, entry in ledger_jobs.items():
        job = entry.get("job") if isinstance(entry, dict) else None
        if not isinstance(job, dict) or job.get("manualEntry") or str(job_id) in protected_ids:
            continue
        if not is_placeholder(job.get("company")) and employer_key(job.get("company")) in keys:  # the strict key, never the ledger's lenient `companyKey`
            out.add(str(job_id))
    return out


def _cli(argv: list[str]) -> int:
    """`get`, `mute` ({name}), `unmute` ({key}): JSON on stdin, one JSON object on stdout."""
    command = argv[0] if argv else ""
    raw = sys.stdin.read() if command != "get" else ""
    try:
        args = json.loads(raw) if raw.strip() else {}
    except ValueError:
        args = None
    if not isinstance(args, dict):
        print(json.dumps({"ok": False, "errors": ["input must be a JSON object"]}))
        return 0
    if command == "get":
        print(json.dumps(get()))
    elif command == "mute":
        print(json.dumps(mute(args.get("name"))))
    elif command == "unmute":
        print(json.dumps(unmute(args.get("key"))))
    else:
        print("usage: company_mutes.py get|mute|unmute  (JSON on stdin)", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
