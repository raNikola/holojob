"""The job history ledger: what discovery has seen, and what enrichment learned.

Discovery rewrites discovered_jobs.json from scratch every run, and enrichment
keeps its facts on the job record inside that file, so every run used to read
every ad again. The ledger (data/jobs/job_history.json) is the memory that
survives: for each jobId, when it was first and last seen, when it stopped being
listed, and the facts enrichment extracted, keyed by the same content
fingerprint (job_fingerprint.py) so an ad that changed is read again.

Closing a job means "the source no longer lists it", which is only safe to say
for a snapshot source (a board that lists every open posting), and only with proof
the board was read whole (S5c): two consecutive complete fetches of the same board
that do not list the ad. LinkedIn searches return a rolling window of recent ads, so
absence from a search-based source is never proof, and it closes nothing.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "_ledger_job_fingerprint", Path(__file__).with_name("job_fingerprint.py")
)
_fingerprint_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_fingerprint_module)
job_fingerprint = _fingerprint_module.job_fingerprint

_atomic_spec = importlib.util.spec_from_file_location(
    "_ledger_atomic_write", Path(__file__).with_name("atomic_write.py")
)
_atomic_module = importlib.util.module_from_spec(_atomic_spec)
_atomic_spec.loader.exec_module(_atomic_module)
write_text_atomic = _atomic_module.write_text_atomic
PRIVATE_FILE_MODE = _atomic_module.PRIVATE_FILE_MODE
write_private_text = _atomic_module.write_private_text

_overlay_spec = importlib.util.spec_from_file_location(
    "_ledger_description_overlay", Path(__file__).with_name("description_overlay.py")
)
_overlay_module = importlib.util.module_from_spec(_overlay_spec)
_overlay_spec.loader.exec_module(_overlay_module)
effective_description = _overlay_module.effective
load_description_overlay = _overlay_module.load
description_overlay_path = _overlay_module.path_for

_company_spec = importlib.util.spec_from_file_location("_ledger_company_key", Path(__file__).with_name("company_key.py"))
_company_module = importlib.util.module_from_spec(_company_spec)
_company_spec.loader.exec_module(_company_module)
company_key = _company_module.company_key

LEDGER_FILE = "job_history.json"

# Providers whose API returns every open posting of a board, so a job that is
# no longer listed has really been taken down. Anything not named here is search-based: absence closes nothing.
# Infostud is unclassified until its coverage is confirmed, and behaves as search-based.
# Wave 4 (c): Infostud records a complete-read proof on every run (importer.MERGED_PARTS, providers.infostud_provider.completeness),
# but the owner keeps it unclassified until he has seen several consecutive complete runs in Activity. Setting this to True makes it
# snapshot-based: Wave 1's closing guard (two consecutive complete misses, `board_evidence`) then applies to it unchanged.
SNAPSHOT_AFTER_PROOF = False
SOURCE_CLASS = {
    "greenhouse": "snapshot", "lever": "snapshot", "ashby": "snapshot",
    # The six more ATS (board_provider.py, 2026-12-10): each vendor's public list holds every open posting of a board, so an ad two complete reads in a row do not list is taken down.
    "recruitee": "snapshot", "breezy": "snapshot", "bamboohr": "snapshot", "pinpoint": "snapshot", "personio": "snapshot", "teamtailor": "snapshot",
    "infostud": "snapshot" if SNAPSHOT_AFTER_PROOF else "unclassified",
}
CLOSURE_PROVIDERS = {name for name, kind in SOURCE_CLASS.items() if kind == "snapshot"}
MISSES_TO_CLOSE = 2  # consecutive complete fetches of the board that do not list the ad

# A description shorter than this is not a real ad; LinkedIn returns one when
# it rate-limits the detail fetch. It never replaces a fuller description the
# ledger already holds, or a throttled run would swap good facts for worse.
THIN_DESCRIPTION_CHARS = 200

# Retry of an empty or thin description (package 6): per ledger ad, not per search result. Every scan that finds the ad again
# is one retry (1 per scan); `maxTotal` of them at most, set in Settings (`source_settings.description_retry`). When they are used up
# and the text is still thin, the entry is marked `descriptionGaveUp` and no source reads its detail again. A thin text never closes
# or hides an ad: only `closedAt` closes one, and nothing here touches it.
DEFAULT_RETRY_MAX_TOTAL = 2
RETRY_STATS = {"descriptionEmptyNew": 0, "descriptionRetried": 0, "descriptionRecovered": 0, "descriptionGaveUp": 0}

NEW_WINDOW_DAYS = 3  # how long after first being seen a job is flagged new
CLOSED_KEEP_DAYS = 14  # how long a closed job stays in discovered_jobs.json
PRUNE_AFTER_DAYS = 90  # how long a closed job stays in the ledger

# Fields the ledger adds to a job; they are not part of the stored snapshot.
# On a row a run kept open without finding it: see row_state.py. Comes from the entry's `heldRunId`, so it survives any rebuild of the view.
NOT_FOUND_MARK = "notFoundThisRun"
STALE_MARK = "isStale"  # on a row the ledger shows without finding it, when `stale_rule.py` says so; written by `view_guard.derive_view`
HISTORY_FIELDS = ("firstSeen", "lastSeen", "closedAt", "isNew", "isClosed", "llmFacts", "isAbsent", "absentSince", "closedAfterChecks", "closedReason", NOT_FOUND_MARK, STALE_MARK)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse(value: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except ValueError:
        return None


def search_key(terms, locations, country, remote_filters) -> str:
    """Identifies the search a run made; closing needs the same search twice."""
    raw = json.dumps(
        [sorted(terms or []), sorted(locations or []), country or "", sorted(remote_filters or [])]
    )
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def empty_ledger() -> dict:
    return {"version": 1, "updatedAt": None, "jobs": {}}


def ledger_path(jobs_file: Path) -> Path:
    return jobs_file.with_name(LEDGER_FILE)


def _master():
    """`storage.master`, imported lazily: this module is loaded by file path in places where python/ is not on sys.path."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master


