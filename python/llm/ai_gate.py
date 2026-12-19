#!/usr/bin/env python3
"""The AI budget gate: every real model call asks here first, and every one is recorded.

One module for the whole app. Python call sites import it (llm_client.complete_json,
claude_code._run); the Node side (scripts/run-ai.js) runs it as a CLI through
scripts/ai-gate.js, so there is one decision and one ledger.

The rules (owner decisions, 2026-10-29):

- Each provider / model has a class from src/data/aiPricing.json: free, local,
  paid or unknown. Unknown is treated as paid.
- Free and local calls are always allowed (except automatic tasks, below) and
  still recorded.
- A paid call needs a daily and a monthly limit above 0, a known price, and room
  under both limits and under the optional call counts. A budget of 0 (the
  default) refuses every paid call, the Claude Code CLI included.
- Claude Code on the owner's flat subscription (setting `claudeCodeSubscription`, default off): a call by provider
  `claude-code` for an allowlisted feature, while enabled, has class `subscription`: no per-call cost, not counted
  against the budget, recorded in the ledger, and limited by `maxCallsDaily`. Any other feature of `claude-code`
  stays paid and is refused at budget 0. Turning it on, raising the cap or adding a feature needs the owner's confirm.
- An automatic task (run_pipeline.py, enrich_jobs.py without --manual) runs only
  when settings `automation.enabled` is true; default off. This holds for free
  and local providers too.
- The check runs before the call and reserves the estimate under a file lock,
  so parallel workers and the Node server cannot overrun a limit together.
- A refused call raises AiRefused once and is recorded; the caller skips it.
  Nothing here retries.

Files, created at runtime and never committed (data/ai/ is in .gitignore):

    data/ai/settings.json        budget, limits, automation switch (defaults below when missing)
    data/ai/pricing-overrides.json  owner edits to the price table, merged over src/data/aiPricing.json
    data/db/holojob.db, table ai_ledger   the ledger: append-only, one row per line (the old data/ai/usage-ledger.jsonl is only read by the cutover)

Costs are always estimates: tokens times the price-table entry. Tokens are the
provider's own count when it reports one, else characters / 4.
"""

from __future__ import annotations

import contextvars
import json
import math
import os
import re
import sys
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import gate_cli
import gate_settings
import gate_pricing
import secret_store  # exact-value mask for a resolved API key; read-only, never reads the store here
# The names callers and tests use stay reachable as ai_gate.<name>, whichever module holds them (re-exports: some are not used here).
from gate_base import (API_TIER, CLASSES, DEFAULT_TIER, FEATURE_TIER_FEATURES, FREE_CLASSES, MAX_ACTIVE_WINDOW_DAYS, MAX_AMOUNT, MAX_CLASSIFY_RETRIES, MAX_COUNT,
                       MAX_FILTER_PHRASE_CHARS, MAX_FILTER_PHRASES, MAX_JOBS_PAGE_SIZE, ROLE_FILTER_LISTS, ROOT, SERVICE_TIERS, SUBSCRIPTION, SUBSCRIPTION_FEATURES,
                       SUBSCRIPTION_PROVIDER, _atomic_module, _atomic_write, _integer, _limit, _number, _zone_exists, ai_dir, api_tier, is_paid, pricing_overrides_path,
                       pricing_path, settings_path, subscription_settings, tier_from_api)
from gate_ledger import _append, _calls, _data_dir, _ledger_conn, _ledger_locked, _local, _locked, _private_opener, _storage, _thread_lock, read_ledger
from gate_pricing import _base_pricing, _cost, _describe, _entry_key, _local_host, _merge_pricing, _price_loosens, _price_total, _read_overrides, classify, load_pricing, validate_override
from gate_settings import _role_filter_errors

LEDGER_VERSION = 1


