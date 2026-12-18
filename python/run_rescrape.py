#!/usr/bin/env python3
"""One Re-scrape as one background process under one lock: the whole intake of new ads in one manual run.

Order (owner decision 2026-11-23; classification retired 2026-12-10, no classification step any more): discovery; reading, one walk down the job-ops rank (owner spec
2026-12-08): read, and match against the profile when Settings allowQualification is on, the ads at or above Settings minFitScore until Settings
matchTarget are in the main list; a free scoring pass into a scratch file; the job-ops fit score for the ads that have no answer at all (owner decision 2026-12-01; this run's new ads
first, then the Active backlog; a stale answer is never re-paid; only when Settings allowJobopsFit is on); engine fill for the ads that pass the gates and have no
current engine answer (only when Settings allow it); the real scoring. The paid steps run as ordered passes over three priority groups (new ads; existing
Strong / Possible ads; the backlog), so a small limit is spent in that order. The paid steps share ONE run budget set in Settings (runLimitUsd, runLimitAds); the orchestrator reads the real spend from the
AI ledger and passes each step the remainder. A limit stop is a stop point that is counted ("Stopped: <limit>, N ads waiting"), never a failure and
never a silent wait. Re-scrape is manual: independent of `automation.enabled`. No judge.

The browser only starts it and reads its status (scripts/run-rescrape.js), so closing the tab cannot skip scoring.

    run_rescrape.py start --run-id ID --providers P [--country C]    0 ok, 1 failed, 2 bad input, 75 another run holds the lock
    run_rescrape.py start --run-id ID --mode pending                 "Process pending jobs": the same run with no discovery (owner brief 2026-12-09)
    run_rescrape.py start ... --trigger scheduled --schedule-id ID --scheduled-at ISO [--when-budget-used-up free|skip]   a scheduled run (owner brief 2026-12-15)
    run_rescrape.py record-skip --run-id ID --reason CODE --schedule-id ID --scheduled-at ISO [--mode M]   the record of a scheduled occurrence that was not started
    run_rescrape.py reconcile      JSON: is a run alive; marks dead records interrupted; reports a stale commit marker
    run_rescrape.py cancel --run-id ID    JSON: ask a running Re-scrape to stop (S6); takes no lock, writes one small file, changes no data
    run_rescrape.py hold           prints "locked" and keeps the lock until stdin closes; 75 when held (backup restore)

Stdlib only until a step starts: a status poll runs `reconcile`.

Cancel (S6) is cooperative. `cancel` writes `<record>.cancel` and nothing else. This process polls for that file while a step runs,
and sends SIGTERM to the step's own process group (the step has one, so the whole tree can be stopped and the lock is not left with
an orphan). Discovery turns SIGTERM into "stop scraping, save what was collected, change nothing else" (run_discovery.py); it can only be killed
hard when it ignored SIGTERM for CANCEL_GRACE seconds AND the orchestrator wins the "kill" claim, which discovery's "commit" claim
excludes. Scoring writes one file atomically, so SIGTERM at any moment leaves the old file or the new one.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def data_dir() -> Path:
    """The data folder: `<repo>/data`, or HOLOJOB_DATA_DIR (set by the tests, which must never reach the real one)."""
    return Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data")
PY = ROOT / "python"
sys.path.append(str(PY / "job_scoring"))
sys.path.append(str(PY / "job_discovery"))
import pipeline_lock  # noqa: E402
import run_log  # noqa: E402

DISCOVERY = PY / "job_discovery" / "run_discovery.py"
SCORING = PY / "job_scoring" / "run_scoring.py"
EXPIRY = PY / "job_discovery" / "expiry_check.py"  # the free expiry check of ads whose source cannot prove a closure (owner brief 2026-12-11)
# The paid steps (job-ops, reading, engine fill; classification is retired, owner 2026-12-10) share ONE run budget that lives in Settings (runLimitUsd, runLimitAds); the orchestrator
# measures the spend from the AI ledger and passes each step the REMAINDER. No limit is in code. The AI gate still decides every call.
ENRICH = PY / "job_scoring" / "enrich_jobs.py"
ENGINE = PY / "job_scoring" / "engine_missing.py"
JOBOPS = PY / "job_scoring" / "jobops_fit.py"
# The P3 fit assessment is no Re-scrape step any more (owner decision 2026-12-01: job-ops replaces P3; no paid P3 call anywhere). The job-ops fit score IS a
# Re-scrape step (owner decision 2026-12-01, job-ops is the single scoring path): after reading and before the real scoring, for this run's new ads first, then
# the Active ads that have no answer at all. A stale answer (the ad text changed) keeps its score, shows "Stale" and is never re-paid here.
PAID_STEPS = {  # step -> (script attribute, fixed flags, the AI ledger feature it spends under)
    "reading": ("ENRICH", ["--rescrape", "--manual"], "enrichment"),
    "jobops": ("JOBOPS", ["--confirm", "--rescrape"], "jobops-fit"),
    "engine": ("ENGINE", ["--confirm", "--rescrape"], "evidence-matcher"),
}
STEP_WORDS = {"reading": "reading", "fit": "fit assessment", "jobops": "job-ops fit score", "engine": "engine fill"}
LIMIT_WORDS = {  # a stop code as the words the Activity screen may show (run-history.js allows exactly these)
    "run_usd": "run spend limit", "run_ads": "ads-per-run limit", "daily": "daily AI budget", "monthly": "monthly AI budget",
    "call_cap": "paid call limit", "failures": "3 calls in a row failed", "gate": "AI gate refused the next call",
    "unset": "run limit not set in Settings", "engine_not_allowed": "engine fill not allowed in Settings",
    "fit_not_allowed": "fit assessment not allowed in Settings", "jobops_not_allowed": "job-ops fit score not allowed in Settings",
    "not_sent": "nothing could be sent", "no_report": "the step did not report", "safety_cap": "safety cap of ads per run",
}
NOT_SENT_WORDS = {  # why a step could not send (`cause` of its summary line); run-history.js allows exactly these
    "no_active_list": "the Active list could not be built", "no_price": "no price is known for the selected model",
    "no_profile": "there is no profile or intelligence for the privacy scan", "no_model": "no AI model is selected in Settings",
    "no_prompt": "the stored prompt copy is not usable", "matching_setup": "matching could not be set up (profile or model)",
    "engine_setup": "the engine could not be set up", "error": "the step failed with an error",
}
RUN_ID = re.compile(r"^[0-9A-Za-z]{1,32}$")
OUTPUT_TAIL_LINES = 3
CANCEL_POLL_SECONDS = 0.2
CANCEL_GRACE_SECONDS = float(os.environ.get("HOLOJOB_CANCEL_GRACE_SECONDS") or 20)
def skip_reasons() -> dict[str, str]:
    """A skipped scheduled occurrence: fixed code -> the words. Activity reads the same file (src/data/scheduleSkipReasons.json). Read when a skip is written, not at import."""
    return json.loads((ROOT / "src" / "data" / "scheduleSkipReasons.json").read_text(encoding="utf-8"))


PAID_OFF_ISSUE = "Paid budget used up: paid steps skipped"  # the free-steps-only mode of a scheduled run (owner brief 2026-12-15)
RUN_TYPES = {"full": "full", "pending": "pending", "expiry": "expiry"}  # --mode -> the record's `runType` (Activity: Run full pipeline / Process pending jobs / Check expired ads)
FINISHED = ("ok", "waiting", "partial", "failed", "skipped", "interrupted", "cancelled")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def step_commands(args) -> list[tuple[str, list[str]]]:
    discovery = [str(DISCOVERY), "--providers", args.providers, "--run-id", args.run_id]
    if args.country:
        discovery += ["--country", args.country]
    return [("discovery", discovery)]


def _tail(output) -> str:
    output.seek(0)
    lines = output.read().decode("utf-8", "replace").strip().splitlines()
    return " / ".join(lines[-OUTPUT_TAIL_LINES:])


def _start_time(pid: int) -> str | None:
    """Field 22 of /proc/<pid>/stat, so a recycled pid is not mistaken for the process it replaced."""
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19]
    except (OSError, IndexError):
        return None


def descendants(pid: int) -> dict[int, str]:
    """pid -> start time of every process below `pid`, found by parent links in /proc. Catches a child that left the step's group."""
    parent_of: dict[int, int] = {}
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit():
            try:
                parent_of[int(entry.name)] = int(entry.joinpath("stat").read_text().rsplit(")", 1)[1].split()[1])
            except (OSError, IndexError, ValueError):
                continue
    found: dict[int, str] = {}
    frontier = [pid]
    while frontier:
        parent = frontier.pop()
        for child, owner in parent_of.items():
            if owner == parent and child not in found:
                started = _start_time(child)
                if started:
                    found[child] = started
                    frontier.append(child)
    return found


