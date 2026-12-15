#!/usr/bin/env python3
"""What GET /api/jobs/all serves: every ad known, one slim row each, with a class and a reason (slice S5e2).

    all_ads.py --root ROOT    prints the answer as JSON; exit 0, or 3 with {"ok": false, "message"} when the ledger cannot be read

It reads job_history.json and filtered_ads.json and writes nothing. Stdlib only, the small helpers it needs are loaded by file path (`stale_rule.py`, `job_derived.py`), so the route starts it fast.
It never reads discovered_jobs.json: a class comes only from what the ledger says, so regenerating the view or enrichment rewriting
it cannot change one. The clock is never read, nor `lastImport.at` or `meta.generatedAt`. The one class that compares times is stale,
and only `lastSeen` against the ledger's own record of proven runs (job_scoring/stale_rule.py).

The classes, first match wins (`classify`):

    found         lastRunId == lastImport.runId                 the last import found it
    closed        closedAt                                      its own mark
    stale         stale_rule.evidence                           30 days and 3 proven runs of its source and search since it was seen
    absent        absentSince                                   its own mark: a board proven complete did not list it
    held          heldRunId == lastImport.runId                 its source or board could say nothing in the last import
    older_key     seenUnder differs from the current search     out of the search that ran
    unclassified  its source was not part of the last import    nothing searched for it, so its absence says nothing
    absent        seenUnder equals the current search           the search ran and did not return it
    unclassified  any mark needed above is missing              never a guess

The current search is the `seenUnder` of the rows the last import found: `apply_run` writes the run's key on each of them, so no new
ledger field is needed and a ledger from before works. `lastImport.marksNotFound` is not read: `heldRunId` is older than that flag.

Documented fallback, `unclassified`: with no `lastImport.runId`, or when the last import found no row (or rows under two keys), or an
entry with no `seenUnder`, nothing can tell held, absent and older_key apart. Such a row says so instead of getting a status it may
not have. A class proven by the entry's own mark (closed, stale, absent) still holds.

The search key does not hold the list of sources, so a source turned off leaves its rows under the current key. `absent` therefore
also needs the row's source in `lastImport.meta.providers`. A source that failed or was skipped is in that list and its rows are held,
which comes first. With no such list nothing can say the source ran, so the row is unclassified too. older_key needs no list: its
key alone shows the search that found it is not the one that ran.

Filtered ads come from filtered_ads.json. An ad the ledger holds shows once, from the ledger, whatever its `inLedger` mark says. One
with no title or no web address is left out and only counted: it stays in the file as a diagnostic. An ad dropped because its
full text was not read (`INCOMPLETE`) is `filtered_incomplete`.

`copyGroup` is `dedupe_jobs.posting_key` of the stored ad: copies of one posting share it, so the browser can show one of them. Null on a filtered ad.

No row has a score: `matchScore` is always null, and S5e3 shows "Not scored" unless the browser's stored row has one.
"""

from __future__ import annotations

import argparse
import json
import re
import importlib.util
import sys
from pathlib import Path

_spec = importlib.util.spec_from_file_location("_all_ads_stale_rule", Path(__file__).resolve().parents[1] / "job_scoring" / "stale_rule.py")
stale_rule = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(stale_rule)
_dedupe_spec = importlib.util.spec_from_file_location("_all_ads_dedupe", Path(__file__).with_name("dedupe_jobs.py"))
_dedupe = importlib.util.module_from_spec(_dedupe_spec)
_keep, sys.dont_write_bytecode = sys.dont_write_bytecode, True  # this reader writes nothing, no cache file either
try:
    _dedupe_spec.loader.exec_module(_dedupe)
finally:
    sys.dont_write_bytecode = _keep
posting_key = _dedupe.posting_key

_derived_spec = importlib.util.spec_from_file_location("_all_ads_job_derived", Path(__file__).resolve().parents[1] / "job_scoring" / "job_derived.py")
job_derived = importlib.util.module_from_spec(_derived_spec)
_derived_spec.loader.exec_module(job_derived)

CLASSES = ("found", "held", "absent", "closed", "older_key", "stale", "filtered", "filtered_incomplete", "unclassified")
INCOMPLETE = {"detail_cap", "no_detail_text"}
EXIT_UNREADABLE = 3
_URL = re.compile(r"^https?://[^\s/]+\S*$")
FILTER_REASONS = {
    "title_not_matched": "Title didn't match",
    "search_terms_not_matched": "Search terms didn't match",
    "location_not_matched": "Location didn't match",
    "country_not_matched": "Country didn't match",
    "not_listed": "Not listed on the company's board",
    "no_detail_text": "Full ad text could not be read",
    "detail_cap": "Full ad text not read: over the limit for one run",
    "too_old": "Posted longer ago than the age limit",
}