# A missing settings file means: no paid call, no automatic AI task.
DEFAULT_SETTINGS = {
    "currency": "USD",
    "dailyLimit": 0,
    "monthlyLimit": 0,
    "maxCallsDaily": None,
    "maxCallsMonthly": None,
    # Re-scrape's per-run limit (owner decision 2026-11-23): one budget shared by its paid steps. null = not set, and then those steps spend nothing.
    # No number is ever supplied by code.
    "runLimitUsd": None,
    "runLimitAds": None,
    # Re-scrape's engine fill sends a redacted evidence index (candidate data): off until the owner turns it on (a loosening, so it needs the confirm).
    "allowEngineFill": False,
    # How many times Re-scrape's classification asks again for an ad whose stored class answer anchors no class (unusable): after this many retries it never asks
    # again (owner decision 2026-11-28; whole number, 0..MAX_CLASSIFY_RETRIES; 0 = never asks again). More retries can spend more, so raising it needs the confirm.
    "classifyRetries": 1,
    # Re-scrape's fit assessment (P3, owner decision 2026-11-30) sends the ad and a structured profile (candidate data, never name, contacts, links,
    # salary or location fields): off until the owner turns it on (a loosening, so it needs the confirm). Its service tier is chosen here (flex is half
    # price and may answer 429 / 503); with fitStandardReask on, a flex-unavailable call is asked once more at standard inside the run limit (owner
    # decision 2026-11-30, an exception to "flex is never retried at standard" for this step only; it can spend more, so turning it on needs the confirm).
    "allowFitAssessment": False,
    # A service tier per feature (owner decision 2026-11-30), so the reading can run on flex while every other feature keeps the selection's tier.
    # {feature: "flex" | "standard"}; a feature not listed takes the selection's tier. Empty by default (unchanged behaviour). Not a confirm-needing change.
    "featureServiceTiers": {},
    "fitServiceTier": "flex",
    "fitStandardReask": False,
    # The job-ops fit score (owner decision 2026-12-01; python/job_scoring/jobops_fit.py): one call per ad with job-ops' original scoring prompt, the ad and
    # the CV summary (candidate data incl. the location line; never name, contacts or links). Off until the owner turns it on (a loosening: the confirm).
    # It uses the fit assessment's tier settings above (fitServiceTier, fitStandardReask) and the run limits (runLimitUsd, runLimitAds).
    "allowJobopsFit": False,
    # The job-ops score at or above which an ad counts as a fit worth applying to (whole number 0..100). A starting value, NOT calibrated (owner
    # 2026-12-01); how the list marks the line is an open owner decision. Not a spend loosening: no confirm. The one place the default is written.
    "minFitScore": 70,
    # The target of the main list (owner spec 2026-12-08, replaces the reading ceiling): Re-scrape's reading walks down the job-ops rank until this many
    # ads are matched at matchMainPercent or more, or none above minFitScore is left (whole number 0..MAX_COUNT; 0 = reads only Applied, Saved and Keep ads).
    # Raising it can spend more, so it needs the confirm.
    "matchTarget": 200,
    # The two match-percentage thresholds of the bands (owner decision 2026-12-09; whole numbers 0..100, the high one never under the main one). A match at
    # matchMainPercent or more is in the main list and counts toward matchTarget. List options: edited on the Jobs page, like minFitScore, no confirm.
    "matchHighPercent": 90,
    "matchMainPercent": 65,
    # Matching a read ad against your profile (python/job_scoring/qualification.py) sends the ad's requirements and a minimal profile record (candidate
    # data; never name, contacts, links, salary or location): off until the owner turns it on (a loosening, so it needs the confirm).
    "allowQualification": False,
    # The ranking layer above the job-ops score (owner brief 2026-12-01; src/modules/jobs/rankingLayer.js; deterministic, no model call). It changes only the
    # Jobs list's order and the Recommended cut, never the displayed score. Every default leaves the behaviour unchanged. The weights are points taken off the
    # score for each unit of a signal (own proposal, not calibrated): ad age per 30 days since the ad was first seen, reposts per repost, work authorization
    # Unconfirmed, work mode not stated. `rankExcludeClosed`: closed / expired ads (not Saved, applied or Keep) leave Recommended. `recommendedPercentile`:
    # null = off; a whole number 1..100 makes the Recommended cut the top N percent of the scored ads instead of minFitScore.
    "rankWeightAdAge": 0,
    "rankWeightReposts": 0,
    "rankWeightAuthUnconfirmed": 0,
    "rankWeightModeNotStated": 0,
    "rankExcludeClosed": True,  # owner decision 2026-12-01: closed and expired ads leave Recommended; Saved, applied and Keep ads stay
    "recommendedPercentile": None,
    # Owner brief 2026-12-15: Recommended leaves out an ad whose detected language is clearly outside the profile's languages (`adLanguageForeign`, stamped at scoring
    # by ad_text_facts.py; Unknown is never left out, Saved and Keep ads stay). A view option only: it blocks nothing and changes no score.
    "hideForeignLanguageAds": True,
    # How many ads the Jobs list loads at a time ("Show more" loads the next ones; whole number, 1..MAX_JOBS_PAGE_SIZE; owner decision 2026-11-24, the server
    # pages the list). Not a spend loosening, so saving it needs no confirm. The one place the default is written.
    "jobsPageSize": 100,
    # The Jobs screen's Active list shows an ad the latest search did not return only while it was seen within this many days (whole days, 1..365;
    # owner decision 2026-11-24). A visibility rule, never proof an ad is closed; All keeps every ad. The one place the default is written.
    "activeWindowDays": 14,
    # Discovery's title filter vocabulary (package 3, owner plan 2026-11-25: it moved here from role_filter.py, the defaults unchanged). Phrases
    # match on word boundaries, lower case with the Serbian diacritics folded. `exclude` is the hard drop, `include` makes a title Target,
    # `near` makes it Near (scoring judges it), `positionWhitelist` is a board's own hand-assigned position that counts as Target. Not a spend
    # loosening, so saving it needs no confirm. The one place the defaults are written; `role_filter_vocabulary` reads it.
    "roleFilter": {
        "positionWhitelist": ["product manager", "product owner"],
        "include": ["product manager", "product owner", "product lead", "head of product", "group product manager", "platform product",
                    "technical product"],
        "near": ["project manager", "delivery manager", "program manager", "programme manager", "product operations", "product ops",
                 "product management", "tpm", "projekt menadzer", "projektni menadzer", "menadzer projekata",
                 "menadzer za upravljanje projektima", "rukovodilac projekta"],
        # "junior", "intern", "praktikant" and "pripravnik" left this list in package 3: seniority is a label, never a drop (owner plan
        # 2026-11-25, role_filter.SENIORITY_LABELS). To undo, add them back in Settings > Job search > Title filter.
        "exclude": ["account manager", "sales manager", "area sales", "brand manager", "category manager", "product technologist"],
    },
    # Reserved per call for the answer before its size is known.
    "estimatedOutputTokens": 2255,  # p90 of 3743 measured calls (scripts/ledger-output-p90.py, 2026-11-27); editable in Settings
    # Day and month boundaries of the limits (IANA name).
    "timezone": "UTC",
    "automation": {"enabled": False},
    # Claude Code on a flat monthly subscription: off until the owner confirms. `features` is the allowlist.
    "claudeCodeSubscription": {"enabled": False, "maxCallsDaily": 5, "features": ["jobAnalysis"]},
}