def _signal_group(pgid: int, sig: int) -> None:
    try:
        os.killpg(pgid, sig)
    except (ProcessLookupError, PermissionError):
        pass


def _signal_tree(pgid: int, tree: dict[int, str], sig: int) -> None:
    """The step's group, then any known descendant that is still the same process."""
    _signal_group(pgid, sig)
    for pid, started in tree.items():
        if _start_time(pid) == started:
            try:
                os.kill(pid, sig)
            except (ProcessLookupError, PermissionError):
                pass


def wait_for_step(proc: subprocess.Popen, record: dict, name: str) -> tuple[int, bool, bool]:
    """Wait for the step, watching for a cancel request. Returns (exit code, SIGTERM was sent, it was killed hard).

    On a request: SIGTERM to the step's group and every descendant. If the step is still there after CANCEL_GRACE_SECONDS, SIGKILL,
    but for discovery only after winning the "kill" claim, which it cannot win once discovery holds "commit" (its import is then
    running and is waited for). When the step is gone, whatever of its tree is left is killed, so no child outlives a cancelled run
    and none keeps the lock.
    """
    signalled_at: float | None = None
    killed = False
    tree: dict[int, str] = {}
    while True:
        try:
            code = proc.wait(timeout=CANCEL_POLL_SECONDS)
            break
        except subprocess.TimeoutExpired:
            pass
        if not run_log.cancel_requested(record):
            continue
        if signalled_at is None:
            signalled_at = time.monotonic()
            tree = descendants(proc.pid)
            run_log.event(record, "cancel_signal", step=name)
            _signal_tree(proc.pid, tree, signal.SIGTERM)
            continue
        tree.update(descendants(proc.pid))
        if not killed and time.monotonic() - signalled_at > CANCEL_GRACE_SECONDS:
            if name == "discovery" and not run_log.claim(record, "kill"):
                continue  # it holds "commit": its import is running; wait for it
            killed = True
            run_log.event(record, "cancel_kill", step=name)
            _signal_tree(proc.pid, tree, signal.SIGKILL)
    if signalled_at is not None:
        _signal_tree(proc.pid, tree | descendants_left(tree), signal.SIGKILL)
    return code, signalled_at is not None, killed


def descendants_left(tree: dict[int, str]) -> dict[int, str]:
    return {pid: started for pid, started in tree.items() if _start_time(pid) == started}


def _summary_of(output) -> dict | None:
    """The one JSON line a paid step prints last ({"step": name, ...counts and a fixed stop code}); None when it printed none."""
    output.seek(0)
    for line in reversed(output.read().decode("utf-8", "replace").strip().splitlines()):
        if not line.startswith("{"):
            continue
        try:
            found = json.loads(line)
        except ValueError:
            continue
        if isinstance(found, dict) and isinstance(found.get("step"), str):
            return found
    return None


def run_step(record: dict, name: str, cmd: list[str], lock: pipeline_lock.Lock) -> tuple[dict, bool, dict | None]:
    """Run one step, holding the lock with it. Returns the record as it now stands on disk, whether the step succeeded, and (a paid step) its summary.

    The step's output goes to an unnamed temp file, not a pipe: no reader can go away and kill it with EPIPE.
    A Re-scrape is a manual action: every step runs with the manual AI trigger, whatever `automation.enabled` says.
    """
    step = {"name": name, "status": "running", "startedAt": _now(), "finishedAt": None, "exitCode": None}
    record.setdefault("steps", []).append(step)
    run_log.save(record)
    run_log.event(record, "step_start", step=name)
    with tempfile.TemporaryFile() as output:
        proc = subprocess.Popen(
            [sys.executable, *cmd], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
            pass_fds=(lock.fd,), env={**lock.child_env(), "PYTHONIOENCODING": "utf-8", "HOLOJOB_AI_TRIGGER": "manual"},
            start_new_session=True,  # its own group: a cancel can stop the step and everything it started, and nothing else
        )
        code, signalled, killed = wait_for_step(proc, record, name)
        tail = _tail(output) if code != 0 else ""
        summary = _summary_of(output) if (name in PAID_STEPS or name in ("fit-line", "expiry")) and code == 0 else None

    # Discovery wrote to the record meanwhile; only one process writes it at a time, and now it is this one again.
    fresh = run_log.find_record(record["runId"]) or record
    step = next(s for s in reversed(fresh.get("steps") or [step]) if s["name"] == name)
    # Stopped by a cancel is its own outcome: the code is 76 (discovery saved the ads it had collected and changed nothing else) or a signal (-15, -9).
    stopped = signalled and (code == run_log.EXIT_CANCELLED or code < 0)
    step.update(status="ok" if code == 0 else "cancelled" if stopped else "failed", finishedAt=_now(), exitCode=code)
    if killed and stopped:
        fresh.setdefault("cancel", {"requestedAt": run_log.cancel_info(fresh).get("requestedAt"), "outcome": "stopped_nothing_imported"})
    if code != 0 and not stopped:
        message = f"{name} failed with exit code {code}" + (f": {tail}" if tail else "")
        run_log.add_issue(fresh, "error", message)
        run_log.event(fresh, "error", step=name, message=message)
    run_log.save(fresh)
    run_log.event(fresh, "step_end", step=name, status=step["status"], exitCode=code)
    return fresh, code == 0, summary


