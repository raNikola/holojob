"""A paid answer is on disk the moment it arrives (owner decision 2026-12-08): a run that is killed never pays for it again.

The answer stores are large and rewritten whole, so the paid steps do not rewrite them per call. Each answer is appended (and flushed to the device) to a
small journal right after its call; every reader lays the journal over its store; the next write of the store folds it in and removes it. A journal exists only
while a step runs, or after one was killed. Private files (600), one JSON object per line.
"""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path

from atomic_write import make_private_dirs
from job_fingerprint import job_fingerprint

READING_NAME = "reading-answers.journal"  # beside the jobs file: reading's facts live in the job history ledger, which is rewritten at the end of the step
_lock = threading.Lock()


def path_for(store: Path) -> Path:
    return Path(store).with_name(Path(store).name + ".journal")


def reading_path(jobs_path: Path) -> Path:
    return Path(jobs_path).with_name(READING_NAME)


def append(journal: Path, record: dict) -> None:
    """One record, durable before this returns. Raises OSError when it cannot be written."""
    data = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
    with _lock:
        make_private_dirs(journal.parent)
        with open(os.open(journal, os.O_RDWR | os.O_CREAT | os.O_APPEND, 0o600), "a+b") as handle:
            size = os.fstat(handle.fileno()).st_size
            if size and os.pread(handle.fileno(), 1, size - 1) != b"\n":
                data = b"\n" + data  # a kill cut the last line: it stays unreadable on its own and does not spoil this one
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())


def records(journal: Path) -> list[dict]:
    """Every whole record, oldest first; a missing journal is empty and a cut line is skipped."""
    try:
        lines = journal.read_bytes().split(b"\n")
    except FileNotFoundError:
        return []
    out = []
    for line in lines:
        try:
            found = json.loads(line)
        except ValueError:
            continue
        if isinstance(found, dict):
            out.append(found)
    return out


def clear(journal: Path) -> None:
    journal.unlink(missing_ok=True)


def overlay(store: Path, entries: dict) -> dict:
    """`entries` of an answer store with its journal laid over them (the same dict, changed). A record with `replace` false never takes the place of a
    stored entry (classification keeps what it has unless the call was a retry)."""
    for record in records(path_for(store)):
        key, entry = record.get("key"), record.get("entry")
        if isinstance(key, str) and isinstance(entry, dict) and (record.get("replace", True) or key not in entries):
            entries[key] = entry
    return entries


def reading_facts(jobs_path: Path) -> dict[str, dict]:
    """{jobId: facts} journaled by reading and not yet in the ledger."""
    return {str(r["jobId"]): r["facts"] for r in records(reading_path(jobs_path)) if r.get("jobId") and isinstance(r.get("facts"), dict)}


def lay_facts(rows: list[dict], facts: dict[str, dict]) -> int:
    """Put journaled facts on the rows they were read from, when the ad text is still the one that was read. Returns how many."""
    laid = 0
    for row in rows:
        found = facts.get(str(row.get("jobId")))
        if found and found.get("_fingerprint") == job_fingerprint(row):
            row["llmFacts"] = found
            laid += 1
    return laid