TRIGGER_ENV = "HOLOJOB_AI_TRIGGER"
AUTOMATION = "automation"
MANUAL = "manual"

_feature: contextvars.ContextVar[str | None] = contextvars.ContextVar("ai_feature", default=None)
_job_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("ai_job_id", default=None)


class AiRefused(RuntimeError):
    """The gate refused this call. It was recorded; skip the call, do not retry it."""

    def __init__(self, reason: str, row: dict | None = None):
        super().__init__(f"AI call refused: {reason}")
        self.reason = reason
        self.row = row or {}


# --- paths and settings ------------------------------------------------------


def load_settings() -> dict:
    """Effective settings; `error` is set when the file exists but cannot be used (then paid calls are refused)."""
    settings = json.loads(json.dumps(DEFAULT_SETTINGS))
    path = settings_path()
    if not path.exists():
        return settings
    try:
        stored = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(stored, dict):
            raise ValueError("not a JSON object")
    except (OSError, ValueError) as exc:
        return {**settings, "error": f"{path.name} unreadable: {exc}"}
    automation = {**settings["automation"], **(stored.get("automation") or {})}
    # A partial roleFilter keeps the default of every list it does not name; a value that is not an object is kept as it is, and
    # role_filter_vocabulary then falls back to the defaults and says so.
    raw_filter = stored.get("roleFilter")
    role_filter = ({**settings["roleFilter"], **raw_filter} if isinstance(raw_filter, dict)
                   else (raw_filter if raw_filter is not None else settings["roleFilter"]))
    raw = stored.get("claudeCodeSubscription")
    # A hand-edited value that is not an object is kept as it is: subscription_settings reads it as off.
    subscription = {**settings["claudeCodeSubscription"], **raw} if isinstance(raw, dict) else (raw if raw is not None else settings["claudeCodeSubscription"])
    return {**settings, **stored, "automation": automation, "claudeCodeSubscription": subscription, "roleFilter": role_filter}


def budget_used_up(settings: dict | None = None, now: datetime | None = None) -> str | None:
    """"daily" or "monthly" when the paid spend of today (or this month, settings timezone) has reached its limit, else None. A limit of 0 counts as used up:
    no paid call could go. Call caps are not part of it. The scheduler uses this to run the free steps only (owner brief 2026-12-15)."""
    settings = load_settings() if settings is None else settings
    used = totals(now, settings)
    if used["today"]["cost"] >= _limit(settings.get("dailyLimit")):
        return "daily"
    if used["thisMonth"]["cost"] >= _limit(settings.get("monthlyLimit")):
        return "monthly"
    return None