# --- the paid steps and their one budget ------------------------------------------------------------------------------------------------------------
# The priority across steps (owner decision 2026-11-23): the same shared budget is spent on three groups in this order, as ordered passes over the same steps.
# The P3 fit assessment step is gone (owner decision 2026-12-01); the classification step is gone too (owner decision 2026-12-10).
# The job-ops step (owner decision 2026-12-01) takes this run's new ads first and the older Active ads with no answer at all last; the `existing` pass has none
# (the old Fit Score's Strong / Possible is no selection for it: every Active ad without an answer is a candidate in the backlog pass).
# Job-ops first, new ads first (owner decisions 2026-12-02): within each group the ad with ad text that the free steps did not exclude gets its job-ops fit score first
# (the cheapest paid step; the list is ordered by it), then reading (every group, the existing pass included) goes only to the ads at or above Settings minFitScore (the "fit line", the free
# `fit-line` step, once per group after its job-ops pass).
# Reading is a walk down the job-ops rank of the whole Active list (`rank`, owner spec 2026-12-08, replaces the reading ceiling and reading's per-group
# passes): it reads and, when Settings allow it, matches each ad against the profile, until Settings matchTarget ads are in the main list or none above the
# line is left. It runs twice, in the places reading had: once after this run's new ads are scored, so they are read before the backlog gets any job-ops,
# and once after the backlog is scored, when only the newly scored ads can cost anything. Both share one safety cap. Engine fill, when Settings allow it,
# comes last in each group. The paid steps still share ONE budget.
# Before all of it (owner decision 2026-12-05): the Applied, Saved and Keep ads without a job-ops score, as their own `protected` pass; no other pass takes them.
STEP_PASSES = (
    ("protected", "jobops"), ("protected", "reading"),
    ("new", "jobops"), ("rank", "reading"),
    ("backlog", "jobops"), ("rank", "reading"),
    ("protected", "engine"), ("new", "engine"), ("existing", "engine"), ("backlog", "engine"),
)
LINE_GROUPS = ("protected", "new", "backlog", "rank")  # the groups whose reading is limited to the ads at or above the fit line
GROUP_WORDS = {"protected": "Applied, Saved and Keep ads", "new": "new ads", "existing": "existing Strong/Possible ads", "backlog": "backlog", "rank": "down the rank"}
SKIP_GROUP = "all"  # a step skipped for every group at once (no limit set, engine fill not allowed)


def _why_no_list(budget) -> str:
    """" (code)" after "the Active list could not be built", or nothing when the code is not known."""
    code = getattr(budget, "list_failure", None)
    return f" ({code})" if code else ""


