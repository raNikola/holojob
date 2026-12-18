"""data/jobs/filtered_ads.json: every ad a source returned and a filter dropped, kept after its staging run is pruned (slice S5e1).

One record per jobId, updated in place, so the file grows with the number of different ads and not with the number of runs. It is
a separate file on purpose: every reader of the ledger assumes an entry holds a full ad, and these have no description (the
staging reader refuses a discard line that has one, and only the fields in `_SHOWN` are copied).

Independent of the ledger's generation. The real import writes it after the ledger and before the run's `imported.json`, so a stop
anywhere leaves it behind or ahead of the marker and a repeat fixes that: `appliedRuns` holds the id of every run already counted,
so A, B, A counts A once. `lastRunId` alone could not say that. A run with its id in the list changes no counter. The list only
grows, by an id a run, so a run folder restored from a copy still counts once.

Nothing here removes a record. An ad the ledger also holds keeps its record, marked `inLedger`: readers show it once, from the ledger.

Time is the run's own (`importer.import_time`), not the clock, so a run gives the same record whenever it is applied, and a run
older than what a record has seen can only move `firstSeen` back, never `lastSeen`.
"""

from __future__ import annotations

import importlib.util
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import staging

_company_spec = importlib.util.spec_from_file_location(
    "_filtered_company_key", Path(__file__).resolve().parents[1] / "job_scoring" / "company_key.py")
_company_module = importlib.util.module_from_spec(_company_spec)
_company_spec.loader.exec_module(_company_module)
company_key = _company_module.company_key

VERSION = 1
FILE_NAME = "filtered_ads.json"
_SHOWN = ("source", "title", "company", "location", "url", "externalId", "reason")


class FilteredAdsError(Exception):
    """The file is there but cannot be used. It is never overwritten then: nothing here can tell what it held."""


def file_path(root: Path) -> Path:
    return staging.jobs_dir(Path(root)) / FILE_NAME


def empty() -> dict:
    return {"version": VERSION, "appliedRuns": [], "ads": {}}