def run_limits(settings: dict | None = None) -> tuple[float, int] | None:
    """The per-run limit of Re-scrape's paid steps: (US dollars, ads), or None when either is unset or 0 (then they spend nothing)."""
    settings = load_settings() if settings is None else settings
    usd = _limit(settings.get("runLimitUsd"))
    ads = settings.get("runLimitAds")
    ads = ads if isinstance(ads, int) and not isinstance(ads, bool) and ads > 0 else 0
    return (usd, ads) if usd > 0 and ads > 0 else None


def classify_retries(settings: dict | None = None) -> int:
    """How many times an unusable class answer is asked for again (Settings classifyRetries; the default is DEFAULT_SETTINGS')."""
    settings = load_settings() if settings is None else settings
    value = settings.get("classifyRetries")
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_CLASSIFY_RETRIES else DEFAULT_SETTINGS["classifyRetries"]


def engine_fill_allowed(settings: dict | None = None) -> bool:
    settings = load_settings() if settings is None else settings
    return settings.get("allowEngineFill") is True


def feature_service_tier(feature: str | None = None, settings: dict | None = None) -> str | None:
    """The tier Settings set for this feature (the current gate context's feature when none is given), or None: then the selection's tier applies."""
    feature = feature if feature is not None else _feature.get()
    if feature not in FEATURE_TIER_FEATURES:
        return None
    settings = load_settings() if settings is None else settings
    tiers = settings.get("featureServiceTiers")
    value = tiers.get(feature) if isinstance(tiers, dict) else None
    return value if value in SERVICE_TIERS else None


def fit_assessment_allowed(settings: dict | None = None) -> bool:
    """Always False: the P3 fit assessment is unplugged (owner decision 2026-12-01, job-ops replaces P3; no paid P3 call anywhere). The stored
    allowFitAssessment is still accepted, so an older image's settings file and command keep working, but no code acts on it."""
    return False


def fit_service_tier(settings: dict | None = None) -> str:
    """The tier the fit assessment requests (Settings fitServiceTier; the default is DEFAULT_SETTINGS')."""
    settings = load_settings() if settings is None else settings
    value = settings.get("fitServiceTier")
    return value if value in SERVICE_TIERS else DEFAULT_SETTINGS["fitServiceTier"]


def jobops_fit_allowed(settings: dict | None = None) -> bool:
    settings = load_settings() if settings is None else settings
    return settings.get("allowJobopsFit") is True


def min_fit_score(settings: dict | None = None) -> int:
    """Settings minFitScore, or the default when the stored value is not a whole number 0..100."""
    settings = load_settings() if settings is None else settings
    value = settings.get("minFitScore")
    return value if _integer(value) and 0 <= value <= 100 else DEFAULT_SETTINGS["minFitScore"]


def qualification_allowed(settings: dict | None = None) -> bool:
    """Settings allowQualification: matching sends candidate data, only when the owner allowed it."""
    settings = load_settings() if settings is None else settings
    return settings.get("allowQualification") is True


def match_thresholds(settings: dict | None = None) -> tuple[int, int]:
    """(Settings matchHighPercent, matchMainPercent), or both defaults when either is not a whole number 0..100 or they are the wrong way round."""
    settings = load_settings() if settings is None else settings
    high, main = settings.get("matchHighPercent"), settings.get("matchMainPercent")
    if all(_integer(v) and 0 <= v <= 100 for v in (high, main)) and high >= main:
        return high, main
    return DEFAULT_SETTINGS["matchHighPercent"], DEFAULT_SETTINGS["matchMainPercent"]


def match_target(settings: dict | None = None) -> int:
    """Settings matchTarget (how many matched ads reading walks down to), or the default when the stored value is not a whole number from 0 up."""
    settings = load_settings() if settings is None else settings
    value = settings.get("matchTarget")
    return value if _integer(value) and value >= 0 else DEFAULT_SETTINGS["matchTarget"]


def fit_standard_reask(settings: dict | None = None) -> bool:
    settings = load_settings() if settings is None else settings
    return settings.get("fitStandardReask") is True


def _call_cap(value) -> int | None:
    if value is None:
        return None
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _zone(settings: dict):
    try:
        return ZoneInfo(str(settings.get("timezone") or "UTC"))
    except (ZoneInfoNotFoundError, ValueError):
        return timezone.utc


# --- classification ----------------------------------------------------------


# --- context -----------------------------------------------------------------


@contextmanager
def context(feature: str | None = None, job_id: str | None = None):
    """Name the feature (and job) of the calls made inside; set it in the thread that makes the call."""
    tokens = [_feature.set(feature) if feature is not None else None,
              _job_id.set(str(job_id)) if job_id is not None else None]
    try:
        yield
    finally:
        if tokens[1] is not None:
            _job_id.reset(tokens[1])
        if tokens[0] is not None:
            _feature.reset(tokens[0])


