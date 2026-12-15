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
    data/ai/usage-ledger.jsonl   append-only, one JSON object per line

Costs are always estimates: tokens times the price-table entry. Tokens are the
provider's own count when it reports one, else characters / 4.
"""

from __future__ import annotations

import contextvars
import fcntl
import importlib.util
import ipaddress
import json
import math
import os
import re
import sys
import threading
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import secret_store  # exact-value mask for a resolved API key; read-only, never reads the store here

ROOT = Path(__file__).resolve().parents[2]

_atomic_spec = importlib.util.spec_from_file_location("_ai_gate_atomic_write", ROOT / "python" / "job_scoring" / "atomic_write.py")
_atomic_module = importlib.util.module_from_spec(_atomic_spec)
_atomic_spec.loader.exec_module(_atomic_module)

LEDGER_VERSION = 1
CLASSES = ("free", "local", "paid", "unknown")
FREE_CLASSES = {"free", "local"}

# Service tiers of one model (two prices, same model). `standard` is the default tier. The API names differ:
# standard is sent as "default". Any other tier a response reports (priority, fast, scale, auto) has no price here.
SERVICE_TIERS = ("standard", "flex")
DEFAULT_TIER = "standard"
API_TIER = {"standard": "default", "flex": "flex"}
_FROM_API_TIER = {"default": "standard", "flex": "flex"}


def api_tier(tier: str | None) -> str | None:
    """The service_tier value to send for a tier of ours (None: send nothing)."""
    return API_TIER.get(tier) if tier else None


def tier_from_api(value) -> str | None:
    """Our tier name for the service_tier a response reports; None when it is one we do not price."""
    return _FROM_API_TIER.get(str(value).lower()) if isinstance(value, str) else None

MAX_JOBS_PAGE_SIZE = 1000
MAX_ACTIVE_WINDOW_DAYS = 365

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

# Features the subscription allowlist may name: the browser AI features and the three that always call the Claude Code CLI.
SUBSCRIPTION_FEATURES = (
    "jobAnalysis", "resumeEnhancement", "coverLetter", "interviewPrep", "outreach", "careerStrategy", "skillGap",
    "applicationStrategy", "companyIntelligence", "tailoring", "job-import", "project-scan",
)
SUBSCRIPTION = "subscription"
SUBSCRIPTION_PROVIDER = "claude-code"

TRIGGER_ENV = "HOLOJOB_AI_TRIGGER"
AUTOMATION = "automation"
MANUAL = "manual"

_feature: contextvars.ContextVar[str | None] = contextvars.ContextVar("ai_feature", default=None)
_job_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("ai_job_id", default=None)
_thread_lock = threading.RLock()


class AiRefused(RuntimeError):
    """The gate refused this call. It was recorded; skip the call, do not retry it."""

    def __init__(self, reason: str, row: dict | None = None):
        super().__init__(f"AI call refused: {reason}")
        self.reason = reason
        self.row = row or {}


# --- paths and settings ------------------------------------------------------


def ai_dir() -> Path:
    return Path(os.environ.get("HOLOJOB_AI_DIR") or ROOT / "data" / "ai")


def settings_path() -> Path:
    return ai_dir() / "settings.json"


def ledger_path() -> Path:
    return ai_dir() / "usage-ledger.jsonl"


def pricing_path() -> Path:
    return Path(os.environ.get("HOLOJOB_AI_PRICING") or ROOT / "src" / "data" / "aiPricing.json")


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


def _limit(value) -> float:
    """A currency limit; missing, null or anything not a positive number counts as 0."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return number if number > 0 and math.isfinite(number) else 0.0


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


FEATURE_TIER_FEATURES = ("enrichment", "qualification", "fit3-classify", "evidence-matcher")  # the features whose tier Settings may set apart (fit: fitServiceTier)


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


def _local_host(base_url: str | None) -> bool:
    if not base_url:
        return True
    host = (urlparse(base_url).hostname or "").lower()
    if not host or host == "localhost" or "." not in host or host.endswith((".local", ".internal")):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_private


def pricing_overrides_path() -> Path:
    return ai_dir() / "pricing-overrides.json"


def _read_overrides() -> list[dict]:
    try:
        stored = json.loads(pricing_overrides_path().read_text(encoding="utf-8"))
        entries = stored.get("entries") if isinstance(stored, dict) else None
        return [e for e in entries or [] if isinstance(e, dict)]
    except (OSError, ValueError):
        return []


def _entry_key(entry: dict) -> tuple[str, str]:
    return str(entry.get("provider", "")).lower(), str(entry.get("model") or "*")


def _base_pricing() -> dict:
    try:
        return json.loads(pricing_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"currency": None, "entries": []}


def _merge_pricing(base: dict, overrides: list[dict]) -> dict:
    pending = {_entry_key(e): {**e, "origin": "override"} for e in overrides}
    entries = [pending.pop(_entry_key(e), None) or {**e, "origin": "default"} for e in base.get("entries") or []]
    return {**base, "entries": entries + list(pending.values())}