class LedgerUnreadable(Exception):
    pass


def current_key(ledger: dict) -> str | None:
    """The search of the last import: the one key on the rows it found. None when that cannot be said."""
    run_id = (ledger.get("lastImport") or {}).get("runId")
    if not run_id:
        return None
    keys = {entry.get("seenUnder") for entry in ledger["jobs"].values() if isinstance(entry, dict) and entry.get("lastRunId") == run_id}
    if len(keys) != 1:
        return None
    return next(iter(keys)) or None


def run_providers(ledger: dict) -> set | None:
    """The sources of the last import, or None when the ledger does not say."""
    providers = ((ledger.get("lastImport") or {}).get("meta") or {}).get("providers")
    return set(providers) if isinstance(providers, list) else None


def _source_left_out(entry: dict, providers: set | None) -> bool:
    """The last import says which sources it had, and this row's is not one of them."""
    return providers is not None and entry.get("provider") not in providers


def classify(entry: dict, run_id: str | None, key: str | None, providers: set | None, source_runs: dict | None = None) -> str:
    """Exactly one class for a ledger entry. Pure: only the entry, the last import's id, its search, its sources and the proven runs."""
    if run_id and entry.get("lastRunId") == run_id:
        return "found"
    if entry.get("closedAt"):
        return "closed"
    if stale_rule.evidence(entry, source_runs):
        return "stale"
    if entry.get("absentSince"):
        return "absent"
    if not run_id:
        return "unclassified"
    if entry.get("heldRunId") == run_id:
        return "held"
    seen_under = entry.get("seenUnder")
    if not seen_under or not key:
        return "unclassified"
    if seen_under != key:
        return "older_key"
    if providers is None or _source_left_out(entry, providers):
        return "unclassified"
    return "absent"


def absent_test(ledger: dict):
    """`entry -> bool`: the entry is `absent` in the list of all ads right now (the search ran and did not return it). One definition, so the
    scoring input and the list agree on which ads the Active list can show without the latest search having found them."""
    run_id = (ledger.get("lastImport") or {}).get("runId") or None
    key, providers, source_runs = current_key(ledger), run_providers(ledger), ledger.get(stale_rule.FIELD)
    return lambda entry: classify(entry, run_id, key, providers, source_runs) == "absent"


def classify_filtered(record: dict) -> str | None:
    """`filtered`, `filtered_incomplete`, or None for a record with no title or no web address, which is not shown."""
    title, url = record.get("title"), record.get("url")
    if not (isinstance(title, str) and title.strip() and isinstance(url, str) and _URL.match(url.strip())):
        return None
    return "filtered_incomplete" if record.get("reason") in INCOMPLETE else "filtered"


def _day(value) -> str:
    return str(value)[:10] if value else "unknown"


def ledger_reason(kind: str, entry: dict, listed_elsewhere: bool = False, source_left_out: bool = False, source_runs: dict | None = None) -> str:
    seen = _day(entry.get("lastSeen"))
    if kind == "found":
        return "Found by the latest run"
    if kind == "closed":
        checks = entry.get("absentRuns") or 0
        day = _day(entry.get("closedAt"))
        if entry.get("closedReason"):
            return f"{entry['closedReason'][:1].upper()}{entry['closedReason'][1:]} on {day}"
        return f"Not on the company's board in {checks} complete checks, closed {day}" if checks >= 2 else f"No longer listed since {day}"
    if kind == "stale":
        proof = stale_rule.evidence(entry, source_runs)
        what = "checks of its board" if entry.get("provider") in stale_rule.SNAPSHOT_PROVIDERS else "runs of this search"
        count = f"{proof['runs']} or more" if proof["capped"] else str(proof["runs"])
        return f"No sighting for {proof['days']} days and {count} successful {what}. Last seen {seen}"
    if kind == "held":
        return f"Its source or board could not say in the latest run. Last seen {seen}"
    if kind == "older_key":
        return f"From an earlier search; the search settings have changed. Last seen {seen}"
    if kind == "absent":
        if entry.get("absentSince"):
            return f"Not on the company's board in a complete check on {_day(entry['absentSince'])}. Last seen {seen}"
        if listed_elsewhere:
            return f"Still listed under another copy of this ad. Last seen {seen}"
        return f"Not returned by the latest search. Last seen {seen}"
    if source_left_out:
        return "Its source was not part of the latest run"
    return f"Not enough information to say. Last seen {seen}"