def current_trigger() -> str:
    return AUTOMATION if os.environ.get(TRIGGER_ENV, "").strip().lower() == AUTOMATION else MANUAL


def estimate_tokens(chars: int) -> int:
    return math.ceil(max(0, int(chars or 0)) / 4)


# --- ledger ------------------------------------------------------------------


def _now(now: datetime | None) -> datetime:
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc)


def _bucket():
    return {"calls": 0, "paidCalls": 0, "subscriptionCalls": 0, "refused": 0, "cacheHits": 0,
            "inputTokens": 0, "outputTokens": 0, "cost": 0.0, "unpricedPaidCalls": 0}


def totals(now: datetime | None = None, settings: dict | None = None) -> dict:
    """Today's and this month's usage in the settings' timezone. Spend counts paid allowed calls only."""
    settings = settings or load_settings()
    zone = _zone(settings)
    local_now = _now(now).astimezone(zone)
    day_key, month_key = local_now.date().isoformat(), local_now.strftime("%Y-%m")
    out = {"day": day_key, "month": month_key, "today": _bucket(), "thisMonth": _bucket(),
           "byProvider": {}, "byFeature": {}, "todayByFeature": {}}
    for row in _calls(read_ledger()):
        try:
            when = datetime.fromisoformat(row["ts"]).astimezone(zone)
        except (KeyError, ValueError):
            continue
        if when.strftime("%Y-%m") != month_key:
            continue
        is_today = when.date().isoformat() == day_key
        buckets = [out["thisMonth"]] + ([out["today"]] if is_today else [])
        if is_today:  # spend today by module (read-side only; owner brief 2026-12-01)
            buckets.append(out["todayByFeature"].setdefault(row.get("feature") or "unspecified", _bucket()))
        for key, name in (("byProvider", f"{row.get('provider')}/{row.get('model') or '-'}"),
                          ("byFeature", row.get("feature") or "unspecified")):
            buckets.append(out[key].setdefault(name, _bucket()))
        for b in buckets:
            decision = row.get("decision")
            if decision == "refused":
                b["refused"] += 1
                continue
            if decision == "cache-hit":
                b["cacheHits"] += 1
                continue
            b["calls"] += 1
            if row.get("class") == SUBSCRIPTION:
                b["subscriptionCalls"] += 1
            b["inputTokens"] += int(row.get("inputTokens") or 0)
            b["outputTokens"] += int(row.get("outputTokens") or 0)
            if is_paid(row.get("class", "unknown")):
                b["paidCalls"] += 1
                if row.get("cost") is None or row.get("costUnpriced"):
                    b["unpricedPaidCalls"] += 1
                if row.get("cost") is not None:
                    b["cost"] = round(b["cost"] + float(row["cost"]), 6)
    return out


# --- the gate ----------------------------------------------------------------


@dataclass
class Decision:
    allowed: bool
    reason: str | None
    row: dict = field(default_factory=dict)


def _decide(row: dict, price: dict, settings: dict, now: datetime | None) -> str | None:
    """The refusal reason, or None when the call may go."""
    if row["trigger"] == AUTOMATION and not (settings.get("automation") or {}).get("enabled"):
        return "automatic AI tasks are off (data/ai/settings.json automation.enabled is false)"
    if row["class"] == SUBSCRIPTION:
        cap = subscription_settings(settings)[1]
        if totals(now, settings)["today"]["subscriptionCalls"] + 1 > cap:
            return f"daily Claude subscription call limit reached ({cap})"
        return None
    if not is_paid(row["class"]):
        return None
    label = f"{row['provider']}/{row['model'] or 'default'}"
    if settings.get("error"):
        return f"paid call {label} refused: {settings['error']}"
    daily, monthly = _limit(settings.get("dailyLimit")), _limit(settings.get("monthlyLimit"))
    if daily == 0 or monthly == 0:
        return (f"paid call {label} refused: AI budget is 0 "
                f"(daily {daily:g}, monthly {monthly:g} {settings.get('currency')}; class {row['class']})")
    if not price["priceKnown"]:
        tier = f" (service tier {price['tier']})" if price.get("tier") else ""
        return f"paid call {label}{tier} refused: price unknown; add it to src/data/aiPricing.json with its source"
    limit = price.get("maxInputTokens")
    if limit and row["inputTokens"] > limit:
        return (f"paid call {label} refused: about {row['inputTokens']} input tokens is over {limit}, the context size "
                f"the recorded prices cover; long-context prices are not in src/data/aiPricing.json")
    if price.get("currency") != settings.get("currency"):
        return (f"paid call {label} refused: prices are in {price.get('currency')}, "
                f"the budget in {settings.get('currency')}")
    t = totals(now, settings)
    estimate = row["cost"] or 0.0
    if t["today"]["cost"] + estimate > daily:
        return f"daily AI budget reached ({t['today']['cost']:.4f} + {estimate:.4f} > {daily:g} {settings['currency']})"
    if t["thisMonth"]["cost"] + estimate > monthly:
        return (f"monthly AI budget reached ({t['thisMonth']['cost']:.4f} + {estimate:.4f} > "
                f"{monthly:g} {settings['currency']})")
    cap = _call_cap(settings.get("maxCallsDaily"))
    if cap is not None and t["today"]["paidCalls"] + 1 > cap:
        return f"daily paid call limit reached ({cap})"
    cap = _call_cap(settings.get("maxCallsMonthly"))
    if cap is not None and t["thisMonth"]["paidCalls"] + 1 > cap:
        return f"monthly paid call limit reached ({cap})"
    return None