def master_dir(path: Path):
    """The data folder when this ledger is master in the database (stage 3, flag `job_history` = sqlite and `path` is the canonical `<data>/jobs/job_history.json`), else None."""
    return _master().ledger_dir(path)


def load(path: Path, *, read_only: bool = False) -> dict:
    """The ledger, or an empty one when there is none. An unreadable ledger is moved aside by the run that commits.

    `read_only` is for a reader that must change nothing (a scrape): it gets an empty ledger for an unreadable file and
    leaves the file where it is, so the committing run, or the owner, still finds it.

    Master in the database: the ledger comes from there; a database that is missing, old or unreadable RAISES (never an empty ledger: the importer would
    start from nothing and `save` would replace the master with it), and nothing is ever set aside.
    """
    data_dir = master_dir(path)
    if data_dir is not None:
        master = _master()
        exists, _ = master.ledger_state(data_dir)
        if not exists:
            return empty_ledger()
        doc = master.read(data_dir, "job_history")
        if not isinstance(doc.get("jobs"), dict):
            raise ValueError("the ledger in the database holds no jobs")
        return doc
    if not path.exists():
        return empty_ledger()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("jobs"), dict):
            return data
    except (OSError, ValueError):
        pass
    if read_only:
        return empty_ledger()
    # An unreadable ledger is moved aside, never overwritten: it is the only copy.
    stamp = datetime.now().strftime("%Y%m%d%H%M%S")
    path.rename(path.with_name(f"{path.name}.corrupt-{stamp}"))
    return empty_ledger()


def exists(path: Path) -> bool:
    """Is there a job history at this path: in the database for a data folder, else the file."""
    data_dir = master_dir(path)
    return path.exists() if data_dir is None else _master().ledger_state(data_dir)[0]


def export_copy(path: Path, target: Path) -> None:
    """A private backup of the job history: a JSON export of the database's document for a data folder, else a copy of the file."""
    data_dir = master_dir(path)
    text = path.read_text(encoding="utf-8") if data_dir is None else json.dumps(read_raw(path), indent=2)
    write_private_text(target, text)
    target.chmod(PRIVATE_FILE_MODE)


def save(path: Path, ledger: dict) -> None:
    ledger["updatedAt"] = now_iso()
    data_dir = master_dir(path)
    if data_dir is not None:
        _master().write(data_dir, "job_history", ledger)  # one transaction; the frozen file is never touched
        return
    write_private_text(path, json.dumps(ledger, indent=2))


