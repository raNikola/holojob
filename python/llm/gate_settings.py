"""Editing the AI budget gate's settings: validation, the view the screen gets, what needs the owner's confirm, and the one save.

`gate` is the ai_gate module, handed in so that a name replaced there is the one used here (ai_gate.py may run as a script: importing it would load a second copy)."""

from __future__ import annotations

import re

from gate_base import (FEATURE_TIER_FEATURES, MAX_ACTIVE_WINDOW_DAYS, MAX_AMOUNT, MAX_CLASSIFY_RETRIES, MAX_COUNT, MAX_FILTER_PHRASE_CHARS, MAX_FILTER_PHRASES,
                       MAX_JOBS_PAGE_SIZE, ROLE_FILTER_LISTS, SERVICE_TIERS, SUBSCRIPTION_FEATURES, _atomic_write, _integer, _limit, _number, _zone_exists,
                       settings_path, subscription_settings)
from gate_ledger import _locked
from gate_pricing import load_pricing

_CURRENCY = re.compile(r"[A-Z]{3}")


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


def public_settings(gate, settings: dict) -> dict:
    """Only the known keys (a hand-edited file may carry others) plus `error` when the file is unusable."""
    out = {k: settings.get(k, gate.DEFAULT_SETTINGS[k]) for k in gate.SETTINGS_KEYS}
    out["automation"] = {"enabled": bool((settings.get("automation") or {}).get("enabled"))}
    enabled, cap, features = subscription_settings(settings)
    stored = settings.get("claudeCodeSubscription") if isinstance(settings.get("claudeCodeSubscription"), dict) else {}
    out["claudeCodeSubscription"] = {
        "enabled": enabled,
        "maxCallsDaily": cap if enabled else (stored.get("maxCallsDaily") if _integer(stored.get("maxCallsDaily")) else 5),
        "features": features if enabled else [f for f in (stored.get("features") or []) if isinstance(f, str)] or ["jobAnalysis"],
    }
    out["roleFilter"] = gate.role_filter_vocabulary(settings)[0]
    if settings.get("error"):
        out["error"] = settings["error"]
    return out


def validate_settings(gate, candidate) -> tuple[dict, list[str]]:
    """(clean settings, errors). Strict: unknown keys, wrong types, negatives, bad zone or currency are errors."""
    errors: list[str] = []
    if not isinstance(candidate, dict):
        return {}, ["settings must be a JSON object"]
    for key in candidate:
        if key not in gate.SETTINGS_KEYS:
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


def _loosening(gate, old: dict, new: dict) -> list[str]:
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
    if new["matchTarget"] > gate.match_target(old):
        out.append(f"target of matched ads up: {gate.match_target(old)} -> {new['matchTarget']} (reading walks further down the list)")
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


def save_settings(gate, patch, confirm: bool = False) -> dict:
    """Apply a partial settings object. {ok, settings, warnings} | {ok: False, errors} | {ok: False, needsConfirm, increases}."""
    patch, errors = validate_settings(gate, patch)
    if errors:
        return {"ok": False, "errors": errors}
    with _locked():
        current = public_settings(gate, gate.load_settings())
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
        increases = _loosening(gate, public_settings(gate, gate.load_settings()), merged)
        if increases and not confirm:
            return {"ok": False, "needsConfirm": True, "increases": increases}
        _atomic_write(settings_path(), merged)
        saved = public_settings(gate, gate.load_settings())
    warnings = []
    pricing_currency = load_pricing().get("currency")
    if pricing_currency and pricing_currency != saved["currency"]:
        warnings.append(f"prices are in {pricing_currency}: every paid call is refused while the budget is in {saved['currency']}")
    return {"ok": True, "settings": saved, "warnings": warnings, "increases": increases}
