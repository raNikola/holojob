"""Per-source analytics (owner brief 2026-12-10, phase 4; cleanup owner brief 2026-12-14). Read only, no network, no AI call, nothing written.

One row per source (provider). The period (`days`, None = all time) applies to the columns marked "in period". Every definition is also in docs/DECISIONS.md.

  fetched      Total fetched (in period)   sum of the run records' `read`, runs STARTED in the period: ads parsed before any filter, so the same ad read in two runs counts twice
  passedFilters Passed filters (in period) sum of the run records' `kept` (past the title, role and location filters), same runs
  seen         Distinct postings seen (in period)  ledger ads whose copy that won is from this source and whose `lastSeen` is in the period (seen at least once, counted once)
  ledgerAds    Ledger ads (all time)       every ledger ad whose first (winning) copy came from this source: `provider` of the ledger entry
  newUnique    New unique ads (in period)  ledger ads of this source whose `firstSeen` is in the period
  duplicates   Duplicates (all time)       other-source copies of an ad this source ALSO posted (`alsoPosted[].provider`): ads of this source that lost to another copy
  fit          Fit {line} or more (now)    ledger ads of the source with a stored JobOps score >= the CURRENT minFitScore (the old "Recommended" of this screen)
  inWindow     In the Recommended window (now)  ledger ads of the source that are in the Jobs list's Recommended window right now: the ids the list route's own window gives
               (`recommended_window`, one definition with the Matching walk); Saved and Keep ads are not in it (they take no place). None when the list could not be read
  boards       Boards scanned (in period)  board sources only (ATS platforms): distinct boards named in the run records' import proof of runs started in the period; None for other sources
  saved / rejected / applied               the owner's CURRENT status on the source's ledger ads (job-state.json); applied = non-voided application (ids handed in by Node)

What the ledger and the run records CANNOT give (reported as `limits`, never guessed): see LIMITS.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for sub in ("job_discovery", "llm"):
    if str(ROOT / "python" / sub) not in sys.path:
        sys.path.insert(0, str(ROOT / "python" / sub))

import run_log  # noqa: E402

COLUMNS = ("fetched", "passedFilters", "seen", "ledgerAds", "newUnique", "duplicates", "fit", "inWindow", "boards", "saved", "rejected", "applied")
BOARD_SOURCES = frozenset({"greenhouse", "lever", "ashby", "recruitee", "breezy", "bamboohr", "pinpoint", "personio", "teamtailor"})  # the ATS platforms: a source that reads boards
LIMITS = [
    "Total fetched, Passed filters and Boards scanned come from the run records still on disk (older ones are pruned), so they cover only those runs; Boards scanned also needs the run's import proof, which a partly read source does not carry. The ledger columns cover the whole ledger.",
    "Distinct postings seen and New unique ads count an ad under the source whose copy won; an ad merged into another source's copy is not counted under this one (it shows there only as a duplicate).",
    "Duplicates counts a source's ads that merged into another source's copy, over the whole ledger (the ledger gives no date for a merge).",
    "Fit and In the Recommended window are as of now: the stored JobOps score against the current minFitScore, and the list's window as it stands, not the state when the ad was found. Ads without a stored JobOps answer are not counted in Fit.",
    "Saved, Rejected and Applied are the current state of the ads, not a history of past actions (an ad un-saved since is not counted).",
]


def _json(path: Path):
    import sys  # noqa: PLC0415
    folder = str(Path(__file__).resolve().parents[1] / "job_scoring")
    if folder not in sys.path:
        sys.path.append(folder)
    import scored_store  # noqa: PLC0415  (the master document when the store is in the database)
    try:
        return scored_store.read(path)
    except (OSError, ValueError):
        return None


def _when(value) -> datetime | None:
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _runs(root: Path, since: datetime | None) -> tuple[dict[str, dict], dict[str, set]]:
    """({source: {fetched, passedFilters, runs}}, {source: {board, ...}}) over the run records started at or after `since` (None: all of them)."""
    folder = root / "data" / "analytics" / "runs"
    totals: dict[str, dict] = {}
    boards: dict[str, set] = {}
    if not folder.is_dir():
        return totals, boards
    for path in sorted(folder.iterdir()):
        if not run_log.is_record_name(path.name):
            continue
        record = _json(path)
        if not isinstance(record, dict):
            continue
        started = _when(record.get("startedAt"))
        if since is not None and (started is None or started < since):
            continue
        for source in record.get("sources") or []:
            if source.get("status") in ("skipped", "failed") and not source.get("read"):
                continue
            row = totals.setdefault(str(source.get("name")), {"fetched": 0, "passedFilters": 0, "runs": 0})
            row["fetched"] += int(source.get("read") or 0)
            row["passedFilters"] += int(source.get("kept") or 0)
            row["runs"] += 1
        for source in (record.get("import") or {}).get("sources") or []:
            for board in ((source.get("proof") or {}).get("boards") or []):
                if isinstance(board, dict) and board.get("board"):
                    boards.setdefault(str(source.get("name")), set()).add(str(board["board"]))
    return totals, boards


def _job_state(root: Path) -> dict:
    """The owner's statuses, from whichever store is master (data/config/storage.json)."""
    import sys  # noqa: PLC0415
    if str(ROOT / "python") not in sys.path:
        sys.path.append(str(ROOT / "python"))
    from storage import job_state_repo  # noqa: PLC0415
    return job_state_repo.load(root / "data")