def read_raw(path: Path) -> dict:
    """The ledger document for a reader that wants the file's own errors (missing, not JSON): the database's document when master, else the parsed file."""
    return _master().read_ledger_raw(path)


TEXT_CHECK_FIELD = "textCheck"  # = role_filter.TEXT_CHECK_FIELD (this module loads without the providers); a test keeps them equal


def _restamp(job: dict, stamp) -> dict:
    """A copy of `job` carrying the text-check stamp `stamp` (None: no stamp). The stamp is informational: no fingerprint, key or score reads it."""
    out = {k: v for k, v in job.items() if k != TEXT_CHECK_FIELD}
    if stamp:
        out[TEXT_CHECK_FIELD] = stamp
    return out


def _snapshot(job: dict) -> dict:
    return {k: v for k, v in job.items() if k not in HISTORY_FIELDS}


def source_class(provider) -> str:
    return SOURCE_CLASS.get(provider, "search")


def _lifecycle_marks(entry: dict, closed: bool) -> dict:
    """What a row says beyond the usual fields: only on a row it applies to, so every other row keeps its bytes."""
    if closed:
        if entry.get("closedReason"):  # closed by the expiry check (`expiry_check.py`), not by absence
            return {"closedReason": entry["closedReason"]}
        return {"closedAfterChecks": entry["absentRuns"]} if entry.get("absentRuns", 0) >= MISSES_TO_CLOSE else {}
    return {"isAbsent": True, "absentSince": entry["absentSince"]} if entry.get("absentSince") else {}


def _annotate(job: dict, entry: dict, *, now: datetime, closed: bool) -> dict:
    first = _parse(entry.get("firstSeen"))
    return {
        **job,
        "firstSeen": entry["firstSeen"],
        "lastSeen": entry["lastSeen"],
        "closedAt": entry.get("closedAt"),
        # A job the ledger inherited from the file it replaced was seen before the
        # ledger existed, so it is not new, whatever date it is first recorded under.
        "isNew": bool(
            not closed
            and not entry.get("seeded")
            and first
            and now - first <= timedelta(days=NEW_WINDOW_DAYS)
        ),
        "isClosed": closed,
        **_lifecycle_marks(entry, closed),
    }


def _board_listed(entry: dict, by_provider: dict[str, set[str] | None]) -> bool:
    """Whether this entry's board is in the map (None: all of the provider's). An entry with no board name counts as in it."""
    provider = entry.get("provider")
    if provider not in by_provider:
        return False
    boards = by_provider[provider]
    board = (entry.get("job") or {}).get("source")
    return boards is None or not board or board in boards


def _count_description_retry(entry: dict, existed: bool, stored_thin: bool, final_thin: bool, max_total: int, stats: dict) -> None:
    """Retry bookkeeping for one ad this run found. The counts go to `stats`, the per-ad state onto the entry."""
    if not final_thin:
        if existed and stored_thin:
            stats["descriptionRecovered"] += 1
        entry.pop("descriptionRetries", None)
        entry.pop("descriptionGaveUp", None)
        return
    if not existed:
        stats["descriptionEmptyNew"] += 1
        entry["descriptionRetries"] = 0
        return
    used = int(entry.get("descriptionRetries") or 0)
    if used < max_total:
        entry["descriptionRetries"] = used + 1
        stats["descriptionRetried"] += 1
    if entry["descriptionRetries"] >= max_total:
        if not entry.get("descriptionGaveUp"):
            stats["descriptionGaveUp"] += 1
        entry["descriptionGaveUp"] = True


def _also_posted(job: dict, stored: dict) -> list[dict]:
    out, seen = [], {(job.get("jobId"), job.get("location"))}
    for record in [*(job.get("alsoPosted") or []), *(stored.get("alsoPosted") or [])]:
        mark = (record.get("jobId") or record.get("jobUrl"), record.get("location"))
        if mark not in seen:
            seen.add(mark)
            out.append(record)
    return out