class PaidBudget:
    """The run's one budget for job-ops, reading, matching and engine fill. Settings hold the limits; the AI ledger holds what was spent.

    Nothing here is trusted from a step's own print: before each step the spend and the distinct ads so far are read from the ledger (rows since the
    run began, the three paid features), and the step gets the remainder as flags. The imports are lazy: `reconcile` stays stdlib-only.
    """

    DONE_KEY = {"reading": "read", "fit": "assessed", "jobops": "scored", "engine": "filled"}
    paid_off: str | None = None  # a scheduled run's free-steps-only mode: the stop code (daily / monthly) every paid pass is skipped with (set by `intake`)

    def __init__(self, record: dict, scratch: Path):
        sys.path.append(str(PY / "llm"))
        import ai_gate  # noqa: PLC0415
        import run_budget  # noqa: PLC0415

        settings = ai_gate.load_settings()
        self.rb = run_budget
        self.limits = ai_gate.run_limits(settings)  # (USD, ads) or None: not set, so the paid steps spend nothing
        self.engine_allowed = ai_gate.engine_fill_allowed(settings)
        self.jobops_allowed = ai_gate.jobops_fit_allowed(settings)
        self.active_file = scratch / "active-rows.json"  # the Active list's rows (ids, group, history state), for the job-ops backlog pass
        self.active_ok = False
        self.fit_allowed = False  # P3 is unplugged (owner 2026-12-01): no fit step, the backlog uses BACKLOG_TIERS
        self.min_fit = ai_gate.min_fit_score(settings)  # the fit line: Settings minFitScore, never a number in code
        self.match_target = ai_gate.match_target(settings)  # the walk's end: Settings matchTarget
        self.qualify_allowed = ai_gate.qualification_allowed(settings)  # matching sends candidate data: the owner's switch
        import qualification  # noqa: PLC0415 - lazy: `reconcile` stays stdlib-only
        self.walk_left = qualification.max_ads_per_run()  # the safety cap the run's two walks share
        self.fit_line: dict[str, dict] = {}  # per group: the line, whether it applied, the ads that carry a score and those at or above it
        self.run_start = record["startedAt"]
        self.started = datetime.fromisoformat(self.run_start)
        self.counted = scratch / "counted-ads.json"
        self.backlog_file = scratch / "backlog-ads.json"
        self.reading_backlog_file = scratch / "backlog-ads-reading.json"  # reading's own offer (every open Active ad; the fit line is its gate)
        self.backlog_count: int | None = None  # ledger-only ads of the Active list offered to the backlog pass; None = not asked
        self.groups: dict[str, dict[str, dict]] = {}
        self.protected_file = scratch / "protected-ads.json"
        self.excluded_file = scratch / "muted-ads.json"  # the ads of muted companies: left out of every paid step (prepare_excluded)
        self.protected: set[str] = set()  # job-ops and engine fill: their `protected` pass
        self.first_file = scratch / "first-ads.json"
        self.window_excluded_file = scratch / "window-excluded-ads.json"  # Rejected, closed and expired ads: no new read or match (prepare_window_excluded)
        self.first: set[str] = set()  # reading: its `protected` pass, scored or not
        self.refused: dict[str, set[str]] = {}  # per step: ads its privacy check did not send

    def prepare_protected(self) -> None:
        """The Applied, Saved and Keep ads that go first, less those the last list shows closed or Blocked. Ids only.

        Reading takes all of them first (owner decision 2026-12-08). Job-ops and engine fill take first those without a job-ops score
        (current or stale) and every hand-entered one; a scraped ad that has a score stays in its usual pass there."""
        import jobops_fit  # noqa: PLC0415 - lazy: `reconcile` stays stdlib-only

        if not self.active_ok:  # the Active list could not be built: no `protected` pass (the backlog warning already says so)
            return
        prior = self.rb.prior_view(data_dir() / "jobs" / "scored_jobs.json")
        done = jobops_fit.stored_job_ids(jobops_fit.read_store(data_dir() / "cache" / "jobops-fit.json"))
        active = json.loads(self.active_file.read_text(encoding="utf-8"))
        mine = self.rb.protected_ids(active)
        hand = {str(r.get("id")) for r in active if r.get("manualEntry")} & mine
        self.first = {i for i in mine if not self.rb.is_blocked(prior.get(i)) and not (prior.get(i) or {}).get("isClosed")}
        self.protected = self.first & ((mine - done) | hand)
        for path, ids in ((self.protected_file, self.protected), (self.first_file, self.first)):
            path.write_text(json.dumps(sorted(ids)), encoding="utf-8")
            os.chmod(path, 0o600)

    def prepare_excluded(self, record: dict) -> None:
        """Owner brief 2026-12-10 (mute): the ads of a muted company are left out of every paid step, so a new ad of one is turned away before any paid step. The ids go to a file
        the steps read through `HOLOJOB_EXCLUDED_IDS` (`run_budget.excluded_ids`). **Applied, Saved and Keep ads and hand-entered ones are taken out of that list first**: the Active
        list still carries them (the screen's own function keeps a protected ad of a muted company), so `ownerProtected` names them. If the Active list could not be built the
        protected ads are not known, so nothing is excluded and the record says so (an ad is never left out on a guess). Counts only in the record; no title, no company."""
        import company_mutes  # noqa: PLC0415 - lazy, like the other job_discovery modules here

        keys = company_mutes.muted_keys()
        if not keys:
            return
        if not self.active_ok:
            run_log.add_issue(record, "warning", f"Muted companies: the Active list could not be built{_why_no_list(self)}, so the protected ads are not known and no muted company's ads were left out of the paid steps this run")
            return
        try:
            ledger = _ledger_document(data_dir() / "jobs" / "job_history.json").get("jobs") or {}
        except (OSError, ValueError):
            ledger = {}
        active = json.loads(self.active_file.read_text(encoding="utf-8"))
        ids = company_mutes.excluded_ids(ledger, self.rb.protected_ids(active), keys)
        self.excluded_file.write_text(json.dumps(sorted(ids)), encoding="utf-8")
        os.chmod(self.excluded_file, 0o600)
        os.environ[self.rb.EXCLUDED_ENV] = str(self.excluded_file)  # the steps inherit it (`pipeline_lock.child_env` starts from os.environ)
        record["mutedCompanies"] = {"companies": len(keys), "adsLeftOut": len(ids)}

    def prepare_window_excluded(self, record: dict) -> None:
        """Owner decision 2026-12-14: the Matching walk and the Recommended window are one rule. An ad the window leaves out for its state (Rejected, closed, expired:
        `windowExcluded` of `list-active-groups.js --detail`, the screen's own `windowExclusionOf`) is read and matched by no step of this run and takes no place of the walk's target.
        The ids go to a file the reading step reads through `HOLOJOB_WINDOW_EXCLUDED_IDS` (`run_budget.window_excluded_ids`). Applied, Saved and Keep ads are never named
        (the writer's `windowExcluded` is null for them). Without the Active list nothing is left out and the record says so. The count goes in the record."""
        if not self.active_ok:
            run_log.add_issue(record, "warning", f"Recommended window: the Active list could not be built{_why_no_list(self)}, so Rejected, closed and expired ads were not left out of reading and matching this run")
            return
        active = json.loads(self.active_file.read_text(encoding="utf-8"))
        ids = {str(r.get("id")) for r in active if r.get("windowExcluded")}
        self.window_excluded_file.write_text(json.dumps(sorted(ids)), encoding="utf-8")
        os.chmod(self.window_excluded_file, 0o600)
        os.environ[self.rb.WINDOW_EXCLUDED_ENV] = str(self.window_excluded_file)  # the steps inherit it (`pipeline_lock.child_env` starts from os.environ)
        record["windowExcluded"] = {"ads": len(ids), "rejected": sum(1 for r in active if r.get("windowExcluded") == "rejected"),
                                    "closedOrExpired": sum(1 for r in active if r.get("windowExcluded") in ("closed", "expired"))}

    def first_pass(self, name: str) -> tuple[set[str], Path]:
        """(the ids of the step's `protected` pass, the file that names them)."""
        return (self.first, self.first_file) if name == "reading" else (self.protected, self.protected_file)

    list_failure: str | None = None  # backlog_rows.LAST_FAILURE of the failed call

    def prepare_backlog(self, record: dict) -> None:
        """Owner decision 2026-11-28 (rule A): the backlog pass also offers the ledger-only ads of the Active list. The Active list is the screen's own function
        (`scripts/list-active-groups.js --detail`, run once here, after discovery); the steps only get the ids. If it cannot be built the pass offers none of them
        and says so: it never guesses what Active is."""
        import backlog_rows  # noqa: PLC0415 - lazy: `reconcile` stays stdlib-only

        active = backlog_rows.active_rows(ROOT)
        if active is None:
            self.backlog_count = None
            self.list_failure = backlog_rows.LAST_FAILURE
            run_log.add_issue(record, "warning", f"Backlog: the Active list could not be built{_why_no_list(self)}, so the ledger-only ads were not offered to the paid steps this run")
            return
        backlog_rows.write_private_text(self.active_file, json.dumps(active))  # ids, group and history state only; mode 600 like the id lists
        self.active_ok = True
        tiers = self.rb.BACKLOG_TIERS  # the old Fit Score's Strong / Possible (fitTier.js listGroupOf); P3 no longer selects
        ids = backlog_rows.select(data_dir() / "jobs" / "discovered_jobs.json", active, tiers=tiers)
        backlog_rows.write_ids(self.backlog_file, ids)
        backlog_rows.write_ids(self.reading_backlog_file, backlog_rows.select(data_dir() / "jobs" / "discovered_jobs.json", active, tiers=self.rb.READING_BACKLOG_TIERS))
        self.backlog_count = len(ids)

    def usd_left(self) -> float | None:
        """What the run may still spend, or None when no limit is set."""
        if self.limits is None:
            return None
        return max(0.0, self.limits[0] - self.rb.usage_since(self.started)[0])

    def flags(self, group: str, name: str = "") -> list[str]:
        """The remainder of the run's budget and the priority group as the flags of the next step. Unset limits pass no limit flag: the step then finds
        them unset itself and only counts."""
        offer = self.reading_backlog_file if name == "reading" else self.backlog_file
        extra = ["--backlog-ids", str(offer)] if group in ("backlog", "rank") and self.backlog_count is not None else []
        if name == "reading" and self.qualify_allowed:
            extra = [*extra, "--qualify"]
        if name == "reading" and group == "rank":
            extra = [*extra, "--walk-cap", str(self.walk_left)]
        first, first_file = self.first_pass(name)
        if first:
            extra = [*extra, "--protected-ids", str(first_file)]
        if self.limits is None:
            return ["--group", group, *extra]
        usd, ads = self.rb.usage_since(self.started)
        self.counted.write_text(json.dumps(sorted(ads)), encoding="utf-8")
        os.chmod(self.counted, 0o600)
        return ["--max-usd", f"{max(0.0, self.limits[0] - usd):.6f}", "--max-ads", str(max(0, self.limits[1] - len(ads))),
                "--run-start", self.run_start, "--counted-ids", str(self.counted), "--group", group, *extra]

    def note(self, name: str, group: str, summary: dict | None) -> int:
        """What one step did for one group: counts, its spend and the distinct ads it handled (from the ledger), and a fixed stop code. Returns what it did."""
        if summary is None:
            return 0
        usd, ads = self.rb.usage_since(self.started, features=(PAID_STEPS[name][2], *(("qualification",) if name == "reading" else ())))

        def count(key):
            value = summary.get(key)
            return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0

        stopped = summary.get("stopped")
        if isinstance(summary.get("refusedIds"), list):
            self.refused.setdefault(name, set()).update(str(i) for i in summary["refusedIds"])
        waiting = None if summary.get("waiting") is None else count("waiting")  # null: the step could not tell how many wait
        done = count(self.DONE_KEY[name])
        before = self.groups.get(group, {}).get(name) or {}  # reading's second walk adds to the first
        if group == "rank":
            self.walk_left = max(0, self.walk_left - count("sent"))
        # `spentUsd` and `ads` are the step's feature totals for the whole run so far (the ledger has no group); the counts are this pass's
        self.groups.setdefault(group, {})[name] = {"candidates": count("candidates"), "done": done + before.get("done", 0),
                                                   "failed": count("failed") + before.get("failed", 0), "waiting": waiting,
                                                   "stopped": stopped if stopped in self.rb.STOP_CODES else None, "spentUsd": round(usd, 4), "ads": len(ads),
                                                   **{key: count(key) for key in ("belowLine", "inList", "target", "matchingOff") if key in summary},
                                                   **({"matched": count("matched") + before.get("matched", 0)} if "matched" in summary else {}),
                                                   **({"cause": summary["cause"]} if stopped == self.rb.STOP_NOT_SENT and summary.get("cause") in NOT_SENT_WORDS else {})}
        return done

    def skipped(self, name: str, code: str, group: str = SKIP_GROUP, cause: str | None = None) -> None:
        if name in self.groups.get(group, {}):  # the second walk did not run: the first one's counts stay
            self.groups[group][name]["stopped"] = self.groups[group][name]["stopped"] or code
            return
        self.groups.setdefault(group, {})[name] = {"candidates": 0, "done": 0, "failed": 0, "waiting": None, "stopped": code, "spentUsd": 0.0, "ads": 0, **({"cause": cause} if cause else {})}

    def no_report(self, name: str, group: str) -> None:
        """A paid step ended well but printed no summary: never a silent step."""
        self.skipped(name, self.rb.STOP_NO_REPORT, group)

    def finish(self, record: dict) -> int:
        """Write the run's one paid block and one issue per stopped step and group. Returns how many ads wait."""
        usd, ads = self.rb.usage_since(self.started)
        steps = [(group, name, step) for group, named in self.groups.items() for name, step in named.items()]
        waiting = sum(step["waiting"] or 0 for _, _, step in steps)
        # A step that could not say how many wait (it could not send, reported nothing, or had no budget left to count with) still leaves work undone; a step
        # skipped for an unset limit or a switched-off engine fill is a known state of Settings, not a limit that stopped work.
        unknown = bool(self.paid_off) or any(step["waiting"] is None and step["stopped"] in (self.rb.STOP_NOT_SENT, self.rb.STOP_NO_REPORT, self.rb.STOP_RUN_USD, self.rb.STOP_RUN_ADS)
                                             for _, _, step in steps)
        record["paid"] = {"limits": None if self.limits is None else {"usd": self.limits[0], "ads": self.limits[1]},
                          "spentUsd": round(usd, 4), "ads": len(ads), "waiting": waiting, "unknownWaiting": unknown, "groups": self.groups,
                          "backlogLedgerOnly": self.backlog_count, **({"fitLine": self.fit_line} if self.fit_line else {}),
                          "refused": {step: sorted(ids) for step, ids in self.refused.items() if ids}}
        for group, name, step in steps:
            if not step["stopped"]:
                continue
            tail = f", {step['waiting']} ads waiting" if step["waiting"] is not None else ""
            if "target" in step:
                # The walk down the rank counts what is still missing to reach the target (at most the unread ads left), not a queue of ads that wait.
                tail = f", {max(0, step['target'] - step.get('inList', 0))} short of the target"
            where = f", {GROUP_WORDS[group]}" if group in GROUP_WORDS else ""
            cause = f": {NOT_SENT_WORDS[step['cause']]}" if step.get("cause") else ""
            run_log.add_issue(record, "warning", f"Stopped: {LIMIT_WORDS[step['stopped']]}{cause}{tail} ({STEP_WORDS[name]}{where})")
        return waiting