def load_pricing() -> dict:
    """The shipped price table with the owner's overrides (data/ai/pricing-overrides.json) merged by provider / model."""
    return _merge_pricing(_base_pricing(), _read_overrides())


def classify(provider: str, model: str | None = None, base_url: str | None = None,
             pricing: dict | None = None, tier: str | None = None) -> dict:
    """{class, inputPerMTok, cachedInputPerMTok, outputPerMTok, priceKnown, tier, maxInputTokens, currency, source,
    checkedAt} for one provider / model. An entry with `tiers` is priced by `tier` (default standard); a tier it does
    not list, or one that is incomplete, is unpriced. An entry without `tiers` has one price for every tier."""
    pricing = pricing or load_pricing()
    name = (provider or "").lower()
    entries = [e for e in pricing.get("entries") or [] if str(e.get("provider", "")).lower() == name]
    entry = next((e for e in entries if e.get("model") == model), None) or next(
        (e for e in entries if e.get("model") == "*"), None)
    if entry is None:
        return {"class": "unknown", "inputPerMTok": None, "cachedInputPerMTok": None, "outputPerMTok": None,
                "priceKnown": False, "tier": tier, "maxInputTokens": None,
                "currency": pricing.get("currency"), "source": None, "checkedAt": None}
    cls = entry.get("class") if entry.get("class") in CLASSES else "unknown"
    if cls == "local" and not _local_host(base_url):
        # Same software, someone else's machine: its bill is not known.
        cls = "unknown"
    tiers = entry.get("tiers") if isinstance(entry.get("tiers"), dict) else None
    price_tier = None
    source_prices = entry
    if tiers is not None:
        price_tier = tier or DEFAULT_TIER
        source_prices = tiers.get(price_tier) if isinstance(tiers.get(price_tier), dict) else {}
    price_in, price_out = source_prices.get("inputPerMTok"), source_prices.get("outputPerMTok")
    known = isinstance(price_in, (int, float)) and isinstance(price_out, (int, float))
    cached = source_prices.get("cachedInputPerMTok")
    limit = entry.get("maxInputTokens")
    return {
        "class": cls,
        "inputPerMTok": price_in if known else None,
        "cachedInputPerMTok": cached if known and isinstance(cached, (int, float)) else None,
        "outputPerMTok": price_out if known else None,
        "priceKnown": known,
        "tier": price_tier,
        "maxInputTokens": limit if isinstance(limit, int) and limit > 0 else None,
        "currency": pricing.get("currency"),
        "source": entry.get("source"),
        "checkedAt": entry.get("checkedAt"),
    }


def is_paid(cls: str) -> bool:
    """Paid, unknown and anything not listed count against the budget; the flat subscription does not."""
    return cls not in FREE_CLASSES and cls != SUBSCRIPTION


def subscription_settings(settings: dict) -> tuple[bool, int, list]:
    """(enabled, daily call cap, allowlist) from possibly hand-edited settings; anything malformed means off."""
    raw = settings.get("claudeCodeSubscription")
    if not isinstance(raw, dict) or raw.get("enabled") is not True:
        return False, 0, []
    cap = raw.get("maxCallsDaily")
    features = raw.get("features")
    if not _integer(cap) or cap < 0 or not isinstance(features, list):
        return False, 0, []
    return True, cap, [f for f in features if isinstance(f, str)]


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


def _cost(price: dict, input_tokens: int, output_tokens: int, cached_tokens: int = 0) -> float | None:
    """Cost of one call. `input_tokens` counts the cached ones too (prompt_tokens); those are billed at the cached rate,
    or at the full input rate when the table has no cached price. Above the price's short-context limit the cost is
    unknown (long-context prices are not recorded), never guessed."""
    if not price["priceKnown"]:
        return None
    limit = price.get("maxInputTokens")
    if limit and input_tokens > limit:
        return None
    cached = min(max(0, int(cached_tokens or 0)), input_tokens)
    cached_rate = price.get("cachedInputPerMTok")
    if cached_rate is None:
        cached_rate = price["inputPerMTok"]
    return round((input_tokens - cached) * price["inputPerMTok"] / 1e6 + cached * cached_rate / 1e6
                 + output_tokens * price["outputPerMTok"] / 1e6, 6)


# --- ledger ------------------------------------------------------------------


def _now(now: datetime | None) -> datetime:
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc)


def _private_opener(path, flags):
    """For open(): a file this creates is 600; an existing file keeps its mode."""
    return os.open(path, flags, _atomic_module.PRIVATE_FILE_MODE)


@contextmanager
def _locked():
    """One writer at a time across threads and processes (Python and the Node server's CLI calls)."""
    directory = ai_dir()
    _atomic_module.make_private_dirs(directory)
    with _thread_lock:
        with open(directory / ".ledger.lock", "a", opener=_private_opener) as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(handle, fcntl.LOCK_UN)


