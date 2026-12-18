"""Which Applied, Saved or Keep ads a Re-scrape left without a score, a reading or an engine answer, and why (owner standing rule 2026-12-08: such an
ad is never left out silently; the owner does not read logs).

It looks at what the ads hold at the END of the run, not at what a step said it did, so an ad a step passed over without a word is still listed (`not_reached`).
The reasons are fixed codes; the Activity screen has the words. Local: nothing is sent.
"""

from __future__ import annotations

import json
from pathlib import Path

import ai_gate
import backlog_rows
import regional_scoring
import run_budget
import scored_store
from work_authorization import outside_allowed_before_enrichment

MAX_LISTED = 60
GROUP_ORDER = ("protected", "all", "new", "existing", "backlog", "rank")
STOPPED = {  # a paid step's stop code -> the reason shown
    run_budget.STOP_RUN_USD: "run_limit", run_budget.STOP_RUN_ADS: "run_limit", run_budget.STOP_CALL_CAP: "run_limit", run_budget.STOP_DAILY: "budget",
    run_budget.STOP_MONTHLY: "budget", run_budget.STOP_GATE: "budget", run_budget.STOP_FAILURES: "failed", run_budget.STOP_NOT_SENT: "not_sent",
    run_budget.STOP_SAFETY_CAP: "run_limit",
}
# Owner spec 2026-12-08: the list names an ad only for an unexpected reason. These are states the owner chose or facts about the ad: one count line.
EXPECTED = ("closed", "blocked", "outside", "below_line", "engine_tier", "engine_off", "jobops_off", "qualify_off", "expiry_unsupported", "expiry_recent")


def _step_reason(step: str, groups: dict, cancelled: bool) -> str:
    found = [named[step] for group in GROUP_ORDER if (named := groups.get(group) or {}).get(step)]
    for one in found:
        if one.get("stopped") in STOPPED:
            return STOPPED[one["stopped"]]
    if any(one.get("failed") for one in found):
        return "failed"
    return "cancelled" if cancelled else "not_reached"


def missing(row: dict | None, *, closed: bool, line: int, prefs: dict, refused: dict[str, set], job_id: str, groups: dict,
            jobops_allowed: bool, engine_allowed: bool, limit_set: bool, cancelled: bool,
            qualify_allowed: bool = False) -> list[dict]:
    """[{step, reason}] for one ad: the steps whose result it does not hold. Empty when it holds them all."""
    score = (row or {}).get("jobopsScore")
    scored = isinstance(score, int)
    read = bool(((row or {}).get("llmFacts") or {}).get("_fingerprint"))
    unevaluated = read and ((row or {}).get("engineCoverage") or {}).get("status") == "not_evaluated"
    unmatched = read and not (row or {}).get("qualification")  # read, but no match percentage and not Blocked
    wanted = [step for step, lacks in (("jobops", not scored), ("reading", not read), ("matching", unmatched),
                                       ("engine", unevaluated)) if lacks]
    if not wanted:
        return []
    if closed or (row or {}).get("isClosed"):
        return [{"step": step, "reason": "closed"} for step in wanted]
    if row is None:
        return [{"step": step, "reason": "not_listed"} for step in wanted]
    blocked = run_budget.is_blocked(row)
    outside = bool(outside_allowed_before_enrichment(row, prefs) or regional_scoring.excluded_before_paid_step(row, prefs))

    def why(step: str) -> str:
        if not (row.get("description") or "").strip():
            return "no_text"
        if job_id in refused.get("reading" if step == "matching" else step, ()):
            return "privacy"
        if not limit_set:
            return "limit_unset"
        if step == "matching":
            return "qualify_off" if not qualify_allowed else "no_score" if not scored else "below_line" if score < line else _step_reason("reading", groups, cancelled)
        if step == "jobops":
            return "jobops_off" if not jobops_allowed else "blocked" if blocked else _step_reason(step, groups, cancelled)
        if step == "engine":
            if not engine_allowed:
                return "engine_off"
            return "blocked" if blocked else "engine_tier" if run_budget.tier_rank(row) not in (0, 1) else _step_reason(step, groups, cancelled)
        if blocked:
            return "blocked"
        if outside:
            return "outside"
        if not scored:
            return "no_score"
        return "below_line" if score < line else _step_reason(step, groups, cancelled)

    return [{"step": step, "reason": why(step)} for step in wanted]


