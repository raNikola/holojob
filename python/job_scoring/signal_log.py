"""User signals (owner brief 2026-12-02): what the owner did with an ad, as one line per event, for a later read-only report. Nothing here changes a rank.

    data/analytics/user-signals.jsonl   one JSON object per line:
        { "v": 1, "at", "type": "applied" | "saved" | "rejected" | "undo", "undoes"?, "jobId", "company", "title", "provider", "site", "region", "country", "fit", "fitAt" }

Only transitions INTO Saved or Rejected and a created application are events. Keep is a protection, not a signal, and is never recorded. Setting an ad back to
"new" after Saved or Rejected records an `undo` event: the same fields as an original event (filled from the stores at that moment) plus `undoes`, the label it
takes back. Nothing is rewritten: the original line stays, and `cancel_undone` pairs each undo with the latest earlier, still-standing event of the same ad and
label, so a reader counts neither of them. The one-off import of a browser's statuses records nothing (it is a move of old state, not a new act). The server fills the ad's company, title, source, region and fit from its own stores at the moment of the event; the browser sends only an id.
`fit` is the newest stored job-ops answer for the ad (data/cache/jobops-fit.json), `fitAt` when it was given: the number the owner could have seen. No model call.

Private: data/analytics is a private folder (700), the file is 600, and nothing in it is sent anywhere (it is not in any payload of .claude/rules/privacy-inventory.md).
Standard library plus the sibling helpers loaded by path; called by scripts/signal-log.js (CLI `record`) with the root and the events on stdin.
"""

from __future__ import annotations

import fcntl
import importlib.util
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

_HERE = Path(__file__).resolve().parent
ROOT = _HERE.parents[1]
LABELS = ("applied", "saved", "rejected")
TYPES = (*LABELS, "undo")
VERSION = 1


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"_signal_{name}", _HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_atomic = _load("atomic_write")
_regional = _load("regional_rules")


def signals_path(root: Path) -> Path:
    return Path(root) / "data" / "analytics" / "user-signals.jsonl"


def _read_json(path: Path):
    import sys as _sys  # noqa: PLC0415
    _here = str(Path(__file__).resolve().parent)
    if _here not in _sys.path:
        _sys.path.append(_here)
    import scored_store  # noqa: PLC0415  (the master document when the store is in the database)
    try:
        return scored_store.read(path)
    except (OSError, ValueError):
        return None


def _ads(root: Path, job_ids: set[str]) -> dict[str, dict]:
    """{jobId: the ad's public fields} from the ledger, else the manual jobs. The ledger is read once per call."""
    found: dict[str, dict] = {}
    ledger = _ledger_or_none(Path(root) / "data" / "jobs" / "job_history.json")
    for job_id in job_ids:
        job = (((ledger or {}).get("jobs") or {}).get(job_id) or {}).get("job")
        if isinstance(job, dict):
            found[job_id] = job
    missing = job_ids - found.keys()
    if missing:
        manual = _read_json(Path(root) / "data" / "jobs" / "manual_jobs.json")
        rows = manual.get("jobs") if isinstance(manual, dict) else manual
        for row in rows if isinstance(rows, list) else []:
            if isinstance(row, dict) and row.get("jobId") in missing:
                found[row["jobId"]] = row
    return found


def _fits(root: Path, job_ids: set[str]) -> dict[str, tuple[int, str | None]]:
    """{jobId: (score, at)} the newest stored job-ops answer of each ad."""
    jobops_path = Path(root) / "data" / "cache" / "jobops-fit.json"
    import sys as _sys  # noqa: PLC0415
    _here = str(Path(__file__).resolve().parent)
    if _here not in _sys.path:
        _sys.path.append(_here)
    import paid_journal  # noqa: PLC0415 - the answers come from the database when that store is master (stage 5)
    store = {"entries": paid_journal.overlay(jobops_path, {})} if paid_journal.master_flag(jobops_path) else _read_json(jobops_path)
    entries = store.get("entries", store) if isinstance(store, dict) else {}
    best: dict[str, dict] = {}
    for entry in entries.values() if isinstance(entries, dict) else []:
        if isinstance(entry, dict) and entry.get("jobId") in job_ids and isinstance(entry.get("score"), int):
            if entry["jobId"] not in best or str(entry.get("at") or "") > str(best[entry["jobId"]].get("at") or ""):
                best[entry["jobId"]] = entry
    return {job_id: (entry["score"], entry.get("at")) for job_id, entry in best.items()}