def _call_row(provider: str, model: str | None, prompt_chars: int, base_url: str | None, feature: str | None,
              job_id: str | None, trigger: str | None, output_tokens: int | None, settings: dict,
              now: datetime | None, service_tier: str | None = None) -> tuple[dict, dict]:
    price = classify(provider, model, base_url, tier=service_tier)
    feature = feature or _feature.get() or "unspecified"
    enabled, _, allowed = subscription_settings(settings)
    if enabled and (provider or "").lower() == SUBSCRIPTION_PROVIDER and feature in allowed:
        price = {**price, "class": SUBSCRIPTION, "inputPerMTok": 0, "outputPerMTok": 0, "priceKnown": True,
                 "source": "Flat Claude subscription; no per-call charge, plan rate limits apply"}
    input_tokens = estimate_tokens(prompt_chars)
    out_tokens = int(output_tokens if output_tokens is not None else settings.get("estimatedOutputTokens") or 0)
    row = {
        "v": LEDGER_VERSION,
        "type": "call",
        "id": uuid.uuid4().hex,
        "ts": _now(now).isoformat(),
        "feature": feature,
        "trigger": trigger or current_trigger(),
        "provider": (provider or "").lower(),
        "model": model or None,
        "class": price["class"],
        "jobId": job_id if job_id is not None else _job_id.get(),
        "cache": "miss",
        "inputTokens": input_tokens,
        "outputTokens": out_tokens,
        "tokensAreEstimate": True,
        "cost": _cost(price, input_tokens, out_tokens),
        "currency": price.get("currency"),
        "costIsEstimate": True,
        "priceKnown": price["priceKnown"],
    }
    if service_tier:
        row["serviceTierRequested"] = service_tier
    return row, price


def check(provider: str, model: str | None, prompt_chars: int, *, base_url: str | None = None,
          feature: str | None = None, job_id: str | None = None, trigger: str | None = None,
          output_tokens: int | None = None, now: datetime | None = None,
          service_tier: str | None = None) -> Decision:
    """What reserve() would decide, without recording anything. For a batch, before its first call."""
    settings = load_settings()
    row, price = _call_row(provider, model, prompt_chars, base_url, feature, job_id, trigger, output_tokens,
                           settings, now, service_tier)
    reason = _decide(row, price, settings, now)
    return Decision(reason is None, reason, row)


def refuse(provider: str, model: str | None, reason, *, base_url: str | None = None, feature: str | None = None,
           job_id: str | None = None) -> None:
    """Record a call the app stopped itself before it reached the gate (no selection, a provider it cannot run)."""
    row, _ = _call_row(provider or "", model, 0, base_url, feature, job_id, None, 0, load_settings(), None)
    record_refused(Decision(False, str(reason)[:300], row))


def record_refused(decision: Decision, skipped: int = 1) -> None:
    """Record a refusal found by check(); `skipped` is how many calls the caller then did not make."""
    row = {**decision.row, "decision": "refused", "reason": decision.reason, "skipped": skipped}
    with _ledger_locked():
        _append(row)


def _scrub(text) -> str:
    """Provider error text for the ledger: any key-like token and e-mail address removed, one line."""
    text = re.sub(r"sk-[\w*.\-]+", "[key]", str(text or ""))
    text = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "[email]", text)
    return re.sub(r"\s+", " ", text).strip()