def found_ad(entries: dict, job: dict, position: int, *, now: str, moment: datetime, key: str, role_key, run_id: str | None,
             previous_facts: dict, seen_before: dict, stats: dict, retry_max: int = DEFAULT_RETRY_MAX_TOTAL,
             pasted: dict | None = None) -> tuple[dict, dict]:
    """The half of a run that sees an ad: add it to the ledger or refresh its entry. Returns (the job as stored, its record for the view).

    Shared by `apply_run` (a whole run) and `apply_partial` (a cancelled one), so the two can never disagree about what seeing an ad does.

    `pasted` is the owner's description overlay (`pasted_descriptions.load`, package 12/13). The ledger keeps the scraped text, but the facts
    fingerprint is taken on the effective text, because that is the text enrichment read: otherwise every scan would find the facts "changed"
    and a paid re-read would follow. An ad with an overlay is out of the empty-description retry (its text is not thin any more).
    """
    job_id = job["jobId"]
    entry = entries.get(job_id)
    stored_description = ((entry or {}).get("job") or {}).get("description") or ""
    stored_job = (entry or {}).get("job") or {}
    # An Infostud teaser is ~500 characters, so the length rule alone would let a failed detail fetch overwrite a full text (Wave 5).
    degraded = stored_job.get("descriptionStatus") == "complete" and (job.get("descriptionStatus") or "") in ("teaser", "failed", "source_truncated")
    new_length = len((job.get("description") or "").strip())
    # An empty text never replaces a stored one, of any length; a thin one never replaces a stored full one.
    if degraded or (new_length == 0 and stored_description.strip()) or (
        new_length < THIN_DESCRIPTION_CHARS and len(stored_description.strip()) >= THIN_DESCRIPTION_CHARS
    ):
        job = {**job, "description": stored_description}
        if degraded:
            job.update(descriptionStatus="complete", descriptionSource=stored_job.get("descriptionSource"))
        stats["keptFullerDescription"] += 1
        # The text check ran on the text that has just been replaced; the stored text keeps the stamp it had (owner brief 2026-11-27, item 2).
        job = _restamp(job, stored_job.get(TEXT_CHECK_FIELD))
    view = effective_description(job, pasted or {})
    overlaid = view is not job
    if overlaid:  # the owner's or the employer's text stands in: the check did not read it
        job = _restamp(job, None)
    fingerprint = job_fingerprint(view)

    existed = entry is not None
    if entry is None:
        entry = entries[job_id] = {
            "firstSeen": seen_before.get(job_id, now), "lastSeen": now,
            "closedAt": None, "llmFacts": None,
        }
        if job_id in seen_before:
            entry["seeded"] = True
        stats["new"] += 1
        candidate = previous_facts.get(job_id)
    else:
        stats["known"] += 1
        entry["lastSeen"] = now
        if entry.get("closedAt"):
            entry["closedAt"] = None
            entry.pop("closedReason", None)
            stats["reopened"] += 1
        for field in ("absentRuns", "absentSince", "lastAbsentRunId"):
            entry.pop(field, None)
        candidate = entry.get("llmFacts") or previous_facts.get(job_id)

    if candidate and candidate.get("_fingerprint") == fingerprint:
        entry["llmFacts"] = candidate
        stats["carriedFacts"] += 1
    else:
        if entry.get("llmFacts"):
            stats["changed"] += 1  # the ad changed, so its old facts no longer apply
        entry["llmFacts"] = None

    if overlaid:  # the owner's text stands in: no retry is counted and an earlier count or give-up is cleared
        entry.pop("descriptionRetries", None)
        entry.pop("descriptionGaveUp", None)
    elif job.get("descriptionNotFetched") and len((job.get("description") or "").strip()) < THIN_DESCRIPTION_CHARS:
        # Left unread on purpose (the owner's "title only" choice, or a regional rule): the request was never made, so it did not fail. No retry is
        # counted and none is used up; the ad is read once the choice or the rule changes.
        pass
    else:
        _count_description_retry(entry, existed, len(stored_description.strip()) < THIN_DESCRIPTION_CHARS,
                                 len((job.get("description") or "").strip()) < THIN_DESCRIPTION_CHARS, retry_max, stats)
    posted = _also_posted(job, stored_job)
    if posted:  # the other ads of this posting that an earlier run saw stay on record (owner decision 2026-12-05)
        job = {**job, "alsoPosted": posted}
    entry.update(provider=job.get("provider"), roleKey=role_key(job), companyKey=company_key(job.get("company")), seenUnder=key, job=_snapshot(job))
    if run_id is not None:
        entry.update(lastRunId=run_id, lastRunPos=position)
    record = _annotate(job, entry, now=moment, closed=False)
    if entry["llmFacts"]:
        record["llmFacts"] = entry["llmFacts"]
    return job, record