# Where the ledger lives is `<data>/config/storage.json` "ai_ledger" (python/storage/storage_config.py): "json" (the default) is the JSONL file
# under the flock, "sqlite" is the ai_ledger table of data/db/holojob.db, where a write transaction (BEGIN IMMEDIATE) replaces the .ledger.lock for the
# ledger and the check-and-record of reserve() stays one atomic step. The flock stays for settings.json and the pricing overrides.
_local = threading.local()


def _data_dir() -> Path:
    return ai_dir().parent


def _storage():
    path = str(ROOT / "python")
    if path not in sys.path:
        sys.path.append(path)
    import storage.storage_config as config  # noqa: PLC0415 - lazy: this file is also run as a script from python/llm
    return config


def _ledger_backend() -> str:
    return _storage().backend(_data_dir(), "ai_ledger")


def _ledger_conn():
    """This thread's connection to the master database (opened once per thread and data folder; fails closed when it is not ready)."""
    cache = _local.__dict__.setdefault("conns", {})
    key = str(_data_dir())
    if key not in cache:
        cache[key] = _storage().open_store_db(_data_dir())
    return cache[key]


@contextmanager
def _ledger_locked():
    """The one-writer-at-a-time step of every ledger write (and of reserve's check-and-record)."""
    if _ledger_backend() == "json":
        with _locked():
            yield
        return
    from storage.tx import tx  # noqa: PLC0415
    conn = _ledger_conn()
    with tx(conn, "write"):
        _local.tx_conn = conn
        try:
            yield
        finally:
            _local.tx_conn = None


def _append(row: dict, base: dict | None = None) -> None:
    """Append one row; the ledger is never rewritten or truncated. A resolved API key is masked first (secret_store). `base` is the call row of a result row."""
    row = {k: secret_store.mask(v) if isinstance(v, str) else v for k, v in row.items()}
    if _ledger_backend() == "sqlite":
        from storage import ledger_repo  # noqa: PLC0415
        conn = getattr(_local, "tx_conn", None)
        if conn is None:
            raise RuntimeError("ledger write outside _ledger_locked()")
        ledger_repo.append(conn, row, base)
        return
    with open(ledger_path(), "a", encoding="utf-8", opener=_private_opener) as handle:
        handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        handle.flush()
        os.fsync(handle.fileno())


def read_ledger() -> list[dict]:
    if _ledger_backend() == "sqlite":
        from storage import ledger_repo  # noqa: PLC0415
        conn = getattr(_local, "tx_conn", None)
        if conn is not None:
            return ledger_repo.read_all(conn)
        from storage.tx import tx  # noqa: PLC0415
        conn = _ledger_conn()
        with tx(conn, "read"):
            return ledger_repo.read_all(conn)
    path = ledger_path()
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue  # a torn last line from a crash is skipped, never repaired in place
        if isinstance(row, dict):
            rows.append(row)
    return rows


def _calls(rows: list[dict]) -> list[dict]:
    """Call rows merged with their result row (actual tokens and cost when known)."""
    results = {r.get("id"): r for r in rows if r.get("type") == "result"}
    merged = []
    for row in rows:
        if row.get("type") != "call":
            continue
        result = results.get(row.get("id"))
        if result:
            row = {**row, **{k: result[k] for k in ("inputTokens", "outputTokens", "tokensAreEstimate", "cost", "cachedInputTokens",
                                  "serviceTierActual", "costTier", "flexUnavailable", "longContextUnpriced",
                                  "httpStatuses", "httpErrors", "notBilled")
                             if k in result and result[k] is not None},
                   "ok": result.get("ok"), "error": result.get("error")}
            if "costTier" in result and result.get("cost") is None:
                # Served at a tier with no price (or beyond the priced context): the pre-call estimate keeps counting
                # against the budget, so unknown spend is never read as zero, and the call is flagged unpriced.
                row = {**row, "costUnpriced": True}
        merged.append(row)
    return merged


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
        "ledgerFile": str(ledger_path() if _ledger_backend() == "json" else _storage().database_path(_data_dir())),
        "pricingFile": str(pricing_path()),
        "pricingOverridesFile": str(pricing_overrides_path()),
        "pricing": load_pricing(),
        "costsAreEstimates": True,
        "recent": recent_rows(),
        **totals(now, settings),
    }


# --- editing the settings and the price table ---------------------------------
#
# One validator and one atomic writer, shared by the Settings screen (through the CLI below)
# and nothing else. Raising what the gate allows needs confirm=True; the ledger is never touched.

SETTINGS_KEYS = tuple(DEFAULT_SETTINGS)
_CURRENCY = re.compile(r"[A-Z]{3}")
_TZ_NAME = re.compile(r"[A-Za-z0-9_+\-]+(/[A-Za-z0-9_+\-]+)*")
_PROVIDER = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
MAX_AMOUNT = 1_000_000
MAX_COUNT = 10_000_000
MAX_CLASSIFY_RETRIES = 5