def run_expiry(record: dict, budget: "PaidBudget", lock: pipeline_lock.Lock) -> dict:
    """The expiry check (expiry_check.py): free HTTP reads, no model. Before any walk, so a place it frees is refilled by the walk of the same run. It needs the Active
    list (the Recommended window and the Saved and Keep ads are its candidates); without it nothing is checked and the record says so. A failed step is an issue, never a
    reason to stop the run."""
    if run_log.cancel_requested(record):
        run_log.event(record, "step_skipped", step="expiry", reason="cancelled")
        return record
    if not budget.active_ok:
        run_log.event(record, "step_skipped", step="expiry", reason="no_active_list")
        run_log.add_issue(record, "warning", f"Expiry check: the Active list could not be built{_why_no_list(budget)}, so no ad was checked this run")
        return record
    record, _, summary = run_step(record, "expiry", [str(EXPIRY), "--active-json", str(budget.active_file)], lock)
    if summary:
        record["expiry"] = {key: value for key, value in summary.items() if key != "step"}
        run_log.save(record)
    return record


def expiry_only(record: dict, lock: pipeline_lock.Lock) -> tuple[dict, bool]:
    """\"Check expired ads\" (--mode expiry): the expiry check alone, then the free scoring so the list shows what it closed. No discovery, no paid step."""
    with tempfile.TemporaryDirectory(prefix="holojob-expiry-") as scratch:
        budget = PaidBudget(record, Path(scratch))
        budget.prepare_backlog(record)
        record = run_expiry(record, budget, lock)
    if (record.get("expiry") or {}).get("closed") and not run_log.cancel_requested(record):
        record, succeeded, _ = run_step(record, "scoring", [str(SCORING)], lock)
        return record, succeeded
    return record, True