def apply_partial(ledger: dict, jobs: list[dict], *, now: str, key: str, role_key, list_run_id: str,
                  retry_max: int = DEFAULT_RETRY_MAX_TOTAL, pasted: dict | None = None) -> dict:
    """Save the ads a CANCELLED run collected, and nothing else (S6). Returns the counts.

    The ledger describes the last complete run's list, so this run may only add to it. Each collected ad is added or refreshed
    exactly as a whole run would (`found_ad`) and joins the last complete run's list: `lastRunId` is that run's id, in the place it
    already had, or after the last one for an ad new to the list. Every other entry is not looked at: none becomes held, absent,
    closed or stale, no miss is counted, and `lastImport`, `sourceRuns`, `lastListedAt` and the stamps of other entries stay as they are.
    """
    entries = ledger["jobs"]
    stats = {"new": 0, "known": 0, "reopened": 0, "changed": 0, "carriedFacts": 0, "keptFullerDescription": 0, **RETRY_STATS}
    moment = _parse(now) or datetime.now(timezone.utc)
    next_position = 1 + max((e.get("lastRunPos", 0) for e in entries.values() if e.get("lastRunId") == list_run_id), default=-1)
    for job in jobs:
        entry = entries.get(job["jobId"])
        if entry is not None and entry.get("lastRunId") == list_run_id:
            position = entry.get("lastRunPos", 0)
        else:
            position, next_position = next_position, next_position + 1
        found_ad(entries, job, position, now=now, moment=moment, key=key, role_key=role_key, run_id=list_run_id,
                 previous_facts={}, seen_before={}, stats=stats, retry_max=retry_max, pasted=pasted)
    return stats