def compute(root: Path | None = None, min_fit: int | None = None, applied_ids=(), days: int | None = None, window_ids=None, now: datetime | None = None) -> dict:
    """`days`: the period in days (None = all time). `window_ids`: the ids of the Recommended window as the list route gives them (None = not known: the column is empty)."""
    root = Path(root or ROOT)
    now = now or datetime.now(timezone.utc)
    since = now - timedelta(days=days) if isinstance(days, int) and days > 0 else None
    ledger = (_ledger_json(root / "data" / "jobs" / "job_history.json") or {}).get("jobs") or {}
    scored = (_json(root / "data" / "jobs" / "scored_jobs.json") or {}).get("jobs") or []
    state = _job_state(root).get("jobs") or {}
    applied = {str(i) for i in applied_ids}
    window = None if window_ids is None else {str(i) for i in window_ids}
    if min_fit is None:
        settings = _json(root / "data" / "ai" / "settings.json") or {}
        value = settings.get("minFitScore")
        min_fit = value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 100 else 70

    owner = {str(s.get("jobId")): s.get("status") for s in state.values() if isinstance(s, dict)}
    score_of = {str(j.get("jobId")): j.get("jobopsScore") for j in scored if isinstance(j, dict) and isinstance(j.get("jobopsScore"), (int, float))}
    runs, boards = _runs(root, since)
    from source_definitions import SOURCE_DEFINITIONS  # noqa: PLC0415

    rows: dict[str, dict] = {}

    def row(name) -> dict:
        key = str(name or "unknown")
        if key not in rows:
            rows[key] = {"source": key, **{c: 0 for c in COLUMNS}}
            rows[key]["boards"] = 0 if key in BOARD_SOURCES else None
            rows[key]["inWindow"] = 0 if window is not None else None
        return rows[key]

    for name in SOURCE_DEFINITIONS:  # every defined source has a row, a source switched off included: that is the row to read before switching it on
        row(name)
    for name, totals in runs.items():
        entry = row(name)
        entry["fetched"], entry["passedFilters"] = totals["fetched"], totals["passedFilters"]
    for name, found in boards.items():
        if name in BOARD_SOURCES:
            row(name)["boards"] = len(found)
    for job_id, item in ledger.items():
        if not isinstance(item, dict):
            continue
        job = item.get("job") if isinstance(item.get("job"), dict) else {}
        entry = row(item.get("provider") or job.get("provider"))
        entry["ledgerAds"] += 1
        jid = str(job_id)
        first, last = _when(item.get("firstSeen")), _when(item.get("lastSeen"))
        if since is None or (last is not None and last >= since):
            entry["seen"] += 1
        if since is None or (first is not None and first >= since):
            entry["newUnique"] += 1
        if score_of.get(jid, -1) >= min_fit:
            entry["fit"] += 1
        if window is not None and jid in window:
            entry["inWindow"] += 1
        if owner.get(jid) == "saved":
            entry["saved"] += 1
        if owner.get(jid) == "rejected":
            entry["rejected"] += 1
        if jid in applied:
            entry["applied"] += 1
        for record in job.get("alsoPosted") or []:
            if isinstance(record, dict) and record.get("provider") and record.get("provider") != (item.get("provider") or job.get("provider")):
                row(record["provider"])["duplicates"] += 1
    ordered = sorted(rows.values(), key=lambda r: (-r["ledgerAds"], r["source"]))
    return {"ok": True, "minFitScore": min_fit, "days": days, "sources": ordered, "runsRead": max((t["runs"] for t in runs.values()), default=0), "windowKnown": window is not None, "limits": LIMITS}


def _ledger_document(path):
    """The job history ledger as a reader of the file saw it, but from the database when that store is master there (stage 3): same errors for a missing or damaged file, and a database trouble is raised, never read as "no ledger"."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)


def _ledger_json(path):
    try:
        return _ledger_document(path)
    except (OSError, ValueError):
        return None


if __name__ == "__main__":
    given = json.loads(sys.stdin.read() or "{}") if not sys.stdin.isatty() else {}
    days = given.get("days")
    print(json.dumps(compute(applied_ids=given.get("appliedJobIds") or [], days=days if isinstance(days, int) and not isinstance(days, bool) and days > 0 else None, window_ids=given.get("windowJobIds"))))