ROLE_FILTER_LISTS = ("positionWhitelist", "include", "near", "exclude")
MAX_FILTER_PHRASES = 200
MAX_FILTER_PHRASE_CHARS = 80


def _role_filter_errors(value) -> list[str]:
    """What is wrong with a roleFilter object (partial allowed). An empty `include` is refused: it would turn every title into a drop."""
    if not isinstance(value, dict):
        return ["roleFilter must be an object"]
    errors = [f"unknown setting: roleFilter.{key}" for key in value if key not in ROLE_FILTER_LISTS]
    for key in ROLE_FILTER_LISTS:
        if key not in value:
            continue
        phrases = value[key]
        if not (isinstance(phrases, list) and len(phrases) <= MAX_FILTER_PHRASES and all(
                isinstance(p, str) and p.strip() and len(p.strip()) <= MAX_FILTER_PHRASE_CHARS for p in phrases)):
            errors.append(f"roleFilter.{key} must be a list of at most {MAX_FILTER_PHRASES} phrases, each 1 to {MAX_FILTER_PHRASE_CHARS} characters")
        elif key == "include" and not phrases:
            errors.append("roleFilter.include must name at least one phrase: with none, every title would be dropped")
    return errors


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
    """Only the known keys (a hand-edited file may carry others) plus `error` when the file is unusable."""
    out = {k: settings.get(k, DEFAULT_SETTINGS[k]) for k in SETTINGS_KEYS}
    out["automation"] = {"enabled": bool((settings.get("automation") or {}).get("enabled"))}
    enabled, cap, features = subscription_settings(settings)
    stored = settings.get("claudeCodeSubscription") if isinstance(settings.get("claudeCodeSubscription"), dict) else {}
    out["claudeCodeSubscription"] = {
        "enabled": enabled,
        "maxCallsDaily": cap if enabled else (stored.get("maxCallsDaily") if _integer(stored.get("maxCallsDaily")) else 5),
        "features": features if enabled else [f for f in (stored.get("features") or []) if isinstance(f, str)] or ["jobAnalysis"],
    }
    out["roleFilter"] = role_filter_vocabulary(settings)[0]
    if settings.get("error"):
        out["error"] = settings["error"]
    return out


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _integer(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _zone_exists(name: str) -> bool:
    if not name or not _TZ_NAME.fullmatch(name):
        return False
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return False
    return True


def validate_settings(candidate) -> tuple[dict, list[str]]:
    """(clean settings, errors). Strict: unknown keys, wrong types, negatives, bad zone or currency are errors."""
    errors: list[str] = []
    if not isinstance(candidate, dict):
        return {}, ["settings must be a JSON object"]
    for key in candidate:
        if key not in SETTINGS_KEYS:
            errors.append(f"unknown setting: {key}")
    automation = candidate.get("automation", {})
    if not isinstance(automation, dict):
        errors.append("automation must be an object")
    else:
        for key in automation:
            if key != "enabled":
                errors.append(f"unknown setting: automation.{key}")
        if "enabled" in automation and not isinstance(automation["enabled"], bool):
            errors.append("automation.enabled must be true or false")
    subscription = candidate.get("claudeCodeSubscription", {})
    if not isinstance(subscription, dict):
        errors.append("claudeCodeSubscription must be an object")
    else:
        for key in subscription:
            if key not in ("enabled", "maxCallsDaily", "features"):
                errors.append(f"unknown setting: claudeCodeSubscription.{key}")
        if "enabled" in subscription and not isinstance(subscription["enabled"], bool):
            errors.append("claudeCodeSubscription.enabled must be true or false")
        if "maxCallsDaily" in subscription and not (
                _integer(subscription["maxCallsDaily"]) and 1 <= subscription["maxCallsDaily"] <= MAX_COUNT):
            errors.append(f"claudeCodeSubscription.maxCallsDaily must be a whole number from 1 to {MAX_COUNT}")
        if "features" in subscription:
            names = subscription["features"]
            if not (isinstance(names, list) and names and all(isinstance(n, str) for n in names)):
                errors.append("claudeCodeSubscription.features must be a non-empty list of feature names")
            else:
                errors.extend(f"unknown feature: claudeCodeSubscription.features.{n}"
                              for n in names if n not in SUBSCRIPTION_FEATURES)
    if "roleFilter" in candidate:
        errors.extend(_role_filter_errors(candidate["roleFilter"]))
    for key in ("dailyLimit", "monthlyLimit"):
        if key in candidate and not (_number(candidate[key]) and 0 <= candidate[key] <= MAX_AMOUNT):
            errors.append(f"{key} must be a number from 0 to {MAX_AMOUNT}")
    for key in ("maxCallsDaily", "maxCallsMonthly"):
        if key in candidate and candidate[key] is not None and not (
                _integer(candidate[key]) and 0 <= candidate[key] <= MAX_COUNT):
            errors.append(f"{key} must be a whole number from 0 to {MAX_COUNT}, or empty for no limit")
    if "runLimitUsd" in candidate and candidate["runLimitUsd"] is not None and not (
            _number(candidate["runLimitUsd"]) and 0 <= candidate["runLimitUsd"] <= MAX_AMOUNT):
        errors.append(f"runLimitUsd must be a number from 0 to {MAX_AMOUNT}, or empty for not set")
    if "runLimitAds" in candidate and candidate["runLimitAds"] is not None and not (
            _integer(candidate["runLimitAds"]) and 0 <= candidate["runLimitAds"] <= MAX_COUNT):
        errors.append(f"runLimitAds must be a whole number from 0 to {MAX_COUNT}, or empty for not set")
    if "jobsPageSize" in candidate and not (
            _integer(candidate["jobsPageSize"]) and 1 <= candidate["jobsPageSize"] <= MAX_JOBS_PAGE_SIZE):
        errors.append(f"jobsPageSize must be a whole number of ads from 1 to {MAX_JOBS_PAGE_SIZE}")
    if "activeWindowDays" in candidate and not (
            _integer(candidate["activeWindowDays"]) and 1 <= candidate["activeWindowDays"] <= MAX_ACTIVE_WINDOW_DAYS):
        errors.append(f"activeWindowDays must be a whole number of days from 1 to {MAX_ACTIVE_WINDOW_DAYS}")
    if "classifyRetries" in candidate and not (
            _integer(candidate["classifyRetries"]) and 0 <= candidate["classifyRetries"] <= MAX_CLASSIFY_RETRIES):
        errors.append(f"classifyRetries must be a whole number from 0 to {MAX_CLASSIFY_RETRIES}")
    if "allowEngineFill" in candidate and not isinstance(candidate["allowEngineFill"], bool):
        errors.append("allowEngineFill must be true or false")
    for key in ("allowFitAssessment", "fitStandardReask", "allowJobopsFit", "allowQualification"):
        if key in candidate and not isinstance(candidate[key], bool):
            errors.append(f"{key} must be true or false")
    if "featureServiceTiers" in candidate:
        tiers = candidate["featureServiceTiers"]
        # null removes that feature's own tier (then the selection's tier applies); a feature not named keeps its stored tier.
        if not isinstance(tiers, dict) or any(k not in FEATURE_TIER_FEATURES or (v is not None and v not in SERVICE_TIERS) for k, v in tiers.items()):
            errors.append(f"featureServiceTiers maps one of {', '.join(FEATURE_TIER_FEATURES)} to one of {', '.join(SERVICE_TIERS)}, or null to remove it")
    if "minFitScore" in candidate and not (_integer(candidate["minFitScore"]) and 0 <= candidate["minFitScore"] <= 100):
        errors.append("minFitScore must be a whole number from 0 to 100")
    for key in ("matchHighPercent", "matchMainPercent"):
        if key in candidate and not (_integer(candidate[key]) and 0 <= candidate[key] <= 100):
            errors.append(f"{key} must be a whole number from 0 to 100")
    if "matchTarget" in candidate and not (_integer(candidate["matchTarget"]) and 0 <= candidate["matchTarget"] <= MAX_COUNT):
        errors.append(f"matchTarget must be a whole number from 0 to {MAX_COUNT}")
    for key in ("rankWeightAdAge", "rankWeightReposts", "rankWeightAuthUnconfirmed", "rankWeightModeNotStated"):
        value = candidate.get(key, 0)
        if key in candidate and not (isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and 0 <= value <= 100):
            errors.append(f"{key} must be a number from 0 to 100 (points taken off the score)")
    if "rankExcludeClosed" in candidate and not isinstance(candidate["rankExcludeClosed"], bool):
        errors.append("rankExcludeClosed must be true or false")
    if "hideForeignLanguageAds" in candidate and not isinstance(candidate["hideForeignLanguageAds"], bool):
        errors.append("hideForeignLanguageAds must be true or false")
    if "recommendedPercentile" in candidate and candidate["recommendedPercentile"] is not None and not (
            _integer(candidate["recommendedPercentile"]) and 1 <= candidate["recommendedPercentile"] <= 100):
        errors.append("recommendedPercentile must be empty or a whole number from 1 to 100")
    if "fitServiceTier" in candidate and candidate["fitServiceTier"] not in SERVICE_TIERS:
        errors.append(f"fitServiceTier must be one of {', '.join(SERVICE_TIERS)}")
    if "estimatedOutputTokens" in candidate and not (
            _integer(candidate["estimatedOutputTokens"]) and 0 <= candidate["estimatedOutputTokens"] <= MAX_COUNT):
        errors.append(f"estimatedOutputTokens must be a whole number from 0 to {MAX_COUNT}")
    if "currency" in candidate and not (
            isinstance(candidate["currency"], str) and _CURRENCY.fullmatch(candidate["currency"])):
        errors.append("currency must be a three-letter code such as USD")
    if "timezone" in candidate and not (
            isinstance(candidate["timezone"], str) and _zone_exists(candidate["timezone"])):
        errors.append("timezone must be an IANA name known to this server, such as Europe/Belgrade")
    return candidate, errors


def _loosening(old: dict, new: dict) -> list[str]:
    """What the change lets the gate allow that it did not before (each needs the owner's confirm)."""
    out = []
    for key, label in (("dailyLimit", "daily limit"), ("monthlyLimit", "monthly limit")):
        if _limit(new[key]) > _limit(old[key]):
            out.append(f"{label} up: {_limit(old[key]):g} -> {_limit(new[key]):g} {new['currency']}")
    for key, label in (("maxCallsDaily", "daily call limit"), ("maxCallsMonthly", "monthly call limit")):
        before, after = old[key], new[key]
        if after is None and before is not None:
            out.append(f"{label} removed (was {before})")
        elif after is not None and before is not None and after > before:
            out.append(f"{label} up: {before} -> {after}")
    if _limit(new["runLimitUsd"]) > _limit(old["runLimitUsd"]):
        out.append(f"Re-scrape run limit up: {_limit(old['runLimitUsd']):g} -> {_limit(new['runLimitUsd']):g} {new['currency']} per run")
    if (new["runLimitAds"] or 0) > (old["runLimitAds"] or 0):
        out.append(f"Re-scrape ads per run up: {old['runLimitAds'] or 0} -> {new['runLimitAds']}")
    if new["matchTarget"] > match_target(old):
        out.append(f"target of matched ads up: {match_target(old)} -> {new['matchTarget']} (reading walks further down the list)")
    if new["allowQualification"] and not old.get("allowQualification"):
        out.append("matching allowed: it sends an ad's requirements and a minimal record of your profile (no name, contacts, links, salary or location) to the AI provider")
    if new["classifyRetries"] > old["classifyRetries"]:
        out.append(f"classification retries up: {old['classifyRetries']} -> {new['classifyRetries']} (an unusable class answer is asked for again that many times)")
    if new["allowEngineFill"] and not old["allowEngineFill"]:
        out.append("Re-scrape engine fill allowed: it sends the ad and a redacted evidence index built from your profile to the AI provider")
    if new["allowJobopsFit"] and not old["allowJobopsFit"]:
        out.append("job-ops fit score allowed: it sends the ad and your CV summary (incl. location, relocation and work mode; no name, contacts or links) to the AI provider")
    if new["fitStandardReask"] and not old["fitStandardReask"]:
        out.append("job-ops fit score: a call flex cannot serve is asked once more at the standard tier (about twice the price), inside the run limit")
    if new["estimatedOutputTokens"] < old["estimatedOutputTokens"]:
        out.append(f"estimated output tokens down: {old['estimatedOutputTokens']} -> {new['estimatedOutputTokens']} "
                   "(each call reserves less budget)")
    if new["timezone"] != old["timezone"]:
        out.append(f"timezone changes where the day and month limits start: {old['timezone']} -> {new['timezone']}")
    if new["currency"] != old["currency"]:
        out.append(f"currency changes: {old['currency']} -> {new['currency']}")
    if new["automation"]["enabled"] and not old["automation"]["enabled"]:
        out.append("automatic AI tasks turned on")
    before, after = old["claudeCodeSubscription"], new["claudeCodeSubscription"]
    if after["enabled"]:
        listed = ", ".join(after["features"])
        if not before["enabled"]:
            out.append(f"Claude Code calls for: {listed} will count as part of your flat Claude subscription, not "
                       f"against the AI budget (recorded with cost 0). Limit: {after['maxCallsDaily']} calls per day. "
                       "These calls use your Claude plan's usage allowance, which is shared with your own Claude Code "
                       "use, and send the redacted job ad and a profile summary to Anthropic. Per-token paid "
                       "providers stay blocked at budget 0.")
        else:
            if after["maxCallsDaily"] > before["maxCallsDaily"]:
                out.append(f"Claude subscription daily call limit up: {before['maxCallsDaily']} -> {after['maxCallsDaily']}")
            added = [n for n in after["features"] if n not in before["features"]]
            if added:
                out.append(f"Claude subscription now also covers: {', '.join(added)} (no budget check, daily call limit only)")
    return out


def _atomic_write(path: Path, data: dict) -> None:
    """A reader sees the old file or the new one, never half. An existing file keeps its mode; a new one is 600."""
    _atomic_module.write_text_atomic(
        path, json.dumps(data, indent=2, ensure_ascii=False) + "\n", new_file_mode=_atomic_module.PRIVATE_FILE_MODE
    )


def save_settings(patch, confirm: bool = False) -> dict:
    """Apply a partial settings object. {ok, settings, warnings} | {ok: False, errors} | {ok: False, needsConfirm, increases}."""
    patch, errors = validate_settings(patch)
    if errors:
        return {"ok": False, "errors": errors}
    with _locked():
        current = public_settings(load_settings())
        current.pop("error", None)
        # A partial payload changes only what it names: omitted keys keep their stored value, and the objects merge one level deep
        # (featureServiceTiers too, where null removes a feature's tier), so saving one feature's tier never resets another's.
        stored_tiers = current["featureServiceTiers"] if isinstance(current.get("featureServiceTiers"), dict) else {}
        tiers = {k: v for k, v in {**stored_tiers, **(patch.get("featureServiceTiers") or {})}.items() if v is not None}
        nested = ("automation", "claudeCodeSubscription", "roleFilter", "featureServiceTiers")
        merged = {**current, **{k: v for k, v in patch.items() if k not in nested}, "featureServiceTiers": tiers,
                  "automation": {**current["automation"], **(patch.get("automation") or {})},
                  "roleFilter": {**current["roleFilter"], **(patch.get("roleFilter") or {})},
                  "claudeCodeSubscription": {**current["claudeCodeSubscription"], **(patch.get("claudeCodeSubscription") or {})}}
        if ("matchHighPercent" in patch or "matchMainPercent" in patch) and merged["matchHighPercent"] < merged["matchMainPercent"]:
            return {"ok": False, "errors": ["the higher match threshold must not be under the lower one"]}
        increases = _loosening(public_settings(load_settings()), merged)
        if increases and not confirm:
            return {"ok": False, "needsConfirm": True, "increases": increases}
        _atomic_write(settings_path(), merged)
        saved = public_settings(load_settings())
    warnings = []
    pricing_currency = load_pricing().get("currency")
    if pricing_currency and pricing_currency != saved["currency"]:
        warnings.append(f"prices are in {pricing_currency}: every paid call is refused while the budget is in {saved['currency']}")
    return {"ok": True, "settings": saved, "warnings": warnings, "increases": increases}


def validate_override(entry) -> tuple[dict, list[str]]:
    """One price-table override. free / local / paid-with-price need a source note; unknown stays paid."""
    if not isinstance(entry, dict):
        return {}, ["each price entry must be an object"]
    errors = [f"unknown price field: {k}" for k in entry
              if k not in ("provider", "model", "class", "inputPerMTok", "outputPerMTok", "source", "checkedAt")]
    provider, model, cls = entry.get("provider"), entry.get("model", "*"), entry.get("class")
    if not (isinstance(provider, str) and _PROVIDER.fullmatch(provider.lower())):
        errors.append("provider must be a short lowercase name")
    if not (isinstance(model, str) and 0 < len(model) <= 120 and model.isprintable()):
        errors.append('model must be a model name or "*"')
    if cls not in CLASSES:
        errors.append(f"class must be one of {', '.join(CLASSES)}")
    prices = [entry.get("inputPerMTok"), entry.get("outputPerMTok")]
    priced = [p is not None for p in prices]
    if any(priced) != all(priced):
        errors.append("set both prices or neither")
    elif all(priced):
        if not all(_number(p) and 0 <= p <= MAX_AMOUNT for p in prices):
            errors.append(f"prices must be numbers from 0 to {MAX_AMOUNT}")
        elif cls in FREE_CLASSES and any(p != 0 for p in prices):
            errors.append(f"a {cls} model has price 0")
        elif cls == "unknown":
            errors.append("an unknown model has no price")
    source = entry.get("source")
    source = source.strip() if isinstance(source, str) else None
    if cls in FREE_CLASSES or (cls == "paid" and all(priced)):
        if not source:
            errors.append(f"a source note is required to set {entry.get('model', '*')} to {cls}"
                          + (" with a price" if cls == "paid" else ""))
    if source and len(source) > 500:
        errors.append("source note is too long (500 characters)")
    if errors:
        return {}, errors
    return {"provider": provider.lower(), "model": model, "class": cls,
            "inputPerMTok": prices[0], "outputPerMTok": prices[1], "source": source or None,
            "checkedAt": datetime.now(timezone.utc).date().isoformat() if source else None}, []


def _price_total(price: dict) -> float | None:
    if not price["priceKnown"]:
        return None
    return price["inputPerMTok"] + price["outputPerMTok"]


def _describe(price: dict) -> str:
    if not price["priceKnown"]:
        return f"{price['class']}, price unknown"
    return f"{price['class']}, {price['inputPerMTok']:g} in / {price['outputPerMTok']:g} out per 1M tokens"


def _price_loosens(old: dict, new: dict) -> bool:
    """True when the new price entry lets calls through that the old one refused or counted dearer."""
    if not is_paid(new["class"]):
        return is_paid(old["class"])
    after = _price_total(new)
    if not is_paid(old["class"]) or after is None:
        return False
    before = _price_total(old)
    return before is None or after < before


def save_pricing_overrides(entries, confirm: bool = False) -> dict:
    """Replace the override list (an empty list restores the shipped table)."""
    if not isinstance(entries, list) or len(entries) > 200:
        return {"ok": False, "errors": ["entries must be a list of at most 200 price entries"]}
    clean, errors, seen = [], [], set()
    for entry in entries:
        item, problems = validate_override(entry)
        errors += problems
        if item:
            key = _entry_key(item)
            if key in seen:
                errors.append(f"{key[0]}/{key[1]} appears twice")
            seen.add(key)
            clean.append(item)
    if errors:
        return {"ok": False, "errors": errors}
    with _locked():
        before, after = load_pricing(), _merge_pricing(_base_pricing(), clean)
        # Overrides not in `clean` are dropped by this replace, so compare every key either table names.
        keys = {_entry_key(e) for e in before["entries"] + after["entries"]}
        loosened = []
        for provider, model in sorted(keys):
            probe = None if model == "*" else model
            old, new = classify(provider, probe, pricing=before), classify(provider, probe, pricing=after)
            if _price_loosens(old, new):
                loosened.append(f"{provider}/{model}: {_describe(old)} -> {_describe(new)}")
        if loosened and not confirm:
            return {"ok": False, "needsConfirm": True, "increases": loosened}
        _atomic_write(pricing_overrides_path(), {"entries": clean})
    return {"ok": True, "pricing": load_pricing(), "increases": loosened}


# --- CLI (scripts/ai-gate.js) ------------------------------------------------


def _cli(argv: list[str]) -> int:
    """`reserve`, `finish`, `cache-hit`, `usage`, `refuse`, `settings-put`, `pricing-put`, `selection-get`, `selection-put`: JSON on stdin, one JSON object on stdout."""
    command = argv[0] if argv else ""
    raw = sys.stdin.read() if command != "usage" else ""
    args = json.loads(raw) if raw.strip() else {}
    if command == "reserve":
        try:
            ticket = reserve(args.get("provider") or "", args.get("model"), int(args.get("promptChars") or 0),
                             base_url=args.get("baseUrl"), feature=args.get("feature"), job_id=args.get("jobId"),
                             trigger=args.get("trigger"), output_tokens=args.get("outputTokens"),
                             service_tier=args.get("serviceTier"))
        except AiRefused as exc:
            print(json.dumps({"allowed": False, "reason": exc.reason, "id": exc.row.get("id")}))
            return 0
        print(json.dumps({"allowed": True, "id": ticket.id, "class": ticket.row["class"]}))
        return 0
    if command == "finish":
        # The CLI is a new process per step, so the reserved row is read back from the ledger.
        row = next((r for r in read_ledger() if r.get("type") == "call" and r.get("id") == args.get("id")
                    and r.get("decision") == "allowed"), None)
        if row is None:
            print(json.dumps({"ok": False, "error": "unknown call id"}))
            return 1
        if any(r.get("type") == "result" and r.get("id") == row["id"] for r in read_ledger()):
            print(json.dumps({"ok": False, "error": "call already finished"}))
            return 1
        price = classify(row["provider"], row.get("model"), args.get("baseUrl"), tier=row.get("serviceTierRequested"))
        if price["class"] != row.get("class"):
            price = {**price, "priceKnown": False}
        Ticket(row, price, _repricer(row, args.get("baseUrl"), price)).finish(
            bool(args.get("ok")), input_tokens=args.get("inputTokens"), output_tokens=args.get("outputTokens"),
            error=args.get("error"), cached_input_tokens=args.get("cachedInputTokens"),
            http_statuses=args.get("httpStatuses"), http_errors=args.get("httpErrors"),
            service_tier_actual=args.get("serviceTierActual"), flex_unavailable=args.get("flexUnavailable") is True)
        print(json.dumps({"ok": True}))
        return 0
    if command == "cache-hit":
        record_cache_hit(args.get("provider") or "", args.get("model"), feature=args.get("feature"),
                         job_id=args.get("jobId"))
        print(json.dumps({"ok": True}))
        return 0
    if command == "usage":
        print(json.dumps(usage_summary()))
        return 0
    if command == "refuse":
        # A call the app stopped itself (redaction failed): recorded as a refusal, no budget involved.
        refuse(args.get("provider") or "", args.get("model"), args.get("reason") or "refused before the call",
               base_url=args.get("baseUrl"), feature=args.get("feature"), job_id=args.get("jobId"))
        print(json.dumps({"ok": True}))
        return 0
    if command == "selection-get":
        import ai_selection
        print(json.dumps(ai_selection.get()))
        return 0
    if command == "selection-put":
        import ai_selection
        print(json.dumps(ai_selection.save(args.get("settings"), confirm=args.get("confirm") is True)))
        return 0
    if command == "settings-put":
        print(json.dumps(save_settings(args.get("settings"), confirm=args.get("confirm") is True)))
        return 0
    if command == "pricing-put":
        print(json.dumps(save_pricing_overrides(args.get("entries"), confirm=args.get("confirm") is True)))
        return 0
    print("usage: ai_gate.py reserve|finish|cache-hit|usage|refuse|settings-put|pricing-put|selection-get|selection-put  (JSON on stdin)", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