def apply_run(
    ledger: dict,
    jobs: list[dict],
    *,
    now: str,
    providers_returned: dict[str, int],
    key: str,
    role_key,
    previous_facts: dict[str, dict] | None = None,
    seen_before: dict[str, str] | None = None,
    failed_boards: dict[str, set[str] | None] | None = None,
    empty_boards: dict[str, set[str]] | None = None,
    sources_not_run: set[str] | None = None,
    run_id: str | None = None,
    prune: bool = True,
    board_evidence: dict[str, dict[str, dict]] | None = None,
    skipped_sources: set[str] | None = None,
    retry_max: int = DEFAULT_RETRY_MAX_TOTAL,
    pasted: dict | None = None,
) -> tuple[list[dict], dict]:
    """Record one discovery run; return the jobs to write and what changed.

    `jobs` are this run's deduplicated jobs. `providers_returned` maps a provider
    to how many jobs it returned, so one that failed (and returned nothing) can
    never close its jobs. `role_key` is the title+company key discovery already
    uses to merge copies of one role. `previous_facts` are llmFacts from the
    discovered file this run replaces: they seed a ledger that has not seen the
    job yet, so the first run on an existing install does not read every ad again.
    `seen_before` maps the jobIds in that same file to when it was written: a job
    the ledger meets for the first time but that is in it was seen earlier, so it
    takes that date as firstSeen and is never flagged new.
    `failed_boards` maps a provider to the boards it could not read this run (None: it failed before naming any). Their
    ads say nothing about what is listed, so they are not closed, and stay in the output unchanged instead of dropping
    out of it. `empty_boards` maps a provider to the boards that answered with no jobs at all: held the same way, since
    a board losing every ad at once is more likely a glitch than a hiring freeze. Only CLOSURE_PROVIDERS read these: a
    search-based provider's missing ad is not closed anyway.
    `board_evidence` (S5c, the importer builds it) maps a snapshot provider to {board: {"complete": bool, "listed": set of jobIds}}.
    It is the only thing that can close an ad: with none, nothing closes and no miss is counted. A complete fetch that does not
    list an open ad is a miss: the first sets `absentRuns` 1 and `absentSince` and the row stays shown, marked; the second in a
    row sets `closedAt`. The search key plays no part here (owner, D4). `lastAbsentRunId` keeps one run from counting twice. A
    listed ad a filter dropped is no miss and, on a complete fetch, clears an earlier one; it stays as it is, out of the output.
    A failed, empty, unproven or unread board neither raises nor clears the count. `providers_returned` no longer decides anything.
    `sources_not_run` are the providers that skipped or failed this run, of any kind. They looked at nothing, so their
    open ads stay in the output unchanged. The search does not have to match: a source skipped for an unsupported country
    is by definition on a different search from the one that found its ads.

    `prune=False` (the importer) keeps closed entries for good: nothing is deleted automatically (owner, S4a). The default is the
    old 90-day prune, for the callers and tests that still rely on it.

    `run_id` (the importer passes it) stamps each entry with how this run saw it, so the
    discovered view can be derived from the ledger alone: `lastRunId` and `lastRunPos` (its place in the output) on an ad this
    run found, `heldRunId` on one kept open. Nothing else changes, and without it nothing is stamped.
    """
    moment = _parse(now) or datetime.now(timezone.utc)
    entries = ledger["jobs"]
    previous_facts = previous_facts or {}
    seen_before = seen_before or {}
    failed_boards = failed_boards or {}
    empty_boards = empty_boards or {}
    sources_not_run = sources_not_run or set()
    skipped_sources = skipped_sources or set()
    stats = {
        "new": 0, "known": 0, "reopened": 0, "changed": 0, "carriedFacts": 0, "closed": 0,
        "keptFullerDescription": 0, "keptFailedBoard": 0, "keptEmptyBoard": 0, "keptSourceNotRun": 0,
        "absent": 0, "keptUnproven": 0, "keptBoardNotRead": 0, "listedButFiltered": 0,
        **RETRY_STATS,
    }
    board_evidence = board_evidence or {}
    miss_token = run_id or now
    previous_list = (ledger.get("lastImport") or {}).get("runId")  # the run whose list is on screen; `lastImport` is rewritten after this

    def keep_shown(entry: dict, held_by: str) -> None:
        if run_id is not None:
            entry["heldRunId"] = run_id
        record = _annotate(entry["job"], entry, now=moment, closed=False)
        if run_id is not None:
            record[NOT_FOUND_MARK] = True
        if entry.get("llmFacts"):
            record["llmFacts"] = entry["llmFacts"]
        out.append(record)
        stats[held_by] += 1

    found_ids = set()
    found_roles = set()
    out = []

    for position, job in enumerate(jobs):
        found_ids.add(job["jobId"])
        job, record = found_ad(
            entries, job, position, now=now, moment=moment, key=key, role_key=role_key, run_id=run_id,
            previous_facts=previous_facts, seen_before=seen_before, stats=stats, retry_max=retry_max, pasted=pasted,
        )
        if role_key(job):
            found_roles.add(role_key(job))
        out.append(record)

    for job_id, entry in entries.items():
        if job_id in found_ids or entry.get("closedAt"):
            continue
        provider = entry.get("provider")
        # Read from the snapshot, not the stored key: a ledger written before 2026-12-05 keyed copies by title and company alone.
        if found_roles and role_key(entry.get("job") or {}) in found_roles:  # still listed under another copy
            continue
        if provider in sources_not_run:
            keep_shown(entry, "keptSourceNotRun")
            continue
        if provider in skipped_sources:
            # The owner skipped this source: nothing was searched, so the ads the LAST list showed stay in this one, marked not found. Ads of an
            # older search stay out of it, as ever. Without this the list would lose every ad of the skipped source (390 on 2026-11-23).
            if run_id is not None and previous_list and previous_list in (entry.get("lastRunId"), entry.get("heldRunId")):
                keep_shown(entry, "keptSourceNotRun")
            continue
        if provider not in CLOSURE_PROVIDERS:  # search-based: absence is no proof
            continue
        # An ad of another search stays out of the output, as ever, unless a proven miss has already put it back.
        shown = entry.get("seenUnder") == key or bool(entry.get("absentSince"))
        held_by = (
            "keptFailedBoard" if _board_listed(entry, failed_boards)
            else "keptEmptyBoard" if _board_listed(entry, empty_boards)
            else None
        )
        if held_by:
            if shown:
                keep_shown(entry, held_by)
            continue
        boards = board_evidence.get(provider) or {}
        evidence = boards.get((entry.get("job") or {}).get("source"))
        if evidence is not None and job_id in evidence["listed"]:
            stats["listedButFiltered"] += 1
            if evidence["complete"]:
                for field in ("absentRuns", "absentSince", "lastAbsentRunId"):
                    entry.pop(field, None)
            continue
        if evidence is None or not evidence["complete"]:
            if shown:
                keep_shown(entry, "keptBoardNotRead" if boards and evidence is None else "keptUnproven")
            continue
        if entry.get("lastAbsentRunId") != miss_token:
            entry["lastAbsentRunId"] = miss_token
            entry["absentRuns"] = entry.get("absentRuns", 0) + 1
            entry.setdefault("absentSince", now)
            if entry["absentRuns"] < MISSES_TO_CLOSE:
                stats["absent"] += 1
        if entry["absentRuns"] >= MISSES_TO_CLOSE:
            entry["closedAt"] = now
            stats["closed"] += 1
        else:
            record = _annotate(entry["job"], entry, now=moment, closed=False)
            if run_id is not None:
                entry["heldRunId"] = run_id
                record[NOT_FOUND_MARK] = True
            if entry.get("llmFacts"):
                record["llmFacts"] = entry["llmFacts"]
            out.append(record)

    for job_id, entry in list(entries.items()):
        closed_at = _parse(entry.get("closedAt"))
        if not closed_at:
            continue
        age = moment - closed_at
        if prune and age > timedelta(days=PRUNE_AFTER_DAYS):
            del entries[job_id]
        elif age <= timedelta(days=CLOSED_KEEP_DAYS) and job_id not in found_ids:
            record = _annotate(entry["job"], entry, now=moment, closed=True)
            if entry.get("llmFacts"):
                record["llmFacts"] = entry["llmFacts"]
            out.append(record)

    return out, stats


