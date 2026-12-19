"""Constants, paths and small predicates the AI gate's modules share (python/llm/ai_gate.py is the gate itself)."""

from __future__ import annotations

import importlib.util
import math
import os
import re
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import json

ROOT = Path(__file__).resolve().parents[2]

_atomic_spec = importlib.util.spec_from_file_location("_ai_gate_atomic_write", ROOT / "python" / "job_scoring" / "atomic_write.py")
_atomic_module = importlib.util.module_from_spec(_atomic_spec)
_atomic_spec.loader.exec_module(_atomic_module)

_TZ_NAME = re.compile(r"[A-Za-z0-9_+\-]+(/[A-Za-z0-9_+\-]+)*")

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
# Features the subscription allowlist may name: the browser AI features and the three that always call the Claude Code CLI.
SUBSCRIPTION_FEATURES = (
    "jobAnalysis", "resumeEnhancement", "coverLetter", "interviewPrep", "outreach", "careerStrategy", "skillGap",
    "applicationStrategy", "companyIntelligence", "tailoring", "job-import", "project-scan",
)
SUBSCRIPTION = "subscription"
SUBSCRIPTION_PROVIDER = "claude-code"


def ai_dir() -> Path:
    return Path(os.environ.get("HOLOJOB_AI_DIR") or ROOT / "data" / "ai")


def settings_path() -> Path:
    return ai_dir() / "settings.json"


def pricing_path() -> Path:
    return Path(os.environ.get("HOLOJOB_AI_PRICING") or ROOT / "src" / "data" / "aiPricing.json")


def _limit(value) -> float:
    """A currency limit; missing, null or anything not a positive number counts as 0."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return number if number > 0 and math.isfinite(number) else 0.0


FEATURE_TIER_FEATURES = ("enrichment", "qualification", "fit3-classify", "evidence-matcher")  # the features whose tier Settings may set apart (fit: fitServiceTier)


def pricing_overrides_path() -> Path:
    return ai_dir() / "pricing-overrides.json"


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


MAX_AMOUNT = 1_000_000
MAX_COUNT = 10_000_000
MAX_CLASSIFY_RETRIES = 5
ROLE_FILTER_LISTS = ("positionWhitelist", "include", "near", "exclude")
MAX_FILTER_PHRASES = 200
MAX_FILTER_PHRASE_CHARS = 80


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


def _atomic_write(path: Path, data: dict) -> None:
    """A reader sees the old file or the new one, never half. An existing file keeps its mode; a new one is 600."""
    _atomic_module.write_text_atomic(
        path, json.dumps(data, indent=2, ensure_ascii=False) + "\n", new_file_mode=_atomic_module.PRIVATE_FILE_MODE
    )