def add_expiry(block: dict, expiry: dict | None) -> dict:
    """Fold the expiry check's own account of the Saved and Keep ads it did not conclusively check (expiry_check.py `protectedLeft`, `expected`) into the record's
    `protectedAds` block: a skipped protected ad is shown on Activity with its reason (owner standing rule 2026-12-08). Unexpected reasons name the ad; the states of
    the source or the interval are one count line."""
    if not isinstance(block, dict) or block.get("unavailable") or not isinstance(expiry, dict):
        return block
    left = [dict(ad, items=list(ad.get("items") or [])) for ad in block.get("left") or []]
    by_id = {ad["jobId"]: ad for ad in left}
    extra = 0
    for one in expiry.get("protectedLeft") or []:
        item = {"step": "expiry", "reason": one["reason"]}
        if one["jobId"] in by_id:
            by_id[one["jobId"]]["items"].append(item)
        else:
            ad = {"jobId": one["jobId"], "title": one.get("title", ""), "company": one.get("company", ""), "items": [item]}
            left.append(ad)
            by_id[one["jobId"]] = ad
    expected = dict(block.get("expected") or {})
    for reason, count in (expiry.get("expected") or {}).items():
        expected[reason] = expected.get(reason, 0) + count
    shown = left[:MAX_LISTED]
    extra = len(left) - len(shown)
    return {**block, "left": shown, "more": (block.get("more") or 0) + extra, **({"expected": expected} if expected else {})}


def check(record: dict, root: Path, *, cancelled: bool = False, runner=None) -> dict:
    """The record's `protectedAds` block: {checked, left: [{jobId, title, company, items}], more, expected: {reason: ads}}, or {unavailable} when it could not
    be worked out. `left` holds unexpected reasons only; an ad lacking something for expected reasons alone is counted in `expected`."""
    try:
        ads = backlog_rows.protected_ads(root, runner)
        if ads is None:
            return {"unavailable": True, "why": "active_list"}
        data = root / "data"
        scored = data / "jobs" / "scored_jobs.json"
        rows = {str(r.get("jobId")): r for r in (scored_store.read(scored)["jobs"] if scored_store.exists(scored) else [])}
        intelligence = data / "intelligence" / "candidate-intelligence.json"
        prefs = (json.loads(intelligence.read_text(encoding="utf-8")).get("jobFitPreferences") or {}) if intelligence.exists() else {}
        settings = ai_gate.load_settings()
        paid = record.get("paid") or {}
        context = {"line": ai_gate.min_fit_score(settings), "prefs": prefs, "groups": paid.get("groups") or {}, "cancelled": cancelled,
                   "refused": {step: set(ids) for step, ids in (paid.get("refused") or {}).items()},
                   "jobops_allowed": ai_gate.jobops_fit_allowed(settings), "engine_allowed": ai_gate.engine_fill_allowed(settings),
                   "qualify_allowed": ai_gate.qualification_allowed(settings),
                   "limit_set": ai_gate.run_limits(settings) is not None}
        left, expected = [], {}
        for ad in ads:
            job_id = str(ad.get("id"))
            found = missing(rows.get(job_id), closed=bool(ad.get("closed")), job_id=job_id, **context)
            items = [item for item in found if item["reason"] not in EXPECTED]
            for reason in {item["reason"] for item in found} - {item["reason"] for item in items}:
                if not items:  # an ad that is listed anyway is not counted twice
                    expected[reason] = expected.get(reason, 0) + 1
            if items:
                left.append({"jobId": job_id, "title": str(ad.get("title") or ""), "company": str(ad.get("company") or ""), "items": items})
        return {"checked": len(ads), "left": left[:MAX_LISTED], "more": max(0, len(left) - MAX_LISTED), **({"expected": expected} if expected else {})}
    except Exception:  # noqa: BLE001 - a report on the run never fails it, and says that it could not report
        return {"unavailable": True, "why": "error"}
