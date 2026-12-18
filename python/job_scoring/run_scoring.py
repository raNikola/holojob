#!/usr/bin/env python3
"""Score discovered jobs against candidate intelligence."""

from __future__ import annotations

import os
import argparse
import json
import sys
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data")  # tests point it at a temp folder
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
# match_engine is a package under python/; appended, so no folder there shadows a module here.
if str(ROOT / "python") not in sys.path:
    sys.path.append(str(ROOT / "python"))

from atomic_write import PRIVATE_FILE_MODE, make_private_dirs  # noqa: E402
from auto_backup import write_text_with_backup  # noqa: E402
from llm_client import LlmUnavailable, active_provider, judge_model, peek_provider  # noqa: E402
from llm_enhancer import (  # noqa: E402
    DEFAULT_JUDGE_LIMIT,
    DEFAULT_THRESHOLD,
    DIGEST_FIELDS,
    NEVER_SENT,
    LlmFitEnhancer,
)
import kept_ads  # noqa: E402
import manual_jobs  # noqa: E402
import scored_store  # noqa: E402
import paid_journal  # noqa: E402
import pasted_descriptions  # noqa: E402
import pipeline_lock  # noqa: E402
import ceilings  # noqa: E402
import fast_json  # noqa: E402
import fit_assess  # noqa: E402
import jobops_fit  # noqa: E402
import qualification  # noqa: E402
import view_guard  # noqa: E402
import job_history  # noqa: E402
from scorer import SCORING_VERSION, resolve_weights, score_jobs  # noqa: E402
from match_engine import fit3 as fit3_levels, fit3_industry, shadow  # noqa: E402
from job_discovery import all_ads  # noqa: E402
from redact import identity_of  # noqa: E402 (on the path through llm_enhancer)

INTELLIGENCE_PATH = DATA_DIR / "intelligence" / "candidate-intelligence.json"
JOBS_PATH = DATA_DIR / "jobs" / "discovered_jobs.json"
OUTPUT_PATH = DATA_DIR / "jobs" / "scored_jobs.json"
FIT_CACHE_PATH = DATA_DIR / "cache" / "llm_fit.json"
PROFILE_PATH = DATA_DIR / "profile" / "candidate-profile.json"

# Providers that answer from this machine; every other one is a remote service.
LOCAL_PROVIDERS = {"ollama"}


def _no_network(*_args, **_kwargs):
    raise RuntimeError("a cache-only run must never call the model")


def local_enhancer(identity=None, provider=None, model=None, threshold=DEFAULT_THRESHOLD):
    """The enhancer of every Re-score: judgements already in the cache are re-applied, and a model call raises.

    The one Re-score path (Re-score, a kept ad's Re-score and the measurement tools all score through it): nothing is
    sent, and a cached judgement is not thrown away. `provider` is only the cache key, read without requiring a selection.
    """
    provider = provider or peek_provider()
    model = model or (judge_model(provider) if provider else None)
    return LlmFitEnhancer(provider, model, threshold=threshold, cache_path=FIT_CACHE_PATH,
                          complete=_no_network, cache_only=True, identity=identity)


def _load_profile() -> dict | None:
    return json.loads(PROFILE_PATH.read_text(encoding="utf-8")) if PROFILE_PATH.exists() else None


def _candidate_level(intelligence: dict) -> str | None:
    """The candidate's seniority on the Fit 3 scale (junior..head), else None. Shown as a distance in engineShadow.fit3, never a cap."""
    level = str((intelligence.get("candidateSummary") or {}).get("seniorityLevel") or "").strip().lower()
    return level if level in fit3_levels.LEVELS else None