def intake(record: dict, lock: pipeline_lock.Lock, paid_off: str | None = None) -> tuple[dict, bool, bool]:
    """After a good discovery: the paid steps as ordered passes over three priority groups (new ads, existing Strong / Possible ads, the backlog), a free
    scoring pass for the engine to read, and the real scoring. Returns (the record, the final scoring succeeded, a paid step failed).

    The one budget is spent in the order of the groups: a small limit goes to this run's new ads, then to the Strong and Possible ads already listed, and only
    then to the old backlog. A limit stop is not a failure: the pass ends, the ads of that group left are counted (so the record says which group
    waits), and the next pass still runs with what is left, which may be nothing. A paid step that fails adds an issue and the run goes on to scoring. The engine
    plans from a scored list (its score, requirements and gates), so it reads a scratch scoring written beside the real one, never `scored_jobs.json`: the
    pre-re-score backups are not used up and the list the owner sees changes only once, at the end. The scratch scoring is redone only when a step changed
    what scoring reads (an ad read) since the last one.

    `paid_off` ("daily" or "monthly") is a scheduled run's free-steps-only mode (owner brief 2026-12-15): the paid budget is used up, so every paid pass is skipped,
    once, with that stop code; the order of the passes is untouched, and the expiry check, the free steps and the real scoring still run. What waits shows as waiting.
    """
    paid_failed = False
    with tempfile.TemporaryDirectory(prefix="holojob-rescrape-") as scratch:
        budget = PaidBudget(record, Path(scratch))
        if paid_off:
            budget.paid_off = {"daily": budget.rb.STOP_DAILY, "monthly": budget.rb.STOP_MONTHLY}[paid_off]
        budget.prepare_backlog(record)
        record = run_expiry(record, budget, lock)  # free, before any walk: an ad it closes leaves the lists the passes below are given
        if (record.get("expiry") or {}).get("closed"):
            budget.prepare_backlog(record)
        budget.prepare_protected()
        budget.prepare_excluded(record)
        budget.prepare_window_excluded(record)
        scored_view = Path(scratch) / "scored-for-engine.json"
        view_ready = False
        stale = True  # the view must be (re)made before the next engine pass
        fit_state: dict[str, bool] = {}  # per group: True ids written, the line applies; False no line (job-ops cannot run, or the step could not tell)
        for group, name in STEP_PASSES:
            if group == "protected" and not budget.first_pass(name)[0]:
                continue
            if run_log.cancel_requested(record):
                run_log.event(record, "step_skipped", step=name, reason="cancelled")
                continue
            if budget.paid_off:  # free steps only: no paid pass, no scratch scoring for one, no fit line for a reading that will not run
                if name not in budget.groups.get(SKIP_GROUP, {}):
                    budget.skipped(name, budget.paid_off)
                    run_log.event(record, "step_skipped", step=name, reason="paid_budget_used_up")
                continue
            if name in ("engine", "jobops"):  # both read the scored view and send candidate data, so both need the owner's switch in Settings
                allowed, refused = ((budget.engine_allowed, budget.rb.STOP_ENGINE_NOT_ALLOWED) if name == "engine"
                                    else (budget.jobops_allowed, budget.rb.STOP_JOBOPS_NOT_ALLOWED))
                code = (budget.rb.STOP_UNSET if budget.limits is None else None if allowed else refused)
                if code:  # the same for every group: recorded once
                    if name not in budget.groups.get(SKIP_GROUP, {}):
                        budget.skipped(name, code)
                        run_log.event(record, "step_skipped", step=name, reason="run_limit_not_set" if code == budget.rb.STOP_UNSET else code)
                    continue
                if name == "jobops" and group == "backlog" and not budget.active_ok:  # the Active list is the screen's own: never guessed
                    budget.skipped(name, budget.rb.STOP_NOT_SENT, group, cause="no_active_list")
                    run_log.event(record, "step_skipped", step=name, reason="no_active_list")
                    continue
                if budget.usd_left() <= 0:  # nothing is left to spend: the pass cannot even plan without a scoring pass, which is not worth running
                    budget.skipped(name, budget.rb.STOP_RUN_USD, group)
                    run_log.event(record, "step_skipped", step=name, reason="budget_used_up")
                    continue
                # One scratch scoring before the first job-ops pass (it holds the place, regional and closed blocks the selection needs) and no second one for job-ops:
                # reading changes nothing the job-ops selection reads. Engine fill plans from what reading changed, so it re-prepares when stale.
                if not view_ready or (name == "engine" and stale):
                    record, view_ready, _ = run_step(record, "scoring-prepare", [str(SCORING), "--output", str(scored_view)], lock)
                    stale = not view_ready
                    paid_failed = paid_failed or (not view_ready and not run_log.cancel_requested(record))
                if not view_ready:
                    run_log.event(record, "step_skipped", step=name, reason="no_scored_view")
                    continue
            extra: list[str] = []
            if name == "reading" and group in LINE_GROUPS:
                fit_ids = Path(scratch) / f"fit-line-{group}.json"
                rank_ids = Path(scratch) / f"reading-rank-{group}.json"
                if group not in fit_state or group == "rank":  # the fit line, once per group (again for the second walk: more ads have a score): local, sends nothing
                    fit_state[group] = False
                    # Free, so it runs whenever stored job-ops answers can exist, even with job-ops off or no limit set: reading is gated by the stored score. With no
                    # scratch scoring yet (job-ops did not run, so no pass made one) the last real list carries the stored scores: no new score can exist this run.
                    scored_for_line = scored_view if view_ready else data_dir() / "jobs" / "scored_jobs.json"
                    record, ok, line = run_step(record, "fit-line", [str(JOBOPS), "--emit-fit-ids", str(fit_ids), "--min-fit-score", str(budget.min_fit),
                                                                    "--emit-reading-ids", str(rank_ids),
                                                                    *(["--active-json", str(budget.active_file)] if budget.active_ok else []),
                                                                    "--scored", str(scored_for_line), "--group", group, "--run-start", budget.run_start,
                                                                    *(["--protected-ids", str(budget.first_file)] if budget.first else [])], lock)
                    fit_state[group] = bool(ok and line and line.get("applied") is True)
                    budget.fit_line[group] = {"line": budget.min_fit, "applied": fit_state[group], "scored": int((line or {}).get("scored") or 0),
                                              "atOrAbove": int((line or {}).get("atOrAbove") or 0)}
                if fit_state[group]:
                    extra = ["--only-ids", str(fit_ids), *(["--rank-ids", str(rank_ids), "--target", str(budget.match_target)] if group == "rank" else [])]
                elif name == "reading":
                    # Reading is gated by the job-ops score alone (owner 2026-12-06): with no line to apply (job-ops off, no stored answers) no ad has a score
                    # that clears it, so nothing is read (`--no-fit-line`).
                    extra = ["--no-fit-line"]
            script, fixed, _ = PAID_STEPS[name]
            cmd = [str(globals()[script]), *fixed, *budget.flags(group, name), *extra]
            if name == "engine":
                cmd += ["--jobs", str(scored_view)]
            elif name == "jobops":  # the scratch scoring holds this run's new ads; the real list does not yet
                cmd += ["--scored", str(scored_view), "--ledger-jobs", str(data_dir() / "jobs" / "discovered_jobs.json")] + (["--active-json", str(budget.active_file)] if group == "backlog" else [])
            record, ok, summary = run_step(record, name, cmd, lock)
            if summary is None and ok:
                budget.no_report(name, group)
            elif budget.note(name, group, summary) and name not in ("engine", "jobops"):
                stale = True  # an ad was read: the engine and the real scoring read that (the engine's and job-ops' answers change nothing the scratch scoring reads)
            paid_failed = paid_failed or (not ok and not run_log.cancel_requested(record))
        succeeded = True
        if not run_log.cancel_requested(record):
            record, succeeded, _ = run_step(record, "scoring", [str(SCORING)], lock)
        else:
            run_log.event(record, "step_skipped", step="scoring", reason="cancelled")
        budget.finish(record)
    return record, succeeded, paid_failed


