#!/usr/bin/env python3
"""RETIRED as a paid step (owner decision 2026-12-01: job-ops replaces P3, python/job_scoring/jobops_fit.py). No code path sends a P3 call any more:
`ai_gate.fit_assessment_allowed` is always False, so `main` sends nothing whatever Settings say, and Re-scrape has no fit step. What stays: the stored
answers (data/cache/fit-assessments.json) and `stamp_quietly`, which stamps the old category for Job Details only ("Old P3 assessment"); it no longer
gives a role class, a tier, an order, or a move to History.

The fit assessment (P3, owner decisions 2026-11-30): per ad, one call that rates six criteria from closed lists with ad quotes; code maps the ratings to
Excellent / Strong / Possible / Weak / Irrelevant (the frozen mapping of python/calibration/fit_p3.py). It runs after the neutral reading (two calls per ad:
reading, then this) and replaces the separate role classification for the ads it answers.

    .venv/bin/python python/job_scoring/fit_assess.py                              # estimate only: counts, tokens, USD; sends nothing
    .venv/bin/python python/job_scoring/fit_assess.py --max-ads 10 --max-usd 0.05 --confirm     # a paid run (flags win over Settings)
    .venv/bin/python python/job_scoring/fit_assess.py --confirm                    # limits from Settings (runLimitUsd, runLimitAds)

Which ads: the scoring rows (the job list, hand-entered jobs, registered kept ads) and, in Re-scrape's backlog pass, the ledger-only ads of the Active list
(`backlog_rows`); open, found by this run or selected by the backlog pass (`row_state.no_paid_call`), with ad text, READ (stored reading facts: the reading
comes first), not Blocked in the last scored list (the Blocked gates are code from the reading facts and are never part of the category), and without a
CURRENT answer. Current = an answer stored under the same ad text, the same scoring-profile hash and the same prompt version; a profile or prompt change makes
every answer stale, so it is asked again. Order: this run's ads first (`run_budget.order_key`).

Limits are stop points (standing rule 1): --max-usd / --max-ads, else Settings runLimitUsd / runLimitAds (Re-scrape passes the remainder of its one run
budget). The step is off until Settings allowFitAssessment is on (it sends candidate data). The tier is Settings fitServiceTier (flex or standard); with Settings
fitStandardReask on, a call flex cannot serve (429 / 503, no charge) is asked ONCE more at standard, counted, inside the same limit. 3 failures in a row,
the AI gate, the daily or monthly budget stop the step; it says how many ads wait.

Second opinion (owner): an ad P3 calls a different track becomes Irrelevant only when the old role classifier (Fit 3) agrees. A stored Fit 3 class is reused;
for an ad without one, this step asks the classifier (feature fit3-classify, ad and closed lists only) inside the same limit.

What is sent (privacy-inventory.md, "Fit assessment"): the ad text (contacts masked) and the structured profile of fit_p3.build_profile (no name, contacts, links,
salary, location fields, work authorization, languages, years, raw CV text). An ad whose raw text holds the owner's identifier is refused; every outgoing
prompt is scanned (fail closed). The raw reply is stored (data/cache/fit-assessments.json, 600); the category is computed by code on every read.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DATA_DIR = Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data")  # tests point it at a temp folder
for sub in ("cv_analysis", "llm", "job_scoring", "job_discovery"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import rowmap  # noqa: E402  (job_scoring is on the path above)

FEATURE = "fit-assessment"
STORE_NAME = "fit-assessments.json"
FILE_MODE = 0o600
KEEP_BACKUPS = 3
CONSECUTIVE_FAILURES_STOP = 3
ROLE_CLASSES = ("target", "adjacent", "other")
FIT_FIELDS = ("fitCategory", "fitTier", "fitReason", "fitRule", "fitQuotes", "fitSecondOpinion", "fitCurrent", "fitAssessedAt", "fitCoverage", "fitTrack")
COVERAGE_COUNTS = ("core", "resolved", "shown", "transferable", "contradicted", "missing", "unclear")
TIER_OF = {"Excellent": "strong", "Strong": "strong", "Possible": "possible", "Weak": "weak", "Irrelevant": "weak"}


# --- keys and store ----------------------------------------------------------------------------------------------------------------------------------
def store_path() -> Path:
    """Beside fit3.json and the engine cache (a test that moves the cache moves this too)."""
    from match_engine import shadow
    return shadow.CACHE_PATH.with_name(STORE_NAME)


def prompt_version() -> str:
    """What the reply depends on besides the ad and the profile: the frozen P3 prompt, the shared input block, the category words and the closed lists. The mapping
    is applied on read, so a mapping change re-maps stored answers without asking again."""
    from calibration import fit_p3
    roles, comps, domains = fit_p3.lists()
    parts = [(fit_p3.HERE / name).read_text(encoding="utf-8") for name in ("prompt_p3.txt", "shared_input.txt", "categories.md")]
    parts.append(json.dumps([sorted(roles.items()), [(c["id"], c["definition"]) for c in comps], sorted(domains.items())], ensure_ascii=False))
    return hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()[:16]


def ad_key(row: dict) -> str:
    """The ad text exactly as it is sent (title and the cut, masked description)."""
    from calibration import fit_p3
    title, description, _ = fit_p3.ad_text(row)
    return hashlib.sha256(f"{title}\x1f{description}".encode("utf-8")).hexdigest()[:24]


def _key_of_row(row: dict) -> str | None:
    """The ad key of a row that has a text, None for one that has none (the stamp counts that one as "none" and never looks it up)."""
    return ad_key(row) if (row.get("description") or "").strip() else None


def read_store(path: Path) -> dict:
    """{ad key: entry}. Missing = empty; an unreadable file raises so that nothing is ever written over it."""
    if not path.exists():
        return {}
    doc = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(doc, dict) or not isinstance(doc.get("entries") or {}, dict):
        raise ValueError(f"{path.name} has an unknown shape")
    return doc.get("entries") or {}


def is_current(entry: dict | None, profile_sha: str, version: str) -> bool:
    return isinstance(entry, dict) and isinstance(entry.get("reply"), dict) and entry.get("profileSha") == profile_sha and entry.get("promptVersion") == version


def merge_into_store(path: Path, new_entries: dict) -> int:
    """Add or replace entries (an answer for a stale key replaces it): atomic, mode 600, the last few copies kept first."""
    from atomic_write import write_text_atomic
    if not new_entries:
        return 0
    entries = read_store(path)
    if path.exists():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        write_text_atomic(path.with_name(f"{path.name}.bak-{stamp}"), path.read_text(encoding="utf-8"), FILE_MODE)
        for old in sorted(path.parent.glob(f"{path.name}.bak-*"))[:-KEEP_BACKUPS]:
            old.unlink(missing_ok=True)
    entries.update(new_entries)
    write_text_atomic(path, json.dumps({"version": 1, "entries": entries}, ensure_ascii=False), FILE_MODE)
    return len(new_entries)


def restamp_legacy(entries: dict, profile_sha: str, version: str, inputs_changed_at: datetime) -> tuple[dict, dict[str, int]]:
    """The entries written before run() recorded their key (2026-11-30), given today's profile hash and prompt version: only an entry with a reply,
    with neither field, and asked AFTER the last change of every key input (`inputs_changed_at`, the caller's proof that profile and prompt are as
    they were then). Local, no model call. Returns (entries to merge, counts); an entry that already carries either field is never touched."""
    out: dict = {}
    counts = {"restamped": 0, "alreadyKeyed": 0, "askedBeforeAChange": 0, "unusable": 0}
    for key, entry in entries.items():
        if not isinstance(entry, dict) or not isinstance(entry.get("reply"), dict):
            counts["unusable"] += 1
            continue
        if "profileSha" in entry or "promptVersion" in entry:
            counts["alreadyKeyed"] += 1
            continue
        try:
            asked = datetime.fromisoformat(str(entry.get("at")))
        except ValueError:
            counts["unusable"] += 1
            continue
        if asked.tzinfo is None or asked <= inputs_changed_at:
            counts["askedBeforeAChange"] += 1
            continue
        out[key] = {**entry, "profileSha": profile_sha, "promptVersion": version}
        counts["restamped"] += 1
    return out, counts


# --- what scoring stamps -----------------------------------------------------------------------------------------------------------------------------
class Context:
    """Everything the mapping needs besides the reply: the structured profile (built locally, never printed), the candidate level and industries, the prompt version."""

    def __init__(self, profile: dict, intelligence: dict, enrichment: dict | None):
        from calibration import fit_p3
        from match_engine.fit3_industry import candidate_industries
        from redact import identity_of
        self.identity = identity_of(profile)
        self.block = fit_p3.build_profile(profile, intelligence, self.identity, enrichment)
        self.level = (intelligence.get("candidateSummary") or {}).get("seniorityLevel")
        self.industries = candidate_industries(intelligence)
        self.version = prompt_version()


def assess(row: dict, entry: dict, ctx: Context) -> tuple[dict, dict]:
    """(ratings, category) of a stored reply for this row. No second opinion: the role class is retired (owner 2026-12-10), nothing reads it."""
    from calibration import fit_p3
    title, description, _ = fit_p3.ad_text(row)
    ratings = fit_p3.ratings(entry["reply"], description, title, ctx.block, ctx.level, ctx.industries)
    return ratings, fit_p3.categorize(ratings, None)


def stamp(rows: list[dict], ctx: Context, entries: dict) -> dict[str, int]:
    """Stamp the fit fields on every row with a stored answer, BEFORE scoring (the scored row keeps them), for Job Details' old P3 value only. A row
    without an answer carries none. A stale answer (another profile or prompt) is stamped with fitCurrent false. P3 no longer gives roleClass / roleName
    (owner decision 2026-12-01: P3 influences nothing); a `roleClassSource` "fit" left from an earlier stamp is removed. Returns counts."""
    counts = {"current": 0, "stale": 0, "none": 0}
    # The ad key of every row with a text, worked out in several processes: it redacts the whole ad, a pure function of the row's title and description that no stamp below changes
    # (this loop was the larger half of the serial time of a scoring pass; owner brief 2026-12-14).
    keys = rowmap.map_rows(_key_of_row, rows)
    for row, ad_key_of_row in zip(rows, keys):
        for key in FIT_FIELDS:
            row.pop(key, None)
        if row.get("roleClassSource") == "fit":  # a class P3 gave before 2026-12-01: not a Fit 3 answer, so it goes
            for key in ("roleClass", "roleName", "roleClassSource"):
                row.pop(key, None)
        if not (row.get("description") or "").strip():
            counts["none"] += 1
            continue
        entry = entries.get(ad_key_of_row)
        if not isinstance(entry, dict) or not isinstance(entry.get("reply"), dict):
            counts["none"] += 1
            continue
        ratings, cat = assess(row, entry, ctx)
        current = is_current(entry, ctx.block["sha256"], ctx.version)
        counts["current" if current else "stale"] += 1
        row.update({"fitCategory": cat["category"], "fitTier": TIER_OF[cat["category"]], "fitReason": cat["reason"], "fitRule": cat["rule"],
                    "fitQuotes": cat["quotes"][:3], "fitSecondOpinion": cat["secondOpinion"], "fitCurrent": current, "fitAssessedAt": entry.get("at"),
                    # for the Jobs list's default order (src/modules/jobs/listRanking.js, owner brief 2026-12-01): the core coverage code computed, and P3's function rating
                    "fitCoverage": {"value": cat["coverage"]["coverage"], **{k: cat["coverage"][k] for k in COVERAGE_COUNTS}}, "fitTrack": ratings["R"]})
    return counts


PROFILE_PATH = DATA_DIR / "profile" / "candidate-profile.json"


def stamp_quietly(rows: list[dict], intelligence: dict, profile: dict | None = None) -> dict | None:
    """The stamp for every scoring path (full run, a hand-entered job's score, a kept ad's re-score), before scoring. Local: no model call. Nothing is read
    when the answer store does not exist; a missing profile, a profile the leak check refuses or an unreadable store stamps nothing (said on stderr) and
    never stops scoring. Returns the counts, or None when nothing was stamped. A row without a stored answer gets no fit fields: the list shows Not read."""
    path = store_path()
    if not path.exists():
        return None
    try:
        import profile_enrichment
        if profile is None and PROFILE_PATH.exists():
            profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
        if not profile:
            return None
        counts = stamp(rows, Context(profile, intelligence, profile_enrichment.load()), read_store(path))
        print(f"fit assessment: {counts}", file=sys.stderr)
        return counts
    except Exception as exc:  # noqa: BLE001
        print(f"fit assessment: not stamped ({type(exc).__name__}); scoring goes on without fit fields", file=sys.stderr)
        return None


def load_context(profile_path: Path, intelligence_path: Path, enrichment_path: Path | None = None) -> Context | None:
    """The context from the files in place, or None when one is missing (then nothing is stamped and no ad is assessed)."""
    import profile_enrichment
    if not (profile_path.exists() and intelligence_path.exists()):
        return None
    profile = json.loads(profile_path.read_text(encoding="utf-8"))
    intelligence = json.loads(intelligence_path.read_text(encoding="utf-8"))
    return Context(profile, intelligence, profile_enrichment.load(enrichment_path) if enrichment_path else profile_enrichment.load())


# --- which ads -------------------------------------------------------------------------------------------------------------------------------------
def plan(rows: list[dict], entries: dict, profile_sha: str, version: str, prior: dict[str, dict]) -> dict:
    """todo: [(ad key, row)] one per key, without a current answer. Counted apart: current, stale (in todo too), no text, not read yet, Blocked, no paid call."""
    import row_state
    import run_budget
    out = {"todo": [], "current": 0, "stale": 0, "noText": 0, "notRead": 0, "blocked": 0, "skipped": 0}
    seen: set[str] = set()
    for row in rows:
        if row_state.no_paid_call(row):
            out["skipped"] += 1
            continue
        if not (row.get("description") or "").strip():
            out["noText"] += 1
            continue
        # The reading comes first: its facts hold the Blocked gates. A hand-entered job is never read (by design) and carries no Blocked facts: it is
        # assessed on its title and ad text alone (owner decision 2026-11-30).
        if not row.get("llmFacts") and not row.get("manualEntry"):
            out["notRead"] += 1
            continue
        if run_budget.is_blocked(prior.get(str(row.get("jobId")))):
            out["blocked"] += 1
            continue
        key = ad_key(row)
        entry = entries.get(key)
        if is_current(entry, profile_sha, version):
            out["current"] += 1
            continue
        if key in seen:
            continue
        seen.add(key)
        out["stale"] += 1 if isinstance(entry, dict) else 0
        out["todo"].append((key, row))
    return out


# --- the paid run --------------------------------------------------------------------------------------------------------------------------------
def guard_for(cap: float, provider: str, model: str):
    import enrich_jobs

    class Guard(enrich_jobs.SpendGuard):
        """SpendGuard counts `enrichment`; this run's calls are the fit assessment's (and the second opinion's classifier calls)."""

        def spent(self) -> float:
            import ai_gate
            rows = ai_gate.read_ledger()
            started = {r.get("id") for r in rows if r.get("type") == "call" and r.get("feature") in (FEATURE, "fit3-classify")
                       and r.get("decision") == "allowed" and datetime.fromisoformat(r["ts"]) >= self.started_at}
            return sum(float(r.get("cost") or 0) for r in rows if r.get("type") == "result" and r.get("id") in started)

    base = enrich_jobs.make_guard(cap, provider, model)  # priced at the Settings tier's rates: the worst case of a standard re-ask is covered
    return Guard(base.cap, base.price, base.max_output)


def run(send: list[tuple[str, dict]], prompts: dict[str, str], profile: dict, guard, provider: str, model: str, *, tier: str, reask: bool,
        profile_sha: str, version: str, workers: int = 4, complete=None) -> dict:
    """One gated call per ad (in parallel, `workers`). Returns {"entries", "failed", "stopped", "left", "calls", "flexUnavailable", "reasked", "reaskedOk"}.
    Each entry carries the profile hash and prompt version it was asked under (`is_current` reads both; without them every answer is stale)."""
    from calibration import fit_p3
    from calibration.prelabel import owner_leaks
    from llm_client import FlexUnavailable, GuardrailRefused, complete_json
    complete = complete or complete_json
    import ai_gate
    lock, stop = threading.Lock(), threading.Event()
    state = {"entries": {}, "failed": {}, "failedKeys": set(), "stopped": None, "calls": 0, "flexUnavailable": 0, "reasked": 0, "reaskedOk": 0,
             "consecutive": 0}

    def call(key: str, job_id: str, use_tier: str) -> dict:
        prompt = prompts[key]
        if owner_leaks(prompt, profile):  # last check on the very text that leaves
            raise GuardrailRefused("privacy scan hit on an outgoing request")
        worst = guard.reserve(prompt)
        try:
            with ai_gate.context(feature=FEATURE, job_id=job_id):
                return complete(prompt, schema=None, model=model, provider=provider, service_tier=use_tier)
        finally:
            guard.release(worst)

    def fail(kind: str, key: str) -> None:
        with lock:
            state["failed"][kind] = state["failed"].get(kind, 0) + 1
            state["failedKeys"].add(key)
            state["consecutive"] += 1
            if state["consecutive"] >= CONSECUTIVE_FAILURES_STOP and not state["stopped"]:
                state["stopped"] = f"stopped: {state['consecutive']} calls in a row failed"
                stop.set()

    def one(item: tuple[str, dict]) -> None:
        key, row = item
        if stop.is_set():
            return
        job_id = str(row.get("jobId") or "")
        try:
            with lock:
                state["calls"] += 1
            try:
                reply = call(key, job_id, tier)
            except FlexUnavailable:
                with lock:
                    state["flexUnavailable"] += 1
                if not reask:
                    fail("FlexUnavailable", key)
                    return
                with lock:
                    state["reasked"] += 1
                    state["calls"] += 1
                reply = call(key, job_id, "standard")
                with lock:
                    state["reaskedOk"] += 1
        except GuardrailRefused as exc:
            with lock:
                state["calls"] -= 1
                if "privacy" in str(exc):
                    state["failed"]["privacyRefused"] = state["failed"].get("privacyRefused", 0) + 1
                    state["failedKeys"].add(key)
                    return
                if not state["stopped"]:
                    state["stopped"] = f"stopped: {exc}"  # the cap or a gate limit: a stop point
                stop.set()
            return
        except Exception as exc:  # a provider or reply failure is counted; the ad keeps no answer and is asked next time
            fail(type(exc).__name__, key)
            return
        if not fit_p3.valid_reply(reply):
            fail("InvalidReply", key)
            return
        with lock:
            state["consecutive"] = 0
            state["entries"][key] = {"reply": reply, "model": model, "tier": tier, "at": datetime.now(timezone.utc).isoformat(), "jobId": job_id,
                                     "profileSha": profile_sha, "promptVersion": version}

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        list(pool.map(one, send))
    # waiting: an ad neither answered nor failed was not asked (a stop); a failed ad is counted apart and asked again next run
    waiting = sum(1 for key, _ in send if key not in state["entries"] and key not in state["failedKeys"])
    return {"entries": state["entries"], "failed": state["failed"], "stopped": state["stopped"], "waiting": waiting, "calls": state["calls"],
            "flexUnavailable": state["flexUnavailable"], "reasked": state["reasked"], "reaskedOk": state["reaskedOk"]}


def second_opinion(rows_by_key: dict[str, dict], entries: dict, ctx: Context, profile: dict, guard, provider: str, model: str, limit_left: bool) -> dict:
    """Ask the old classifier for the ads P3 calls a different track and that have no stored Fit 3 entry (the Irrelevant rule needs it). Returns counts."""
    import classify_new
    import role_class
    from match_engine import fit3
    out = {"asked": 0, "added": 0, "stopped": None}
    if not limit_left:
        return out
    store = role_class.store_path()
    _, fit3_entries = classify_new.read_store(store)
    with fit3.production_candidate():
        roles, comps = fit3.load_roles(), fit3.closed_competencies("product")
        todo = []
        for key, row in rows_by_key.items():
            entry = entries.get(key)
            if not entry:
                continue
            ratings, _ = assess(row, entry, ctx)
            if ratings["R"] == "different" and fit3.classification_key(row, roles, comps) not in fit3_entries:
                todo.append((fit3.classification_key(row, roles, comps), row))
        if not todo:
            return out
        result = classify_new.run(todo, profile, roles, comps, guard, provider, model)
        out["asked"] = result["calls"]
        out["added"] = classify_new.merge_into_store(store, result["entries"])
        out["stopped"] = result["stopped"]
    return out


# --- main -------------------------------------------------------------------------------------------------------------------------------------
def summary(**fields) -> str:
    import run_budget
    return run_budget.summary_line("fit", **fields)


def empty(candidates: int, waiting: int, stopped: str | None, counts: dict) -> dict:
    return {"candidates": candidates, "assessed": 0, "failed": 0, "privacyRefused": 0, "left": waiting, "waiting": waiting, "stopped": stopped,
            "stale": counts.get("stale", 0), "current": counts.get("current", 0), "notReadYet": counts.get("notRead", 0), "flexUnavailable": 0,
            "reasked": 0, "reaskedOk": 0, "secondOpinionAsked": 0, "spentUsd": 0.0}


def write_run_record(fields: dict) -> None:
    try:
        import run_log
        record = run_log.new_record(secrets.token_hex(6), "manual")
        record["orchestrator"] = "fit"
        record["fit"] = fields
        record["status"] = "partial" if fields["stopped"] or fields["failed"] or fields["waiting"] else "ok"
        record["finishedAt"] = run_log.now_iso()
        if fields["stopped"]:
            run_log.add_issue(record, "warning", f"Fit assessment stopped ({fields['stopped']}); {fields['waiting']} ads wait.")
        run_log.save(record)
    except Exception as exc:  # noqa: BLE001
        print(f"run record not written: {type(exc).__name__}", file=sys.stderr)


def main(argv=None) -> int:
    import classify_new
    import kept_ads
    import manual_jobs
    import run_budget
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--jobs", type=Path, default=classify_new.JOBS_PATH)
    ap.add_argument("--manual", type=Path, default=manual_jobs.MANUAL_PATH)
    ap.add_argument("--kept", type=Path, default=kept_ads.KEPT_PATH)
    ap.add_argument("--profile", type=Path, default=classify_new.PROFILE_PATH)
    ap.add_argument("--intelligence", type=Path, default=ROOT / "data" / "intelligence" / "candidate-intelligence.json")
    ap.add_argument("--scored", type=Path, default=classify_new.SCORED_PATH, help="the last scored list: the order of the work and the Blocked gate")
    ap.add_argument("--max-usd", type=float, default=None, help="the run's hard stop in US dollars (omitted: Settings runLimitUsd; 0 = used up)")
    ap.add_argument("--max-ads", type=int, default=None, help="at most this many distinct ads (omitted: Settings runLimitAds; 0 = used up)")
    ap.add_argument("--ids", type=Path, default=None, help="a JSON list of ad ids: only these are candidates (an owner-run trial)")
    ap.add_argument("--active-json", type=Path, default=None,
                    help="a standalone pass over Active: the output of `scripts/list-active-groups.js --detail`; its ledger-only ads are offered too "
                         "(the backlog rule with the fit tiers, as Re-scrape's backlog pass does)")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--confirm", action="store_true", help="make the paid calls (without it: estimate only)")
    ap.add_argument("--rescrape", action="store_true", help="a step of Re-scrape: it writes the run's one record, this file writes none")
    run_budget.add_args(ap)
    args = ap.parse_args(argv)
    if (args.max_usd is not None and args.max_usd < 0) or (args.max_ads is not None and args.max_ads < 0):
        print("--max-usd and --max-ads must not be negative", file=sys.stderr)
        return 2
    try:
        return _main(args)
    except Exception as exc:  # noqa: BLE001  a step in a run must never fail it; the cause is named, not hidden
        print(f"fit assessment: skipped, {type(exc).__name__}: {str(exc)[:160]}")
        print(summary(**{**empty(0, 0, run_budget.STOP_NOT_SENT, {}), "cause": "error"}))
        return 0


def _finish(args, fields: dict) -> int:
    if not args.rescrape:
        write_run_record(fields)
    print(summary(**fields))
    return 0


def _main(args) -> int:
    import ai_gate
    import ai_selection
    import backlog_rows
    import classify_new
    import pipeline_lock
    import run_budget
    from calibration import fit_p3
    from calibration.prelabel import owner_in_text
    from llm_client import preflight
    lock = pipeline_lock.acquire()
    if lock is None:
        print(pipeline_lock.BUSY_MESSAGE, file=sys.stderr)
        return pipeline_lock.EXIT_LOCKED
    try:
        settings = ai_gate.load_settings()
        if not ai_gate.fit_assessment_allowed(settings):
            print("fit assessment: P3 is retired (owner decision 2026-12-01, job-ops replaces it); nothing was sent")
            return _finish(args, empty(0, 0, run_budget.STOP_FIT_NOT_ALLOWED, {}))
        ctx = load_context(args.profile, args.intelligence)
        if ctx is None:
            print("fit assessment: skipped, no profile or intelligence on disk; nothing was sent")
            return _finish(args, {**empty(0, 0, run_budget.STOP_NOT_SENT, {}), "cause": "no_profile"})
        profile = json.loads(args.profile.read_text(encoding="utf-8"))
        path = store_path()
        entries = read_store(path)
        rows = [*classify_new.scoring_rows(args.jobs, args.manual, args.kept), *backlog_rows.for_group(args.group, args.jobs, args.backlog_ids)]
        if args.active_json and not args.group:
            active = json.loads(args.active_json.read_text(encoding="utf-8"))
            ids = backlog_rows.select(args.jobs, active, tiers=run_budget.FIT_BACKLOG_TIERS)
            rows += backlog_rows.rows(args.jobs, set(ids))
        if args.ids:
            wanted = {str(i) for i in json.loads(args.ids.read_text(encoding="utf-8"))}
            rows = [r for r in rows if str(r.get("jobId")) in wanted] + [
                r for r in backlog_rows.rows(args.jobs, wanted - {str(x.get("jobId")) for x in rows})]
        prior = run_budget.prior_view(args.scored)
        groups = plan(rows, entries, ctx.block["sha256"], ctx.version, prior)
        if args.group:
            groups["todo"] = [item for item in groups["todo"] if run_budget.in_group(item[1], args.group, prior, args.run_start)]
        groups["todo"].sort(key=lambda item: run_budget.order_key(item[1], prior, args.run_start))
        print(f"fit assessment: {len(groups['todo'])} ads without a current answer ({groups['stale']} stale); current {groups['current']}; "
              f"not read yet {groups['notRead']}; Blocked {groups['blocked']}; no text {groups['noText']}; no paid call {groups['skipped']}")
        if not groups["todo"]:
            print(summary(**empty(0, 0, None, groups)))
            return 0
        limits = run_budget.resolve_limits(args.max_usd, args.max_ads, settings)
        if limits.stop:
            print("fit assessment: run limit not set in Settings; nothing was sent" if limits.stop == run_budget.STOP_UNSET
                  else f"fit assessment: stopped, {limits.stop}; nothing was sent")
            return _finish(args, empty(len(groups["todo"]), len(groups["todo"]), limits.stop, groups))
        ids = [str(row.get("jobId")) for _, row in groups["todo"]]
        selected, over_limit = run_budget.trim(ids, limits.ads, run_budget.read_counted(args.counted_ids))
        chosen = set(selected)
        todo = [item for item in groups["todo"] if str(item[1].get("jobId")) in chosen]
        refused, send, prompts = [], [], {}
        for key, row in todo:
            if owner_in_text(f"{row.get('title') or ''}\n{row.get('description') or ''}", profile):
                refused.append(str(row.get("jobId")))
                continue
            prompts[key] = fit_p3.build_prompt("p3", ctx.block, row, ctx.identity)
            send.append((key, row))
        selection = ai_selection.read()["selection"] or {}
        provider, model = selection.get("provider"), selection.get("model")
        tier, reask = ai_gate.fit_service_tier(settings), ai_gate.fit_standard_reask(settings)
        price = ai_gate.classify(provider, model, selection.get("baseUrl") or None, tier="standard") if provider and model else {"priceKnown": False}
        chars = sum(len(p) for p in prompts.values())
        worst = round((chars / 3.0 * price["inputPerMTok"] + len(prompts) * 8000 * price["outputPerMTok"]) / 1e6, 4) if price.get("priceKnown") else None
        print(f"model {provider}/{model}, tier {tier}{' (one standard re-ask)' if reask else ''}; {len(send)} to send, privacy refused {len(refused)}, "
              f"over the ads limit {len(over_limit)}; worst case at standard ${worst} against ${limits.usd:.2f}")
        if not args.confirm:
            print("nothing sent (estimate). The paid run needs --confirm.")
            return 0
        if not price.get("priceKnown") or not send:
            return _finish(args, {**empty(len(groups["todo"]), len(groups["todo"]) if not price.get("priceKnown") else len(over_limit),
                                         run_budget.STOP_NOT_SENT if not price.get("priceKnown") else None, groups), "privacyRefused": len(refused),
                                  **({"cause": "no_price"} if not price.get("priceKnown") else {})})
        os.environ.setdefault(ai_gate.TRIGGER_ENV, ai_gate.MANUAL)
        guard = guard_for(limits.usd, provider, model)
        with ai_gate.context(feature=FEATURE):
            decision = preflight(max(len(p) for p in prompts.values()), provider, model, service_tier=tier)
        if not decision.allowed:
            ai_gate.record_refused(decision, skipped=len(send))
            result = {"entries": {}, "failed": {}, "stopped": f"stopped: AI gate refused: {decision.reason}", "waiting": len(send), "calls": 0,
                      "flexUnavailable": 0, "reasked": 0, "reaskedOk": 0}
        else:
            result = run(send, prompts, profile, guard, provider, model, tier=tier, reask=reask, profile_sha=ctx.block["sha256"], version=ctx.version,
                         workers=args.workers)
        added = merge_into_store(path, result["entries"])  # whatever was paid for is kept, also after a stop
        second = second_opinion({k: r for k, r in send}, {**entries, **result["entries"]}, ctx, profile, guard, provider, model,
                                limit_left=not result["stopped"])
        failed_n = sum(result["failed"].values()) - result["failed"].get("privacyRefused", 0)
        waiting = result["waiting"] + len(over_limit)
        stopped = run_budget.stop_code(result["stopped"] or second["stopped"]) or (run_budget.STOP_RUN_ADS if over_limit else None)
        fields = {"candidates": len(groups["todo"]), "assessed": added, "failed": failed_n,
                  "privacyRefused": len(refused) + result["failed"].get("privacyRefused", 0), "left": max(0, waiting), "waiting": max(0, waiting),
                  "stopped": stopped, "stale": groups["stale"], "current": groups["current"], "notReadYet": groups["notRead"],
                  "flexUnavailable": result["flexUnavailable"], "reasked": result["reasked"], "reaskedOk": result["reaskedOk"],
                  "secondOpinionAsked": second["asked"], "spentUsd": round(guard.spent(), 4)}
        print("answers are in fit-assessments.json; run Re-score to apply them" + (f"; {fields['waiting']} ads wait ({stopped})" if fields["waiting"] else ""))
        return _finish(args, fields)
    finally:
        lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