def _master(root: Path):
    """The data folder when this store is master in the database (flag `sqlite`), else None. Imports the storage package lazily: this module is loaded by
    file path in places where python/ is not on sys.path."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    data_dir = Path(root) / "data"
    return (data_dir, master) if master.is_master(data_dir, "filtered_ads") else None


def _checked(store, label: str) -> dict:
    if not (isinstance(store, dict) and store.get("version") == VERSION
            and isinstance(store.get("appliedRuns"), list) and isinstance(store.get("ads"), dict)):
        raise FilteredAdsError(f"{label} is not a version {VERSION} store")
    return store


def load(root: Path) -> dict:
    """The store, or an empty one when there is none yet. Raises FilteredAdsError when it cannot be used. When the store is master in the database
    (flag `sqlite`) it comes from there and nothing falls back to the frozen file: a database that cannot be read raises."""
    master = _master(root)
    if master:
        doc = master[1].read(master[0], "filtered_ads")
        return empty() if not doc.get("ads") and "version" not in doc else _checked(doc, "the stored filtered ads")
    path = file_path(root)
    try:
        store = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return empty()
    except (OSError, ValueError) as exc:
        raise FilteredAdsError(f"{path.name} cannot be read: {type(exc).__name__}") from exc
    return _checked(store, path.name)


def _bytes(store: dict) -> str:
    # ASCII: an odd character in an ad's title can then never stop the write, and with it the pruning of the run.
    return json.dumps(store, indent=1) + "\n"


def save(root: Path, store: dict) -> bool:
    """Atomic. A store with nothing new is not written, so a repeat leaves the file and its time alone. True when written. In master mode one database
    transaction replaces the store (and bumps its revision); the frozen file is never touched."""
    master = _master(root)
    if master:
        return master[1].write(master[0], "filtered_ads", store)
    path = file_path(root)
    text = _bytes(store)
    try:
        if path.read_text(encoding="utf-8") == text:
            return False
    except FileNotFoundError:
        pass
    staging._atomic.write_private_text(path, text)
    return True


def _when(value) -> datetime | None:
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _shown(record: dict) -> dict:
    """The fields a record keeps, plus its `companyKey` (package 3; a record written before it has none: readers use `company_key.key_of`)."""
    return {**{name: record.get(name) for name in _SHOWN}, "companyKey": company_key(record.get("company"))}


PARTIAL_KEPT = 200


def apply_run(store: dict, run_id: str, moment: str, search_key: str, records: list[dict], *, partial: bool = False) -> dict:
    """Count one run's discard lines into `store`. Pure apart from `store`; a run already counted changes nothing.

    `partial` (a cancelled run, S6): the same counting, remembered under `partialRuns` instead of `appliedRuns`, so the run is never
    presented as one of the complete runs `appliedRuns` lists, and counting it twice is still impossible."""
    stats = {"alreadyApplied": False, "lines": len(records), "noId": 0, "ads": 0, "new": 0, "moved": 0, "older": 0}
    memory = store.setdefault("partialRuns", []) if partial else store["appliedRuns"]
    if run_id in memory:
        stats["alreadyApplied"] = True
        return stats
    at = _when(moment)
    if at is None:
        raise ValueError(f"run {run_id} has no usable time")
    ads = store["ads"]
    seen: set[str] = set()
    for record in records:
        job_id = record.get("jobId")
        if not isinstance(job_id, str) or not job_id:
            stats["noId"] += 1
            continue
        if job_id in seen:  # one ad under several searches: one sighting, the first line's reason
            continue
        seen.add(job_id)
        ad = ads.get(job_id)
        if ad is None:
            ads[job_id] = {**_shown(record), "firstSeen": moment, "lastSeen": moment, "lastRunId": run_id, "timesSeen": 1,
                           "searchKey": search_key, "inLedger": False}
            stats["new"] += 1
            continue
        ad["timesSeen"] += 1
        if at < _when(ad["firstSeen"]):
            ad["firstSeen"] = moment
        if at > _when(ad["lastSeen"]):
            ad.update(_shown(record), lastSeen=moment, lastRunId=run_id, searchKey=search_key)
            stats["moved"] += 1
        else:
            stats["older"] += 1
    stats["ads"] = len(seen)
    memory.append(run_id)
    if partial:
        del memory[:-PARTIAL_KEPT]
    return stats


def mark_ledger(store: dict, ledger_ids) -> int:
    """`inLedger` on every record, from the ledger as it stands. Returns how many are in it."""
    held = 0
    for job_id, ad in store["ads"].items():
        ad["inLedger"] = job_id in ledger_ids
        held += ad["inLedger"]
    return held


def _discards_of(run: staging.RunStage) -> list[dict]:
    """The run's whole, valid discard lines. A file that is there but cannot be read is an error, not a run that dropped nothing."""
    path = run.dir / staging.DISCARDS
    try:
        with open(path, "rb"):
            pass
    except FileNotFoundError:
        return []
    return run.discards.records if run.discards else []


def record_run(root: Path, run: staging.RunStage, moment: str, ledger_ids, *, partial: bool = False) -> dict:
    """The import's write: this run's dropped ads, and the ledger marks as they now are. Raises when it could not be written."""
    store = load(root)
    stats = apply_run(store, run.run_id, moment, (run.manifest or {}).get("searchKey") or "", _discards_of(run), partial=partial)
    mark_ledger(store, ledger_ids)
    stats["written"] = save(root, store)
    return stats


def unrecorded(root: Path) -> set[str]:
    """Staged runs whose dropped ads are not in the file. Pruning one would lose them, so `staging.prune` leaves these alone.

    A store that cannot be read says nothing was recorded. A run with no discards file has nothing to lose.
    """
    try:
        applied = set(load(root)["appliedRuns"])
    except FilteredAdsError:
        applied = set()
    base = staging.staging_dir(Path(root))
    try:
        partial = set(load(root).get("partialRuns") or [])
    except FilteredAdsError:
        partial = set()
    waiting = set()
    for run_id in staging.list_runs(root):
        if not (base / run_id / staging.DISCARDS).is_file():
            continue
        if (staging.imported_info(root, run_id) or {}).get("nothing"):
            continue  # a run that got no usable source imported nothing (S8b): its dropped ads are not counted
        if (base / run_id / staging.CANCELLED).exists():
            # A cancelled run is saved once, under `partialRuns`, and only when it saved ads. One that saved none (or was never imported) is not waiting.
            saved = (staging.imported_info(root, run_id) or {}).get("saved") or 0
            if saved and run_id not in partial:
                waiting.add(run_id)
        elif run_id not in applied:
            waiting.add(run_id)
    return waiting