def start(args) -> int:
    """One run. `--mode full` (default) is today's Re-scrape: discovery, then `intake`. `--mode pending` is the same run with NO discovery: it skips the
    "nothing imported, so no scoring" gate that only a discovery can raise, needs no providers, and runs `intake` unchanged (same passes in the same order,
    both walks, one shared budget from Settings, final scoring), under the same lock, record, event log and cancel. One orchestrator, two entry modes."""
    mode = getattr(args, "mode", "full") or "full"
    trigger = getattr(args, "trigger", "manual") or "manual"  # the RECORD's trigger only: every step still runs with the manual AI trigger (the automation switch is not read)
    if not RUN_ID.match(args.run_id):
        print("Bad run id", file=sys.stderr)
        return 2
    if mode not in RUN_TYPES or (mode == "full" and not args.providers):
        print("Bad mode, or no providers for a full run", file=sys.stderr)
        return 2
    if trigger not in ("manual", "scheduled") or (trigger == "scheduled" and not (run_log.SCHEDULE_ID.match(getattr(args, "schedule_id", None) or "") and getattr(args, "scheduled_at", None))):
        print("Bad trigger, or a scheduled run without its schedule id and time", file=sys.stderr)
        return 2
    lock = pipeline_lock.acquire()
    if lock is None:
        print(pipeline_lock.BUSY_MESSAGE, file=sys.stderr)
        return pipeline_lock.EXIT_LOCKED
    try:
        run_log.sweep_interrupted()
        record = run_log.new_record(args.run_id, trigger)
        record["orchestrator"] = "rescrape"  # the only run a cancel may address
        record["runType"] = RUN_TYPES[mode]
        paid_off = None
        if trigger == "scheduled":
            run_log.set_schedule(record, args.schedule_id, args.scheduled_at, getattr(args, "schedule_name", None))
            # Decided here, holding the lock, from the same totals the gate uses: no gap between the check and the run. Expiry is free and never affected.
            if mode in ("full", "pending"):
                sys.path.append(str(PY / "llm"))
                import ai_gate  # noqa: PLC0415 - lazy: `reconcile` stays stdlib-only
                paid_off = ai_gate.budget_used_up()
            if paid_off and (mode == "pending" or getattr(args, "when_budget_used_up", "free") == "skip"):
                return finish_skipped(record, "budget_used_up_pending" if mode == "pending" else "budget_used_up", mode)
            if paid_off:
                record["schedule"]["freeOnly"] = paid_off
                run_log.add_issue(record, "warning", PAID_OFF_ISSUE)
        if run_log.save(record) is None:
            print("Cannot write the run record; nothing started.", file=sys.stderr)
            return 1
        run_log.event(record, "run_start", trigger=trigger, mode=mode)
        succeeded = True
        paid_failed = False
        try:
            if mode == "expiry":
                run_log.event(record, "step_skipped", step="discovery", reason="not_requested")
                record, succeeded = expiry_only(record, lock)
            elif mode == "pending":
                # No discovery: the ledger and the list stay as they are, and the paid passes work on what is already there. Nothing was "imported", so the
                # gate that skips scoring after an empty discovery does not apply; a cancel can only stop the paid steps and the scoring.
                run_log.event(record, "step_skipped", step="discovery", reason="not_requested")
                record, succeeded, paid_failed = intake(record, lock, paid_off)
            for name, cmd in (step_commands(args) if mode == "full" else []):  # discovery
                record, succeeded, _ = run_step(record, name, cmd, lock)
                if not succeeded:
                    break  # as the browser did: a failed discovery is not scored
                if name == "discovery" and (record.get("import") or {}).get("nothingSaved") == "no_usable_source":
                    run_log.event(record, "step_skipped", step="scoring", reason="nothing_imported")
                    break  # S8b: no source was usable, the list did not change, so there is nothing to score
                if run_log.cancel_requested(record):
                    # the scrape was imported before the request came: it counts, and only the paid steps and scoring are left undone
                    run_log.event(record, "step_skipped", step="scoring", reason="cancelled")
                    break
                record, succeeded, paid_failed = intake(record, lock, paid_off)
        except Exception as exc:
            succeeded = False
            run_log.add_issue(record, "error", f"The run stopped: {exc}")
            run_log.event(record, "error", message=f"The run stopped: {exc}")
        cancelled, succeeded = (False, succeeded) if mode == "expiry" else settle_cancel(record, succeeded, mode)  # an expiry check leaves nothing half done
        record["protectedAds"] = protected_check(record, cancelled or run_log.cancel_requested(record))
        finished = run_log.finish(record, exit_ok=succeeded, cancelled=cancelled, sources_expected=(mode == "full"))
        if finished["status"] == "ok" and paid_failed:
            finished["status"] = "partial"  # a paid step failed (its issue says which); sources are fine
        elif finished["status"] == "ok" and ((finished.get("paid") or {}).get("waiting") or (finished.get("paid") or {}).get("unknownWaiting")):
            finished["status"] = "waiting"  # completed, but a limit left ads waiting: never shown as plainly finished
        run_log.save(finished)
        run_log.event(record, "run_end", status=record["status"])
        return 0 if succeeded else 1
    finally:
        lock.release()


def finish_skipped(record: dict, code: str, mode: str) -> int:
    """A scheduled occurrence that was evaluated and not run: a finished record of status skipped, its reason a fixed code with its words (never silent)."""
    record["schedule"]["skipReason"] = code
    record["status"] = "skipped"
    record["finishedAt"] = run_log.now_iso()
    run_log.add_issue(record, "warning", skip_reasons()[code])
    if run_log.save(record) is None:
        print("Cannot write the run record.", file=sys.stderr)
        return 1
    run_log.event(record, "run_start", trigger="scheduled", mode=mode)
    run_log.event(record, "run_end", status="skipped", reason=code)
    return 0


def record_skip(args) -> int:
    """`record-skip`: write the finished, skipped record of a scheduled occurrence Node decided not to start (another run holds the lock, and so on). Takes no lock
    and touches no data: only a record in the run history, so the owner sees the skip and its reason on Activity."""
    mode = args.mode
    if not RUN_ID.match(args.run_id) or args.reason not in skip_reasons() or mode not in (*RUN_TYPES, "recalculate") or not run_log.SCHEDULE_ID.match(args.schedule_id or ""):
        print("Bad run id, reason, mode or schedule id", file=sys.stderr)
        return 2
    record = run_log.new_record(args.run_id, "scheduled")
    record["runType"] = "recalculate" if mode == "recalculate" else RUN_TYPES[mode]
    run_log.set_schedule(record, args.schedule_id, args.scheduled_at, args.schedule_name)
    return finish_skipped(record, args.reason, mode)


def protected_check(record: dict, cancelled: bool) -> dict:
    """What the run left undone for the Applied, Saved and Keep ads (`protected_audit.py`). Never fails a run."""
    try:
        sys.path.append(str(PY / "llm"))
        import protected_audit  # noqa: PLC0415 - lazy: `reconcile` stays stdlib-only

        return protected_audit.add_expiry(protected_audit.check(record, ROOT, cancelled=cancelled), record.get("expiry"))
    except Exception:  # noqa: BLE001
        return {"unavailable": True, "why": "error"}


def settle_cancel(record: dict, succeeded: bool, mode: str = "full") -> tuple[bool, bool]:
    """After the steps: write what a cancel request amounted to into the record. Returns (the run is a cancelled one, the run succeeded).

    cancelled: the scrape was stopped. The ads it had validly collected were saved, and nothing else changed (discovery says so in `cancel`), or, when the step had to
      be killed, nothing was saved and the staging is marked so that no path will ever count it as a proven run.
    imported_before_cancel: the request came after the commit point. The import happened as any import does and counts; the run keeps
      its own status and only scoring is missing (or was stopped), which the status route reports as `scoringBehind`.
    A request on a run that failed anyway changes nothing: the run failed.
    """
    steps = record.get("steps") or []
    discovery = next((s for s in steps if s["name"] == "discovery"), None)
    scoring = next((s for s in steps if s["name"] == "scoring"), None)
    if mode == "pending":
        # No scrape, nothing imported: a cancel that stopped the run before its scoring finished is a cancelled run; one that came too late changes nothing.
        stopped = bool(run_log.cancel_requested(record) and (scoring is None or scoring["status"] == "cancelled"))
        if not stopped:
            return False, succeeded
        record["cancel"] = {"requestedAt": run_log.cancel_info(record).get("requestedAt"), "outcome": "stopped_pending"}
        run_log.add_issue(record, "warning", "Cancelled. Paid answers already received are kept and no ad was added or removed. Scoring was skipped; Recalculate scores runs it.")
        return True, True
    if discovery and discovery["status"] == "cancelled":
        cancel = record.setdefault("cancel", {"requestedAt": run_log.cancel_info(record).get("requestedAt"), "outcome": "stopped_nothing_imported"})
        if cancel["outcome"] == "stopped_nothing_imported":
            _mark_staging_cancelled(record)
        saved = cancel.get("saved") or 0
        run_log.add_issue(record, "warning", (
            ("Cancelled. %d collected ads were saved. Nothing else changed." % saved) if saved
            else "Cancelled. No ads were saved. Nothing else changed."
        ) + " Scoring was skipped.")
        return True, True
    scoring_stopped = bool(scoring and scoring["status"] == "cancelled")
    imported = bool(discovery and discovery["status"] == "ok")
    if not (run_log.cancel_requested(record) and imported and (succeeded or scoring_stopped)):
        return False, succeeded
    skipped = scoring_stopped or scoring is None
    record["cancel"] = {"requestedAt": run_log.cancel_info(record).get("requestedAt"),
                        "outcome": "imported_before_cancel" if skipped else "finished_before_cancel"}
    if skipped:
        run_log.add_issue(record, "warning", "The cancel came after the import was committed, so the scrape counts as any run. Scoring was skipped; Re-score runs it.")
    return False, True