def _shadow_engine(profile: dict | None, intelligence: dict, judge: bool, provider: str, model: str | None):
    """The shadow engine when HOLOJOB_ENGINE_SHADOW is on and a profile is on disk, else None."""
    if not shadow.enabled():
        return None
    if profile is None:
        print(f"engine (shadow): skipped, no profile at {PROFILE_PATH}", file=sys.stderr)
        return None
    from competency_mapping import load_mapper
    from confirmed_facts import load as load_confirmed_facts
    from evidence_index import build_candidate
    from match_engine.evidence_map import EvidenceMap
    import profile_enrichment

    candidate = build_candidate(profile, intelligence, load_confirmed_facts(), profile_enrichment.load())
    memory = EvidenceMap(candidate, load_mapper(candidate["roleFamily"]))
    engine = shadow.ShadowEngine(candidate, judge=judge, provider=provider, model=model,
                                 identity=identity_of(profile), memory=memory,
                                 role_family=intelligence.get("roleFamily"),
                                 candidate_level=_candidate_level(intelligence),
                                 candidate_industries=fit3_industry.candidate_industries(intelligence))
    memory.already_matched = set(engine._cache)
    return engine


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Score discovered jobs.")
    p.add_argument("--intelligence", type=Path, default=INTELLIGENCE_PATH)
    p.add_argument("--jobs", type=Path, default=JOBS_PATH)
    p.add_argument("--manual", type=Path, default=manual_jobs.MANUAL_PATH,
                   help="jobs typed in by hand; scored with the discovered ones, never rewritten here")
    p.add_argument("--kept", type=Path, default=kept_ads.KEPT_PATH,
                   help="ids of kept ads re-scored by hand; their ad text comes from the job history ledger")
    p.add_argument("--output", type=Path, default=OUTPUT_PATH)
    p.add_argument("--min-score", type=int, default=0)
    p.add_argument(
        "--judge",
        action="store_true",
        help="ask an LLM to judge fit above the threshold; sends a candidate digest to the provider",
    )
    p.add_argument(
        "--judge-preview",
        action="store_true",
        help="print, as JSON, what --judge would send and to whom; calls nothing, writes nothing",
    )
    p.add_argument("--judge-threshold", type=int, default=DEFAULT_THRESHOLD)
    p.add_argument(
        "--judge-limit",
        type=int,
        default=DEFAULT_JUDGE_LIMIT,
        help="send at most this many jobs to the judge, the highest by local score (0 = no limit)",
    )
    p.add_argument("--judge-provider", default=None, help="the provider selected in Settings when unset")
    p.add_argument("--judge-model", default=None, help="<PROVIDER>_JUDGE_MODEL when unset")
    p.add_argument("--workers", type=int, default=8, help="parallel judge calls")
    p.add_argument(
        "--reduced-quality",
        default=None,
        metavar="REASON",
        help="run_pipeline.py: the ads were not (all) read by the model, and why; recorded in the meta",
    )
    p.add_argument(
        "--record-run",
        default=None,
        metavar="RUN_ID",
        help="Recalculate scores (the Jobs screen): also write a minimal run record under this id (time, duration, counts). Only that route passes it.",
    )
    p.add_argument("--trigger", choices=("manual", "scheduled"), default="manual", help="with --record-run: the record's trigger (the scheduler passes scheduled)")
    p.add_argument("--schedule-id", default=None)
    p.add_argument("--scheduled-at", default=None)
    p.add_argument("--schedule-name", default=None)
    return p.parse_args()


def _snapshot_before_recalculate(args: argparse.Namespace) -> bool:
    """Owner decision 2026-12-15: while a store is master in the database, a Recalculate starts with a verified `recalculate` snapshot (last 3 kept). A snapshot that
    cannot be made stops the Recalculate (nothing is scored, the list is untouched) and says why; with no store in the database this does nothing."""
    try:
        python_dir = str(Path(__file__).resolve().parents[1])
        if python_dir not in sys.path:
            sys.path.append(python_dir)
        from storage import restore  # noqa: PLC0415
        restore.snapshot_before_recalculate(Path(args.output).parent.parent)
        return True
    except Exception as exc:  # noqa: BLE001
        print(f"Recalculate stopped: the database snapshot could not be made ({type(exc).__name__}); nothing was scored.", file=sys.stderr)
        return False


def _record_recalculation(run_id: str, args: argparse.Namespace) -> int:
    """Score under the lock this process holds and leave a minimal run record (owner brief 2026-12-09): when, how long, how many ads, whether it worked. A log only:
    the scoring itself is untouched, and a record that cannot be written never fails or changes the scoring."""
    try:
        from job_discovery import run_log  # noqa: PLC0415 - only this route writes a record
        scheduled = getattr(args, "trigger", "manual") == "scheduled" and getattr(args, "schedule_id", None) and getattr(args, "scheduled_at", None)
        record = run_log.new_record(run_id, "scheduled" if scheduled else "manual")
        if scheduled:
            run_log.set_schedule(record, args.schedule_id, args.scheduled_at, getattr(args, "schedule_name", None))
        record["runType"] = "recalculate"  # no `orchestrator`: nothing here can be cancelled
        saved = run_log.save(record) is not None
        if saved:
            run_log.event(record, "run_start", trigger=record["trigger"], mode="recalculate")
    except Exception as exc:  # noqa: BLE001
        print(f"run record not started: {exc}", file=sys.stderr)
        saved = False
    code = 1
    try:
        if _snapshot_before_recalculate(args):
            code = score(args)
    finally:
        if saved:
            try:
                count = None
                if code == 0 and args.output.exists():
                    meta = (json.loads(args.output.read_text(encoding="utf-8")).get("meta") or {})
                    count = meta.get("jobCount") if isinstance(meta.get("jobCount"), int) else None
                record["steps"] = [{"name": "scoring", "status": "ok" if code == 0 else "failed", "exitCode": code}]
                record["scoring"] = {"jobs": count}
                if code != 0:
                    run_log.add_issue(record, "error", "Recalculate scores failed. Nothing was changed in the list.")
                run_log.finish(record, exit_ok=code == 0, sources_expected=False)
                run_log.save(record)
                run_log.event(record, "run_end", status=record["status"])
            except Exception as exc:  # noqa: BLE001
                print(f"run record not finished: {exc}", file=sys.stderr)
    return code