class Ticket:
    """An allowed call. finish() records what it actually used; call it once, success or not."""

    def __init__(self, row: dict, price: dict, reprice=None):
        self.row = row
        self.price = price
        # reprice(tier) -> the price of the tier that actually served the call; None for a flat-priced call.
        self._reprice = reprice
        self.id = row["id"]
        self._finished = False

    def finish(self, ok: bool, *, input_tokens: int | None = None, output_tokens: int | None = None,
               error: str | None = None, attempts: int | None = None,
               reported_cost_usd: float | None = None, now: datetime | None = None,
               cached_input_tokens: int | None = None, service_tier_actual: str | None = None,
               flex_unavailable: bool = False, http_statuses: list | None = None,
               http_errors: list | None = None) -> None:
        if self._finished:
            return
        self._finished = True
        measured = input_tokens is not None and output_tokens is not None
        tin = int(input_tokens) if measured else self.row["inputTokens"]
        tout = int(output_tokens) if measured else (self.row["outputTokens"] if ok else 0)
        cached = min(max(0, int(cached_input_tokens or 0)), tin) if measured else 0
        # Every HTTP request of the call was answered with an error status (no 2xx, no dropped connection): the provider
        # did not bill it, so it spends nothing. Anything else without measured tokens keeps the pre-call estimate.
        not_billed = (not ok and not measured and bool(http_statuses)
                      and all(isinstance(x, int) and not 200 <= x < 300 for x in http_statuses))
        if not_billed:
            tin = tout = cached = 0
        price = self.price
        requested = self.row.get("serviceTierRequested")
        if self._reprice is not None and requested:
            # Billed at the tier that served the call, not the one asked for. A response that names no tier, or one we
            # do not price (priority, fast, scale), is unpriced; an error before any answer has no actual tier.
            if service_tier_actual is None and not measured:
                price = self._reprice(requested)
            else:
                price = self._reprice(tier_from_api(service_tier_actual))
        result = {
            "v": LEDGER_VERSION,
            "type": "result",
            "id": self.id,
            "ts": _now(now).isoformat(),
            "ok": bool(ok),
            "error": _scrub(error)[:300] or None,
            "inputTokens": tin,
            "outputTokens": tout,
            "tokensAreEstimate": not measured and not not_billed,
            "cost": 0.0 if not_billed else _cost(price, tin, tout, cached),
            "currency": price.get("currency"),
            "costIsEstimate": True,
        }
        if requested:
            result["serviceTierActual"] = service_tier_actual  # as the API reported it (default, flex, ...)
            result["costTier"] = price.get("tier") if price.get("priceKnown") else None
        if measured and cached_input_tokens is not None:
            result["cachedInputTokens"] = cached
        if flex_unavailable:
            result["flexUnavailable"] = True
        if not_billed:
            result["notBilled"] = True
        if http_errors:
            # The provider's own error text per failed request: secrets, e-mails, phones and links removed, cut short.
            result["httpErrors"] = [{"status": e.get("status"), "message": _scrub(e.get("message"))[:200]}
                                    for e in http_errors[:5] if isinstance(e, dict)]
        if http_statuses:
            # One entry per HTTP request the call made (a status code, or "connection error").
            result["httpStatuses"] = [x if isinstance(x, int) else str(x)[:30] for x in http_statuses[:10]]
        if measured and price.get("priceKnown") and price.get("maxInputTokens") and tin > price["maxInputTokens"]:
            result["longContextUnpriced"] = True
        if attempts is not None:
            result["attempts"] = attempts
        if reported_cost_usd is not None:
            result["providerReportedCostUsd"] = reported_cost_usd
        with _ledger_locked():
            _append(result, base=self.row)


def reserve(provider: str, model: str | None, prompt_chars: int, *, base_url: str | None = None,
            feature: str | None = None, job_id: str | None = None, trigger: str | None = None,
            output_tokens: int | None = None, now: datetime | None = None,
            service_tier: str | None = None) -> Ticket:
    """Check and record one call before it is made. Raises AiRefused (already recorded) when it may not go."""
    with _ledger_locked():
        settings = load_settings()
        row, price = _call_row(provider, model, prompt_chars, base_url, feature, job_id, trigger, output_tokens,
                               settings, now, service_tier)
        reason = _decide(row, price, settings, now)
        row.update(decision="refused" if reason else "allowed", reason=reason)
        _append(row)
    if reason:
        print(f"AI gate: {reason}", file=sys.stderr, flush=True)
        raise AiRefused(reason, row)
    return Ticket(row, price, _repricer(row, base_url, price))


def _repricer(row: dict, base_url: str | None, price: dict):
    """The price lookup for the tier that served a call; None when the call has no tier or is flat-priced."""
    if not row.get("serviceTierRequested") or price.get("class") == SUBSCRIPTION:
        return None
    provider, model = row["provider"], row.get("model")
    return lambda tier: classify(provider, model, base_url, tier=tier_from_api_or_none(tier))


def tier_from_api_or_none(tier: str | None) -> str:
    """Our tier name, or a name no price has (so the call is unpriced) when the response named none we price."""
    return tier if tier in SERVICE_TIERS else "unpriced"


