"""The AI gate's price table (src/data/aiPricing.json plus the owner's overrides): the class and price of a call, its cost, and editing the overrides."""

from __future__ import annotations

import ipaddress
import json
import re
from datetime import datetime, timezone
from urllib.parse import urlparse

from gate_base import (CLASSES, DEFAULT_TIER, FREE_CLASSES, MAX_AMOUNT, _atomic_write, _number, is_paid, pricing_overrides_path, pricing_path)
from gate_ledger import _locked

_PROVIDER = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")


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


def save_pricing_overrides(gate, entries, confirm: bool = False) -> dict:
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
        before, after = gate.load_pricing(), _merge_pricing(_base_pricing(), clean)
        # Overrides not in `clean` are dropped by this replace, so compare every key either table names.
        keys = {_entry_key(e) for e in before["entries"] + after["entries"]}
        loosened = []
        for provider, model in sorted(keys):
            probe = None if model == "*" else model
            old, new = gate.classify(provider, probe, pricing=before), gate.classify(provider, probe, pricing=after)
            if _price_loosens(old, new):
                loosened.append(f"{provider}/{model}: {_describe(old)} -> {_describe(new)}")
        if loosened and not confirm:
            return {"ok": False, "needsConfirm": True, "increases": loosened}
        _atomic_write(pricing_overrides_path(), {"entries": clean})
    return {"ok": True, "pricing": gate.load_pricing(), "increases": loosened}
