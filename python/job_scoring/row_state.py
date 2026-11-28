"""Which rows of the job list the run that wrote it did not find (slices S5d, S5d2).

A row in discovered_jobs.json is one of: found by this run; closed and still shown; or kept open though this run did not find it,
either marked absent or held (its source or board could say nothing). Rows of the last kind must not move anything: no part in the term rarity every other ad is scored with, and no model call in an ordinary run (the
backlog pass of Re-scrape, owner decision 2026-11-28, sends the Strong / Possible ledger-only ads of the Active list on a marked copy: `BACKLOG_MARK`, `no_paid_call`).

Such a row says so itself: `notFoundThisRun`, written by `job_history.apply_run` and by `view_guard.derive_view` from the entry's
`heldRunId == lastImport.runId`. That stamp is on the ledger, so the mark stays right whatever rewrites the view. A ledger whose last
import predates the mark (no `lastImport.marksNotFound`) gives no mark, and nothing counts as held until proven: such a row is
treated as it always was. `isAbsent` and `isStale` are marks of their own. A closed row and a hand-entered row are never counted.
"""

from __future__ import annotations

MARK = "notFoundThisRun"
# The backlog pass of Re-scrape (owner decision 2026-11-28, supersedes the paid-step part of DECISIONS 2026-11-24): a ledger-only ad of the Active list that
# is Strong or Possible and has text is a paid candidate. The mark is put on a COPY of the row by the paid step that selects it (`backlog_rows.py`) and is
# never written; `not_found`, `in_idf_corpus` and the scoring input are unchanged, so no other ad's score moves.
BACKLOG_MARK = "paidBacklog"


def not_found(row: dict) -> bool:
    if row.get("isClosed") or row.get("manualEntry"):
        return False
    return bool(row.get(MARK) or row.get("isAbsent") or row.get("isStale"))


def no_paid_call(row: dict) -> bool:
    """True when no paid step may send this row: it is closed, or this run did not find it, unless the backlog pass selected it (`BACKLOG_MARK`)."""
    return bool(row.get("isClosed")) or (not_found(row) and not row.get(BACKLOG_MARK))


def in_idf_corpus(row: dict) -> bool:
    """Whether a row counts toward term rarity (IDF). A closed ad is a finished listing and a row a run
    did not find is unproven, so neither moves another ad's score; both are still scored. A hand-entered job is
    always in."""
    if row.get("manualEntry"):
        return True
    if row.get("keptRescore"):  # a kept ad outside the list is scored with the run but is no part of its corpus
        return False
    return not row.get("isClosed") and not not_found(row)


def counts(rows: list[dict]) -> dict:
    """How many rows of a view are found, absent, held and closed."""
    out = {"found": 0, "absent": 0, "held": 0, "closed": 0}
    for row in rows:
        if row.get("isClosed"):
            out["closed"] += 1
        elif row.get("isAbsent"):
            out["absent"] += 1
        elif not_found(row):
            out["held"] += 1
        else:
            out["found"] += 1
    return out