def _ledger_ids(root: Path) -> set[str]:
    """Read only. Unlike job_history.load this never sets a bad ledger aside: a backfill must not touch it."""
    path = staging.jobs_dir(Path(root)) / "job_history.json"
    try:
        ledger = _ledger_document(path)
    except FileNotFoundError:
        return set()
    except (OSError, ValueError) as exc:
        raise FilteredAdsError(f"the ledger cannot be read: {type(exc).__name__}") from exc
    jobs = ledger.get("jobs") if isinstance(ledger, dict) else None
    if not isinstance(jobs, dict):
        raise FilteredAdsError("the ledger holds no jobs")
    return set(jobs)


def backfill(root: Path, time_of, *, dry_run: bool = False) -> dict:
    """Count every staged run's dropped ads, oldest first, imported or not. Writes this one file and nothing else; never imports,
    scores or marks a run. A second pass changes nothing. Counts only in the answer. `time_of(run)` gives a run's time."""
    root = Path(root)
    try:
        store = load(root)
        ledger_ids = _ledger_ids(root)
    except sqlite3.Error as exc:
        raise FilteredAdsError(f"the database cannot be read: {type(exc).__name__}") from exc
    before = set(store["ads"])
    report = {"dryRun": dry_run, "runs": [], "applied": 0, "alreadyApplied": 0, "noDiscards": 0, "noTime": 0}
    base = staging.staging_dir(root)
    for run_id in reversed(staging.list_runs(root)):
        run = staging.read_run(root, run_id)
        if run is None:
            continue
        line = {"runId": run_id, "imported": staging.is_imported(root, run_id)}
        report["runs"].append(line)
        cancelled = run.cancelled is not None
        if (staging.imported_info(root, run_id) or {}).get("nothing"):
            line["state"] = "run with no usable source: nothing was imported, not counted"
            report["noUsableSource"] = report.get("noUsableSource", 0) + 1
            continue
        if cancelled and not (staging.imported_info(root, run_id) or {}).get("saved"):
            line["state"] = "cancelled run that saved nothing: not counted"
            report["cancelled"] = report.get("cancelled", 0) + 1
            continue
        if not (base / run_id / staging.DISCARDS).is_file():
            report["noDiscards"] += 1
            line["state"] = "no discards file"
            continue
        moment = time_of(run)
        if _when(moment) is None:
            report["noTime"] += 1
            line["state"] = "no usable time"
            continue
        discards = run.discards
        stats = apply_run(store, run_id, moment, (run.manifest or {}).get("searchKey") or "", _discards_of(run), partial=cancelled)
        line.update(stats, state="already counted" if stats["alreadyApplied"] else "counted", at=moment,
                    torn=bool(discards and discards.torn), unreadable=discards.unreadable_lines if discards else 0,
                    rejected=discards.rejected if discards else 0)
        report["alreadyApplied" if stats["alreadyApplied"] else "applied"] += 1
    in_ledger = mark_ledger(store, ledger_ids)
    by_source: dict[str, int] = {}
    for ad in store["ads"].values():
        by_source[str(ad.get("source"))] = by_source.get(str(ad.get("source")), 0) + 1
    report.update(ads=len(store["ads"]), newAds=len(store["ads"].keys() - before), inLedger=in_ledger, bySource=dict(sorted(by_source.items())),
                  appliedRuns=len(store["appliedRuns"]), bytes=len(_bytes(store).encode("utf-8")), written=False)
    if not dry_run:
        report["written"] = save(root, store)
    return report


def _ledger_document(path):
    """The ledger as the file holds it, or the database's document when the history is master there (stage 3)."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)