def filtered_reason(kind: str, code) -> str:
    code = str(code or "unknown")
    if code.startswith("title_excluded:"):
        text = f"Excluded title: {code.split(':', 1)[1]}"
    elif code.startswith("text_rule:"):
        text = f"Ad text rule: {code.split(':', 1)[1]}"
    else:
        text = FILTER_REASONS.get(code, code)
    return f"Incomplete: {text}" if kind == "filtered_incomplete" else f"Filtered out: {text}"


def _row(job_id, kind, reason, reason_code, origin, title, company, location, url, provider, site, is_remote, posted, first, last, closed, absent, copy_group=None, salary=None, expires=None) -> dict:
    return {
        "jobId": job_id, "title": title, "company": company, "location": location, "jobUrl": url, "provider": provider, "site": site,
        "isRemote": is_remote, "datePosted": posted, "salary": salary, "expiresAt": expires, "firstSeen": first, "lastSeen": last, "closedAt": closed, "absentSince": absent,
        "class": kind, "reason": reason, "reasonCode": reason_code, "from": origin, "copyGroup": copy_group, "matchScore": None,
    }


def build(ledger: dict | None, store: dict | None, filtered_state: str = "ok", repost_window: int = job_derived.repost_counter.DEFAULT_WINDOW_DAYS) -> dict:
    """The answer, from a ledger and a filtered store (None: none). A whitelist of fields, so no description can be in it. Pure.

    `repostCount` (package 7, display only, computed here on every read, never stored) is the number of other postings of the ad's repost group; absent when 0."""
    ledger = ledger if ledger is not None else {"jobs": {}}
    run_id = (ledger.get("lastImport") or {}).get("runId") or None
    key = current_key(ledger)
    providers = run_providers(ledger)
    source_runs = ledger.get(stale_rule.FIELD)
    counts = {name: 0 for name in CLASSES}
    rows = []
    no_ad = elsewhere = left_out = 0
    reposts = job_derived.repost_counts(ledger["jobs"], repost_window)
    # computed from the stored ad, so a ledger that keyed copies by title and company alone groups them correctly on read
    groups = {i: (e["job"]["_postingKey"] if "_postingKey" in e["job"] else posting_key(e["job"])) for i, e in ledger["jobs"].items() if isinstance(e, dict) and isinstance(e.get("job"), dict)}
    found_roles = {groups[i] for i, e in ledger["jobs"].items() if groups.get(i) and run_id and e.get("lastRunId") == run_id}
    for job_id, entry in ledger["jobs"].items():
        job = entry.get("job") if isinstance(entry, dict) else None
        if not isinstance(job, dict):
            no_ad += 1
            continue
        kind = classify(entry, run_id, key, providers, source_runs)
        counts[kind] += 1
        listed_elsewhere = kind == "absent" and not entry.get("absentSince") and groups.get(job_id) in found_roles
        elsewhere += listed_elsewhere
        source_left_out = kind == "unclassified" and _source_left_out(entry, providers)
        left_out += source_left_out
        rows.append(_row(job_id, kind, ledger_reason(kind, entry, listed_elsewhere, source_left_out, source_runs), None, "ledger", job.get("title"), job.get("company"), job.get("location"), job.get("jobUrl"),
                         entry.get("provider") or job.get("provider"), job.get("site"), job.get("isRemote"), job.get("datePosted"),
                         entry.get("firstSeen"), entry.get("lastSeen"), entry.get("closedAt"), entry.get("absentSince"), groups.get(job_id),
                         job.get("salary") or None, job.get("expiresAt") or None))
        if reposts.get(job_id):
            rows[-1]["repostCount"] = reposts[job_id]
    also_in_ledger = not_shown = 0
    for job_id, record in ((store or {}).get("ads") or {}).items():
        if job_id in ledger["jobs"]:
            also_in_ledger += 1
            continue
        kind = classify_filtered(record)
        if kind is None:
            not_shown += 1
            continue
        counts[kind] += 1
        code = record.get("reason")
        rows.append(_row(job_id, kind, filtered_reason(kind, code), code, "filtered", record["title"].strip(), record.get("company"), record.get("location"), record["url"].strip(),
                         record.get("source"), None, None, None, record.get("firstSeen"), record.get("lastSeen"), None, None))
    return {
        "ok": True,
        "meta": {
            "ledgerGeneration": ledger.get("generation"), "lastImportRunId": run_id, "currentSearchKey": key, "filteredFile": filtered_state,
            "counts": counts, "total": len(rows),
            "diagnostics": {"ledgerEntriesWithoutAd": no_ad, "absentListedElsewhere": elsewhere, "sourceNotInLatestRun": left_out, "filteredAlsoInLedger": also_in_ledger, "filteredWithoutTitleOrUrl": not_shown},
        },
        "rows": rows,
    }