def record_cache_hit(provider: str, model: str | None, *, feature: str | None = None,
                     job_id: str | None = None, now: datetime | None = None) -> None:
    """A stored answer served in place of a call: recorded, never counted against the budget."""
    row = {
        "v": LEDGER_VERSION, "type": "call", "id": uuid.uuid4().hex, "ts": _now(now).isoformat(),
        "feature": feature or _feature.get() or "unspecified", "trigger": current_trigger(),
        "provider": (provider or "").lower(), "model": model or None,
        "class": classify(provider, model)["class"], "jobId": job_id if job_id is not None else _job_id.get(),
        "cache": "hit", "decision": "cache-hit", "reason": None, "inputTokens": 0, "outputTokens": 0,
        "tokensAreEstimate": False, "cost": 0.0, "currency": load_pricing().get("currency"),
        "costIsEstimate": True,
    }
    with _ledger_locked():
        _append(row)


RECENT_ROWS = 50
_SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+\S+|api[_-]?key=\S+)", re.IGNORECASE)


def _mask(value):
    return _SECRET.sub("[hidden]", secret_store.mask(value)) if isinstance(value, str) else value


def recent_rows(limit: int = RECENT_ROWS) -> list[dict]:
    """The last `limit` calls, newest first, as the ledger holds them. Read-only; nothing here writes the ledger."""
    return [{k: _mask(v) for k, v in row.items()} for row in reversed(_calls(read_ledger())[-limit:])]


def usage_summary(now: datetime | None = None) -> dict:
    """What GET /api/ai/usage returns: effective settings, totals, the price table, the last calls, and where the files are."""
    settings = load_settings()
    return {
        "settings": public_settings(settings),
        "settingsFile": str(settings_path()),
        "settingsFileExists": settings_path().exists(),
        "ledgerFile": str(_storage().database_path(_data_dir())),
        "pricingFile": str(pricing_path()),
        "pricingOverridesFile": str(pricing_overrides_path()),
        "pricing": load_pricing(),
        "costsAreEstimates": True,
        "recent": recent_rows(),
        **totals(now, settings),
    }


# --- editing the settings and the price table ---------------------------------
#
# One validator and one atomic writer per file, shared by the Settings screen (through the CLI) and nothing else (gate_settings.py, gate_pricing.py).
# Raising what the gate allows needs confirm=True; the ledger is never touched.

SETTINGS_KEYS = tuple(DEFAULT_SETTINGS)


def role_filter_vocabulary(settings: dict | None = None) -> tuple[dict, str | None]:
    """(the four phrase lists, a warning or None). Unusable stored lists never become empty lists: each one that fails validation is the
    default, and the warning says which, so a bad hand edit can never silently drop or keep every ad."""
    settings = load_settings() if settings is None else settings
    stored = settings.get("roleFilter")
    defaults = DEFAULT_SETTINGS["roleFilter"]
    if not isinstance(stored, dict):
        return {k: list(v) for k, v in defaults.items()}, "roleFilter is not an object: the default vocabulary is used"
    out, bad = {}, []
    for key in ROLE_FILTER_LISTS:
        value = stored.get(key, defaults[key])
        if _role_filter_errors({key: value}):
            out[key], bad = list(defaults[key]), bad + [key]
        else:
            out[key] = [" ".join(p.split()) for p in value]
    warning = None
    if bad:
        warning = "unusable, the default list is used: " + ", ".join(f"roleFilter.{key}" for key in bad)
    return out, warning


def public_settings(settings: dict) -> dict:
    """Only the known keys plus `error` when the file is unusable (gate_settings.py)."""
    return gate_settings.public_settings(sys.modules[__name__], settings)


def validate_settings(candidate) -> tuple[dict, list[str]]:
    """(clean settings, errors) (gate_settings.py)."""
    return gate_settings.validate_settings(sys.modules[__name__], candidate)


def _loosening(old: dict, new: dict) -> list[str]:
    return gate_settings._loosening(sys.modules[__name__], old, new)


def save_settings(patch, confirm: bool = False) -> dict:
    """Apply a partial settings object. {ok, settings, warnings} | {ok: False, errors} | {ok: False, needsConfirm, increases}."""
    return gate_settings.save_settings(sys.modules[__name__], patch, confirm)


def save_pricing_overrides(entries, confirm: bool = False) -> dict:
    """Replace the price override list (an empty list restores the shipped table)."""
    return gate_pricing.save_pricing_overrides(sys.modules[__name__], entries, confirm)


# --- CLI (scripts/ai-gate.js) ------------------------------------------------


def _cli(argv: list[str]) -> int:
    return gate_cli.run(sys.modules[__name__], argv)


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
