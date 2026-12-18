"""The ledger-only ads of the Active list that Re-scrape's backlog group offers to the paid steps (owner decision 2026-11-28, rule A).

Until then the paid steps saw only the job list, the hand-entered jobs and the registered kept ads: an ad that only the ledger holds (a search source's ad
the latest search did not return, scored as a `notFoundThisRun` row so that Active can show it) was never read or engine-filled, so most of the
Strong tier was unverified. Which ads qualify is `run_budget.backlog_candidates`; this module reads the files it needs, writes the id list the steps take
with `--backlog-ids`, and builds the rows. The rows are copies carrying `row_state.BACKLOG_MARK`; nothing is written to the job list, the ledger entry keeps
its own mark, and no scoring input, corpus or other ad's score changes.

Reads only. No model call. Prints nothing of the ad.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import job_history
import kept_ads
import manual_jobs
import pasted_descriptions
import row_state
import run_budget
from atomic_write import write_private_text

ROOT = Path(__file__).resolve().parents[2]
ACTIVE_SCRIPT = "scripts/list-active-groups.js"
# Why the last call of the script gave no list: a fixed code (the run record shows it; the script's own output is never stored).
LAST_FAILURE: str | None = None


def _ask(mode: str, root: Path, runner=None) -> list[dict] | None:
    """The rows `list-active-groups.js <mode>` writes, or None with `LAST_FAILURE` set."""
    global LAST_FAILURE
    LAST_FAILURE = None
    run = runner or (lambda cmd: subprocess.run(cmd, cwd=root, capture_output=True, text=True, timeout=300))
    try:
        done = run(["node", ACTIVE_SCRIPT, "--root", str(root), mode])
        if done.returncode != 0:
            LAST_FAILURE = "script_error"
            return None
        rows = json.loads(done.stdout)
    except subprocess.TimeoutExpired:
        LAST_FAILURE = "timeout"
        return None
    except ValueError:
        LAST_FAILURE = "bad_output"
        return None
    except (OSError, subprocess.SubprocessError):
        LAST_FAILURE = "not_started"
        return None
    if not (isinstance(rows, list) and all(isinstance(r, dict) for r in rows)):
        LAST_FAILURE = "bad_output"
        return None
    return rows


def active_rows(root: Path = ROOT, runner=None) -> list[dict] | None:
    """The Active list as the screen builds it (`list-active-groups.js --detail`, run by Node), or None when it cannot be built (then no backlog ad is a candidate:
    the pass fails closed, it never guesses what Active is)."""
    return _ask("--detail", root, runner)


def protected_ads(root: Path = ROOT, runner=None) -> list[dict] | None:
    """Every Applied, Saved or Keep ad, in Active or in History (`list-active-groups.js --protected`): id, title, company, closed. None when it cannot be built."""
    return _ask("--protected", root, runner)


def protected_rows(group: str | None, jobs_path: Path, ids_path: Path | None, have: set[str]) -> list[dict]:
    """The Applied, Saved and Keep ads that only the ledger holds, for the `protected` pass of reading: no other pass offers them, and the
    backlog leaves out every ad the owner worked on. `have`: the ids the step already holds."""
    return rows(jobs_path, load_ids(ids_path) - have) if group in ("protected", "rank") else []


def select(jobs_path: Path, active: list[dict], manual_path: Path | None = None, kept_path: Path | None = None,
           tiers: tuple[str, ...] = run_budget.BACKLOG_TIERS) -> list[str]:
    """The ids of the backlog candidates (see `run_budget.backlog_candidates`), read from the files in place."""
    ledger = job_history.load(job_history.ledger_path(jobs_path), read_only=True).get("jobs") or {}
    discovered = json.loads(jobs_path.read_text(encoding="utf-8")) if jobs_path.exists() else {"jobs": []}
    in_list = discovered.get("jobs") if isinstance(discovered, dict) else discovered
    list_ids = {str(j.get("jobId")) for j in in_list or [] if isinstance(j, dict)}
    manual = manual_jobs.load(manual_path or manual_jobs.MANUAL_PATH)
    excluded = {str(i) for i in kept_ads.load(kept_path or kept_ads.KEPT_PATH)} | {str(j.get("jobId")) for j in manual}
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(jobs_path))

    def has_text(job_id: str, entry: dict) -> bool:
        return bool((pasted_descriptions.effective({**entry["job"], "jobId": job_id}, overlay).get("description") or "").strip())

    return run_budget.backlog_candidates(active, ledger=ledger, list_ids=list_ids, excluded_ids=excluded, has_text=has_text, tiers=tiers)


def write_ids(path: Path, ids: list[str]) -> None:
    write_private_text(path, json.dumps(ids))


def load_ids(path: Path | None) -> set[str]:
    if not path:
        return set()
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    return {str(i) for i in found} if isinstance(found, list) else set()


def rows(jobs_path: Path, ids: set[str]) -> list[dict]:
    """The scoring-shaped rows of these ledger ads (the ledger's own firstSeen / lastSeen and stored facts), each marked `paidBacklog`, with the owner's pasted
    text as the ad text. An id the ledger does not hold open is dropped. Read only."""
    if not ids:
        return []
    ledger = job_history.load(job_history.ledger_path(jobs_path), read_only=True)
    others = set((ledger.get("jobs") or {}).keys()) - ids  # open_search_rows skips the ads it is told the list holds
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(jobs_path))
    out = job_history.open_search_rows(ledger, others)
    return [pasted_descriptions.effective({**row, row_state.BACKLOG_MARK: True}, overlay) for row in out]


def for_group(group: str | None, jobs_path: Path, ids_path: Path | None) -> list[dict]:
    """The ledger-only rows a paid step adds to its candidates: those of the backlog pass (`--group backlog` with `--backlog-ids`), nothing for any other
    pass or a standalone run. The one place that says which pass offers them."""
    return rows(jobs_path, load_ids(ids_path)) if group in ("backlog", "rank") else []