def main() -> int:
    args = parse_args()
    if args.judge and args.judge_preview:
        print("--judge and --judge-preview are exclusive", file=sys.stderr)
        return 2
    if args.judge_preview:  # writes nothing, so it can answer during a run
        return score(args)
    lock = pipeline_lock.acquire()
    if lock is None:
        print(pipeline_lock.BUSY_MESSAGE, file=sys.stderr)
        return pipeline_lock.EXIT_LOCKED
    try:
        if args.record_run and not args.judge and args.record_run.isalnum() and len(args.record_run) <= 32:
            return _record_recalculation(args.record_run, args)
        return score(args)
    finally:
        lock.release()


def score(args: argparse.Namespace) -> int:
    """Production Fit 3 runs the frozen candidate i1 (its prompt version is part of the stored classification key); nothing here calls a model for it."""
    with fit3_levels.production_candidate():
        return _score(args)


def _score(args: argparse.Namespace) -> int:
    if not args.intelligence.exists():
        print(f"Missing intelligence: {args.intelligence}", file=sys.stderr)
        return 1
    manual = manual_jobs.load(args.manual)
    # Before the first discovery run only the hand-entered jobs exist; that is a valid input.
    if not args.jobs.exists() and not manual:
        print(f"Missing jobs: {args.jobs}", file=sys.stderr)
        return 1

    if args.jobs.exists():
        # The job list is a view of the ledger: one left behind by a stopped commit is rebuilt before it is scored.
        view_guard.ensure_or_exit(args.jobs, job_history.ledger_path(args.jobs))
    intelligence = json.loads(args.intelligence.read_text(encoding="utf-8"))
    discovered = json.loads(args.jobs.read_text(encoding="utf-8")) if args.jobs.exists() else {"jobs": []}
    jobs = discovered.get("jobs") if isinstance(discovered, dict) else discovered
    if not isinstance(jobs, list):
        print("Invalid discovered jobs format", file=sys.stderr)
        return 1
    # Open ads of a search source that the latest search did not return (class `absent`, the ones the Active list can show) are scored too, marked
    # not found: free, outside term rarity and every paid step. Added before the hand-entered jobs, so one of those wins over such an ad with the
    # same id or URL.
    ledger_file = job_history.ledger_path(args.jobs)
    if job_history.exists(ledger_file):
        ledger = job_history.load(ledger_file, read_only=True)
        jobs = [*jobs, *job_history.open_search_rows(ledger, {j.get("jobId") for j in jobs}, wanted=all_ads.absent_test(ledger))]
    discovered_rows = len(jobs)
    # A hand-entered job is scored with every run and wins over a discovered row with the same URL.
    jobs = manual_jobs.with_manual(jobs, manual)
    # Kept ads the owner re-scored by hand stay in the scoring set while they are kept (kept_ads.prune drops the rest).
    jobs = kept_ads.with_kept(jobs, ledger_file, args.kept)
    # Ad text the owner pasted for an ad whose scraped description was empty or thin replaces it for scoring (package 12).
    pasted_descriptions.apply(jobs)
    paid_journal.lay_facts(jobs, paid_journal.reading_facts(args.jobs))  # facts a killed reading had paid for show on a Re-score too
    replaced_rows = discovered_rows + len(manual) - len(jobs)
    if manual:
        # Counts only: nothing of a job's text is printed.
        print(f"manual jobs: {len(manual)} added, {replaced_rows} discovered rows replaced by them", file=sys.stderr)

    profile = _load_profile()
    # The owner's name and links, to strip from the judge's digest; never sent.
    # Every enhancer gets it, so a cache-only run builds the same prompts and
    # finds the judgements a judged run stored.
    identity = identity_of(profile)
    # A judged run (or its preview) needs the selected provider and refuses without one. A local re-score makes no
    # call and only re-applies cached judgements, so it never fails for want of a selection.
    try:
        provider = args.judge_provider or (active_provider() if args.judge or args.judge_preview else peek_provider())
    except LlmUnavailable as exc:
        print(f"judge: {exc}", file=sys.stderr)
        return 1
    model = args.judge_model or (judge_model(provider) if provider else None)
    limit = args.judge_limit if args.judge_limit > 0 else None
    if args.judge or args.judge_preview:
        # A preview reads the cache and counts what a judged run would send,
        # under the same cap, without calling anything.
        enhancer = LlmFitEnhancer(
            provider, model, threshold=args.judge_threshold, cache_path=FIT_CACHE_PATH,
            limit=limit, identity=identity,
            **({"complete": _no_network, "cache_only": True} if args.judge_preview else {}),
        )
        if args.judge:
            print(
                f"judge: provider={provider} model={model or '(provider default)'} "
                f"threshold={args.judge_threshold} limit={limit or 'none'}",
                flush=True,
            )
    else:
        # Local scoring: judgements already in the cache are re-applied, so a
        # re-score does not throw them away. Nothing is sent: the model call is
        # replaced with one that raises.
        enhancer = local_enhancer(identity, provider, model, args.judge_threshold)

    # The role class is retired (owner 2026-12-10): nothing stamps it and nothing reads it; stored classification results stay in data/cache/fit3.json as history.
    # The fit assessment (P3, retired): its stored answers give the old value shown collapsed on Job Details. Only when the answer store exists.
    # Local and sends nothing, so it never stops a scoring run (fit_assess.stamp_quietly).
    if profile:
        fit_assess.stamp_quietly(jobs, intelligence, profile)
        # The job-ops fit score (owner 2026-12-01): the stored answer orders the Jobs list (listRanking.js); local, never stops scoring.
        jobops_fit.stamp_quietly(jobs, intelligence, profile)
    scored = score_jobs(jobs, intelligence, enhancer, workers=args.workers)
    qualification.stamp_quietly(scored, intelligence, profile)  # the stored match, after scoring (it reads Blocked); local, never stops scoring
    c = enhancer.counts

    # Shadow mode (ENGINE_CONTRACT.md section 7): adds engineShadow to each job
    # and changes no other field, so ranking, labels and priority stay the
    # current score's. A failure here is reported and never stops the run.
    engine, engine_summary = None, None
    try:
        engine = _shadow_engine(profile, intelligence, args.judge, provider, model)
        if engine and args.judge_preview:
            engine_summary = engine.preview(scored)
        elif engine:
            scored = engine.apply(scored)
            engine.save()
            # 1.6 fix 5: with a theta set, rows whose engine answers mark too many must requirements unmet are capped at Good (off by default).
            print(f"engine ceiling: {ceilings.apply_unmet_ceiling(scored)} rows lowered", file=sys.stderr)
            engine_summary = {"enabled": True, **engine.counts, "refusal": engine.refusal,
                              "limit": engine.limit if args.judge else None}
            n = engine.counts
            print(f"engine (shadow): {n['matched']} new calls, {n['cached']} from cache; without output: "
                  f"{n['uncached']} not matched yet (needs a judged run), {n['beyondLimit']} beyond the "
                  f"per-run limit, {n['noRequirements']} with no requirements extracted, {n['closed']} closed; "
                  f"{n['failed']} failed")
    except Exception as exc:  # shadow output is optional; the scoring run is not
        print(f"engine (shadow): skipped after an error: {exc}", file=sys.stderr)
        engine_summary = {"enabled": True, "error": str(exc)[:300]}

    if not args.judge_preview:
        # Visible state: an ad without a current engine answer says "ceiling not evaluated" instead of silently passing the ceiling.
        print(f"engine coverage: {ceilings.stamp_engine_coverage(scored, engine is not None)}", file=sys.stderr)

    if args.judge_preview:
        eligible = c["cached"] + c["uncached"] + c["beyond_limit"]
        print(json.dumps({
            "provider": provider,
            "model": model,
            "leavesServer": provider not in LOCAL_PROVIDERS,
            "threshold": args.judge_threshold,
            "limit": limit,
            "eligible": eligible,
            "cached": c["cached"],
            "toSend": c["uncached"],
            "beyondLimit": c["beyond_limit"],
            "sent": DIGEST_FIELDS,
            "neverSent": NEVER_SENT,
            "engine": engine_summary or {"enabled": False},
        }))
        return 0
    judge_summary = {
        "scored": len(scored),
        "judged": c["judged"],
        "fromCache": c["cached"],
        "beyondLimit": c["beyond_limit"],
        "belowThreshold": c["skipped"],
        "closed": c["closed"],
        "notActive": c["not_active"],
        "failed": c["failed"],
        "refused": c["refused"],
        "refusal": enhancer.refusal,
        "limit": limit if args.judge else None,
        "threshold": args.judge_threshold,
    }
    if args.judge:
        enhancer.save()
        print(
            f"judge: scored {len(scored)} jobs, judged {c['judged'] + c['cached']} "
            f"({c['judged']} new calls, {c['cached']} from cache); "
            f"{c['beyond_limit']} more at or above {args.judge_threshold} left at their local score "
            f"beyond the top {limit or 'all'}; {c['skipped']} below the threshold; {c['failed']} failed"
            + (f"; {c['refused']} refused by the AI gate ({enhancer.refusal})" if c["refused"] else "")
        )
    elif c["cached"]:
        print(f"judge: re-applied {c['cached']} cached judgements (no calls made)")
    if args.min_score > 0:
        # Nothing is hidden: a hand-entered job stays whatever its score.
        scored = [j for j in scored if j.get("manualEntry") or (j.get("matchScore") or 0) >= args.min_score]

    # A job scored without the ad facts (enrichment refused by the AI gate, skipped,
    # failed, or the ad lies outside the allowed places) is marked, never hidden:
    # its role-track and visa caps could not be checked against the ad.
    for job in scored:
        manual_jobs.mark_missing_facts(job)
    without_facts = sum(1 for j in scored if j.get("aiEnrichment") == "missing")

    labels = Counter(j.get("matchLabel") for j in scored)
    weights = resolve_weights(intelligence.get("scoringWeights"))

    payload = {
        "meta": {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "sourceRunId": uuid.uuid4().hex[:12],
            # The run-log record of the discovery run these jobs came from. A Re-score has its own sourceRunId and the
            # same discoveryRunId, so several scorings can point at one record. None: hand-entered jobs only, or an older file.
            "discoveryRunId": (discovered.get("meta") or {}).get("sourceRunId") if isinstance(discovered, dict) else None,
            # Also stamped on every row. 1.1: language cap 25; 1.2: remote and board-country ads restricted to the board country; 1.3: scoreBeforeCaps (list tie-break only);
            # 1.4: visa refusal needs a refusing quote, ad_read / not_read basis, no years comparison; 1.5: no visa or language cap, eligibility states, read status, no-profile-stack guard
            "scoringVersion": SCORING_VERSION,
            "intelligenceGeneratedAt": (intelligence.get("meta") or {}).get("generatedAt"),
            "discoveryGeneratedAt": (discovered.get("meta") or {}).get("generatedAt") if isinstance(discovered, dict) else None,
            "weights": weights,
            "judge": judge_summary,
            "engineShadow": engine_summary or {"enabled": False},
            "aiEnrichment": {"jobsWithoutFacts": without_facts, "jobs": len(scored)},
            "manualJobs": {"count": len(manual), "replacedRows": replaced_rows},
            "quality": {"reduced": True, "reason": args.reduced_quality} if args.reduced_quality
            else {"reduced": False},
            "jobCount": len(scored),
            "summary": {
                "excellent": labels.get("Excellent", 0),
                "strong": labels.get("Strong", 0),
                "good": labels.get("Good", 0),
                "weak": labels.get("Weak", 0),
                "reject": labels.get("Reject", 0),
                "insufficient": sum(1 for j in scored if j.get("dataStatus") in ("insufficient", "not_read")),
                "notRead": sum(1 for j in scored if j.get("readStatus") == "not_read"),
                "insufficientEvidence": sum(1 for j in scored if j.get("readStatus") == "insufficient_evidence"),
            },
        },
        "jobs": scored,
    }

    make_private_dirs(args.output.parent)
    # The re-score is the one writer whose old scored_jobs.json is kept first (<stamp>-pre-rescore.json, the last 3); manual jobs come back from manual_jobs.json.
    # Scored list master in the database: the whole Recalculate result is ONE write transaction (the verified `recalculate` snapshot taken before it is the backup
    # that `<stamp>-pre-rescore.json` is for the file). Otherwise the file, with its backup, as before.
    if not scored_store.write(args.output, payload):
        write_text_with_backup(args.output, fast_json.dumps_scored(payload), new_file_mode=PRIVATE_FILE_MODE, event="rescore", force_mode=True)

    shown = args.output.relative_to(ROOT) if args.output.is_relative_to(ROOT) else args.output
    print(f"Scored {len(scored)} jobs -> {shown}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