def _clip(value, limit: int = 200) -> str | None:
    text = " ".join(str(value or "").split())[:limit]
    return text or None


def build(event: dict, ad: dict | None, fit: tuple[int, str | None] | None, rules: dict, at: str) -> dict:
    countries = _regional.job_countries(ad) if ad else []
    country = countries[0] if countries else None
    return {
        "v": VERSION, "at": at, "type": event["type"], **({"undoes": event["undoes"]} if event["type"] == "undo" else {}), "jobId": event["jobId"],
        "company": _clip((ad or {}).get("company")), "title": _clip((ad or {}).get("title")),
        "provider": _clip((ad or {}).get("provider"), 40), "site": _clip((ad or {}).get("site"), 40),
        "region": _regional.region_of(country, rules) if country else "unknown", "country": country,
        "fit": fit[0] if fit else None, "fitAt": fit[1] if fit else None,
    }


def record(root: Path, events: list, now: str | None = None) -> dict:
    """Append one line per valid event. Returns {"written", "skipped"}. Never raises for a bad event: it is skipped and counted."""
    clean = [e for e in events if isinstance(e, dict) and e.get("type") in TYPES and isinstance(e.get("jobId"), str) and 0 < len(e["jobId"]) <= 64
             and (e["type"] != "undo" or e.get("undoes") in LABELS)]
    if not clean:
        return {"written": 0, "skipped": len(events)}
    ids = {e["jobId"] for e in clean}
    ads, fits = _ads(root, ids), _fits(root, ids)
    own = Path(root) / "data" / "config" / "regional-rules.json"
    rules = _regional.load_rules(None if os.environ.get("HOLOJOB_REGIONAL_RULES") else own)[0]  # the given root's own file, never another root's
    stamp = now or datetime.now(timezone.utc).isoformat(timespec="seconds")
    lines = "".join(json.dumps(build(e, ads.get(e["jobId"]), fits.get(e["jobId"]), rules, e.get("at") or stamp), ensure_ascii=False) + "\n" for e in clean)
    path = signals_path(root)
    _atomic.make_private_dirs(path.parent)
    with open(path, "a", encoding="utf-8", opener=lambda name, flags: os.open(name, flags, _atomic.PRIVATE_FILE_MODE)) as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            handle.write(lines)
            handle.flush()
            os.fsync(handle.fileno())
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)
    return {"written": len(clean), "skipped": len(events) - len(clean)}


def read_events(path: Path) -> list[dict]:
    """Every well-formed line of the file; a damaged line is skipped. A missing file is an empty list."""
    out: list[dict] = []
    try:
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and event.get("type") in TYPES:
                out.append(event)
    except OSError:
        pass
    return out


def cancel_undone(events: list[dict]) -> tuple[list[dict], int, int]:
    """(standing events, cancelled pairs, undos with nothing to cancel). Events are in file order. An undo takes back the latest earlier standing event
    of the same ad and label; neither of the pair is counted. An undo with no such event (the original predates the log) is counted apart and changes nothing."""
    standing: list[dict] = []
    cancelled = orphans = 0
    for event in events:
        if event.get("type") != "undo":
            standing.append(event)
            continue
        for i in range(len(standing) - 1, -1, -1):
            if standing[i].get("jobId") == event.get("jobId") and standing[i].get("type") == event.get("undoes"):
                del standing[i]
                cancelled += 1
                break
        else:
            orphans += 1
    return standing, cancelled, orphans


def main(argv: list[str]) -> int:
    """`record --root DIR`, events as {"events": [{type, jobId, undoes?, at?}]} on stdin; prints one JSON object. Exit 0 always: a signal is never worth a failure."""
    root = Path(argv[argv.index("--root") + 1]) if "--root" in argv else ROOT
    try:
        body = json.loads(sys.stdin.read() or "{}")
        print(json.dumps(record(root, body.get("events") or [])))
    except Exception as exc:  # noqa: BLE001 - the caller ignores the answer; the class name is enough
        print(json.dumps({"written": 0, "error": type(exc).__name__}))
    return 0


def _ledger_document(path):
    """The job history ledger as a reader of the file saw it, but from the database when that store is master there (stage 3): same errors for a missing or damaged file, and a database trouble is raised, never read as "no ledger"."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)


def _ledger_or_none(path):
    try:
        return _ledger_document(path)
    except (OSError, ValueError):
        return None


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