def _mark_staging_cancelled(record: dict) -> None:
    try:
        import staging  # noqa: PLC0415 - only a killed step needs it, and a status poll must stay stdlib-only

        if (staging.staging_dir(ROOT) / record["runId"]).is_dir():
            staging.mark_cancelled(ROOT, record["runId"], {"requestedAt": run_log.cancel_info(record).get("requestedAt"), "killed": True})
    except Exception as exc:  # noqa: BLE001 - the record says what could not be done
        run_log.add_issue(record, "error", f"The cancelled run's staging could not be marked, so it is not safe to import it as a proven run: {exc}")


def lock_is_held(proc_locks: Path = Path("/proc/locks")) -> bool | None:
    """Is anyone holding the pipeline lock? Read from /proc/locks, so asking takes nothing and cannot make a starting run see it busy.
    None when it cannot be told.

    Matched on the inode alone. /proc/locks prints the filesystem's own device number, which a bind mount, a container or a btrfs
    subvolume may show differently from stat(); comparing it could read a live run as "not running" and make a cancel do nothing.
    An inode shared with an unrelated lock on another filesystem only reads as held, and then a harmless request file is written."""
    try:
        inode = pipeline_lock.lock_path().stat().st_ino
    except FileNotFoundError:
        return False  # never created: nobody has held it
    except OSError:
        return None
    try:
        rows = [row.split() for row in proc_locks.read_text().splitlines()]
    except OSError:
        return None
    for row in rows:
        if len(row) > 5 and "FLOCK" in row:
            try:
                if int(row[5].rsplit(":", 1)[-1]) == inode:
                    return True
            except ValueError:
                continue
    return False


def cancel(run_id: str) -> dict:
    """Ask a Re-scrape to stop. Idempotent; takes no lock; writes one request file and one event, never a data file or the record.

    Results: cancel_requested, cancel_already_requested, already_cancelled, already_finished, not_running (a record that says
    running but nobody holds the lock: it died; reconcile will mark it), not_cancellable (a run this orchestrator does not own:
    a pipeline or direct discovery), unknown_run, invalid_run_id. Nothing is written for any of the others.
    """
    if not RUN_ID.match(run_id or ""):
        return {"result": "invalid_run_id"}
    record = run_log.find_record(run_id)
    if record is None:
        return {"result": "unknown_run"}
    status = record.get("status")
    if status == "cancelled":
        return {"result": "already_cancelled", "status": status, "runId": run_id}
    if status in FINISHED:
        return {"result": "already_finished", "status": status, "runId": run_id}
    if record.get("orchestrator") != "rescrape":
        return {"result": "not_cancellable", "status": status, "runId": run_id}
    if lock_is_held() is False:
        return {"result": "not_running", "status": status, "runId": run_id}
    made = run_log.request_cancel(record)
    after = run_log.find_record(run_id) or record
    if after.get("status") in FINISHED and not (after.get("status") == "cancelled" or after.get("cancel")):
        if made:
            run_log.withdraw_cancel(record)  # it ended on its own just now: no request is left behind for a run that cannot read it
        return {"result": "already_finished", "status": after.get("status"), "runId": run_id}
    if made:
        run_log.event(record, "cancel_requested")
    return {"result": "cancel_requested" if made else "cancel_already_requested", "status": after.get("status"), "runId": run_id, "runType": record.get("runType", "full")}


def reconcile() -> dict:
    """With the lock free every running record is dead and any commit marker is stale; both are decided while holding it,
    so a run starting this instant cannot be mistaken for a dead one. Reports only: no data is repaired, no run resumed."""
    lock = pipeline_lock.acquire()
    if lock is None:
        return {"busy": True, "interrupted": [], "incompleteCommit": None}
    try:
        return {"busy": False, "interrupted": run_log.sweep_interrupted(), "incompleteCommit": run_log.read_commit_marker()}
    finally:
        lock.release()


def hold() -> int:
    lock = pipeline_lock.acquire()
    if lock is None:
        return pipeline_lock.EXIT_LOCKED
    try:
        print("locked", flush=True)
        sys.stdin.read()  # Node closes it when done, and so does Node's death
        return 0
    finally:
        lock.release()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    begin = commands.add_parser("start")
    begin.add_argument("--run-id", required=True)
    begin.add_argument("--providers", default="")  # required for --mode full; checked in start()
    begin.add_argument("--mode", choices=sorted(RUN_TYPES), default="full")
    begin.add_argument("--country")
    begin.add_argument("--trigger", choices=("manual", "scheduled"), default="manual")
    begin.add_argument("--schedule-id")
    begin.add_argument("--scheduled-at")
    begin.add_argument("--schedule-name")
    begin.add_argument("--when-budget-used-up", choices=("free", "skip"), default="free")
    skip = commands.add_parser("record-skip")
    skip.add_argument("--run-id", required=True)
    skip.add_argument("--mode", choices=(*sorted(RUN_TYPES), "recalculate"), default="full")
    skip.add_argument("--reason", required=True)
    skip.add_argument("--schedule-id", required=True)
    skip.add_argument("--scheduled-at", required=True)
    skip.add_argument("--schedule-name")
    commands.add_parser("reconcile")
    commands.add_parser("hold")
    stop = commands.add_parser("cancel")
    stop.add_argument("--run-id", required=True)
    args = parser.parse_args(argv)
    if args.command == "start":
        return start(args)
    if args.command == "hold":
        return hold()
    if args.command == "record-skip":
        return record_skip(args)
    if args.command == "cancel":
        print(json.dumps(cancel(args.run_id)))
        return 0
    print(json.dumps(reconcile()))
    return 0


def _ledger_document(path):
    """The job history ledger as a reader of the file saw it, but from the database when that store is master there (stage 3): same errors for a missing or damaged file, and a database trouble is raised, never read as "no ledger"."""
    import sys  # noqa: PLC0415
    python_dir = str(Path(__file__).resolve().parents[0])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)


if __name__ == "__main__":
    raise SystemExit(main())