def read_ledger(path: Path) -> dict | None:
    """None when there is no file: an empty state. Raises LedgerUnreadable when it is there and cannot be used."""
    try:
        ledger = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        raise LedgerUnreadable(f"The job history {path.name} cannot be read ({type(exc).__name__}), so the list of all ads was not made.") from exc
    if not isinstance(ledger, dict) or not isinstance(ledger.get("jobs"), dict):
        raise LedgerUnreadable(f"The job history {path.name} holds no job list, so the list of all ads was not made.")
    return ledger


def read_filtered(path: Path) -> tuple[dict | None, str]:
    """The store and what happened: `ok`, `missing` (no backfill or import yet) or `unreadable`. The ledger's rows do not depend on it."""
    try:
        store = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, "missing"
    except (OSError, ValueError):
        return None, "unreadable"
    if not isinstance(store, dict) or store.get("version") != 1 or not isinstance(store.get("ads"), dict):
        return None, "unreadable"
    return store, "ok"


def _shadow(root: Path, flag: str, slim: bool = False):
    """The database's copy of a store when its flag is `shadow` and it was refreshed from the file as it is now (python/storage/shadow.py); else None and the file is read as before."""
    try:
        python_dir = str(Path(__file__).resolve().parents[1])
        if python_dir not in sys.path:
            sys.path.append(python_dir)
        from storage import shadow  # noqa: PLC0415
        return shadow.read_if_fresh(root / "data", flag, slim=slim)
    except Exception:  # noqa: BLE001 - any trouble: read the file
        return None


def _master(root: Path, flag: str, slim: bool = False):
    """The store from the database when its flag is `sqlite` (it is master there: the file is frozen), else None. Unlike `_shadow` nothing falls back to the
    file on a database trouble: the error is the answer (the caller reports it)."""
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    if not master.is_master(root / "data", flag):
        return None
    return master.read(root / "data", flag, slim=slim)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args(argv)
    jobs = args.root / "data" / "jobs"
    try:
        mastered_store = _master(args.root, "filtered_ads")
    except Exception as exc:  # noqa: BLE001 - master mode never reads the frozen file instead
        print(json.dumps({"ok": False, "message": f"the filtered ads cannot be read from the database: {type(exc).__name__}"}))
        return EXIT_UNREADABLE
    try:
        mastered_ledger = _master(args.root, "job_history", slim=True)
    except Exception as exc:  # noqa: BLE001 - master mode never reads the frozen file instead
        print(json.dumps({"ok": False, "message": f"the job history cannot be read from the database: {type(exc).__name__}"}))
        return EXIT_UNREADABLE
    ledger = mastered_ledger if mastered_ledger is not None else _shadow(args.root, "job_history", slim=True)  # no ad text: copyGroup comes from the stored posting key
    if mastered_ledger is not None and not isinstance(ledger.get("jobs"), dict):
        print(json.dumps({"ok": False, "message": "the job history in the database holds no jobs"}))
        return EXIT_UNREADABLE
    if ledger is None or not isinstance(ledger.get("jobs"), dict):
        try:
            ledger = read_ledger(jobs / "job_history.json")
        except LedgerUnreadable as exc:
            print(json.dumps({"ok": False, "message": str(exc)}))
            return EXIT_UNREADABLE
    store = mastered_store if mastered_store is not None else _shadow(args.root, "filtered_ads")
    if mastered_store is not None and not store.get("ads") and "version" not in store:
        store, state = None, "missing"
    elif mastered_store is not None and not (store.get("version") == 1 and isinstance(store.get("ads"), dict)):
        store, state = None, "unreadable"  # master mode: never the frozen file instead
    elif store is not None and store.get("version") == 1 and isinstance(store.get("ads"), dict):
        state = "ok"
    else:
        store, state = read_filtered(jobs / "filtered_ads.json")
    print(json.dumps(build(ledger, store, state, job_derived.repost_window_days(args.root))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