def open_search_rows(ledger: dict, have: set[str], *, wanted=None, now: datetime | None = None) -> list[dict]:
    """Open ads of a search-based source that the job list does not hold, as scoring rows (owner decision 2026-11-24).

    A search source (JobSpy returns the last 72 h only) stops returning an ad long before the ad is gone, and absence from a search closes
    nothing, so such an ad stays open in the ledger. This gives it a row so it is scored like any other ad, with the ledger's own `firstSeen` /
    `lastSeen` and stored facts. It is marked `notFoundThisRun`, so `row_state` keeps it out of the term-rarity corpus and out of the paid
    selections (judge, engine, classification, reading) of an ordinary run: nothing here makes a model call, and no other ad's score moves. Since 2026-11-28 the
    backlog pass of Re-scrape selects the Strong / Possible ones of the Active list on a marked copy (`backlog_rows.py`); the row itself is unchanged. Closed ads, snapshot
    sources (their closing rules are untouched), ads the list holds and ads without a stored snapshot give no row. `wanted(entry)` narrows the
    choice (None: every open search-source ad). Reads only; the list is not changed.

    The scoring run passes the ads the Active list can show, because a score on the rest is never seen and costs about 27 KB an ad in
    scored_jobs.json and in the browser (3,900 such ads on 2026-11-24: about 100 MB).
    """
    moment = now or datetime.now(timezone.utc)
    rows = []
    for job_id, entry in (ledger.get("jobs") or {}).items():
        job = entry.get("job") if isinstance(entry, dict) else None
        if not isinstance(job, dict) or job_id in have or entry.get("closedAt") or entry.get("provider") in CLOSURE_PROVIDERS:
            continue
        if not entry.get("firstSeen") or not entry.get("lastSeen") or (wanted is not None and not wanted(entry)):
            continue
        row = {**_annotate({**job, "jobId": job_id}, entry, now=moment, closed=False), NOT_FOUND_MARK: True}
        if entry.get("llmFacts"):
            row["llmFacts"] = entry["llmFacts"]
        rows.append(row)
    return rows


def facts_for(ledger: dict, job: dict) -> dict | None:
    """The stored facts for this job if its content is unchanged, else None."""
    entry = ledger["jobs"].get(job.get("jobId"))
    facts = entry.get("llmFacts") if entry else None
    return facts if facts and facts.get("_fingerprint") == job_fingerprint(job) else None


def store_facts(ledger: dict, job: dict) -> bool:
    """Keep a job's current facts in its ledger entry; False if discovery never saw it."""
    entry = ledger["jobs"].get(job.get("jobId"))
    if entry is None or not job.get("llmFacts"):
        return False
    entry["llmFacts"] = job["llmFacts"]
    return True
