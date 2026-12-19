"""What python/llm/ai_gate.py does, pinned before it was split into modules (TD-10): a fixed battery of calls with a fixed clock and its own price table, the answers and
the ledger rows compared with a recorded file. No provider is reached. Ids, clock-less timestamps and temp paths are normalised; settings are recorded as their
difference from the defaults, so a changed default does not touch the record.

A deliberate change of gate behaviour: run once with HOLOJOB_RECORD_GATE=1, read the diff of golden/ai_gate.json, commit it.
"""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import ai_gate

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = Path(__file__).parent / "golden" / "ai_gate.json"
NOON = datetime(2026, 10, 15, 12, 0, tzinfo=timezone.utc)

PRICES = {"currency": "USD", "entries": [
    {"provider": "openai", "model": "paid-m", "class": "paid", "inputPerMTok": 2.0, "cachedInputPerMTok": 0.5, "outputPerMTok": 8.0, "maxInputTokens": 1000, "source": "s", "checkedAt": "2026-01-01"},
    {"provider": "openai", "model": "tiered", "class": "paid", "maxInputTokens": 100000, "tiers": {"standard": {"inputPerMTok": 4.0, "outputPerMTok": 16.0}, "flex": {"inputPerMTok": 2.0, "outputPerMTok": 8.0}}},
    {"provider": "openai", "model": "noprice", "class": "paid"},
    {"provider": "openai", "model": "*", "class": "paid", "inputPerMTok": 100.0, "outputPerMTok": 100.0},
    {"provider": "ollama", "model": "*", "class": "local", "inputPerMTok": 0, "outputPerMTok": 0},
    {"provider": "groq", "model": "*", "class": "free", "inputPerMTok": 0, "outputPerMTok": 0},
    {"provider": "odd", "model": "*", "class": "weird", "inputPerMTok": 1, "outputPerMTok": 1},
    {"provider": "claude-code", "model": "*", "class": "paid"},
]}


@pytest.fixture(autouse=True)
def _prices(tmp_path, monkeypatch):
    path = tmp_path / "pricing.json"
    path.write_text(json.dumps(PRICES))
    monkeypatch.setenv("HOLOJOB_AI_PRICING", str(path))


def write_settings(**values):
    ai_gate.ai_dir().mkdir(parents=True, exist_ok=True)
    ai_gate.settings_path().write_text(json.dumps(values))


def diff(settings: dict) -> dict:
    return {k: v for k, v in settings.items() if k not in ai_gate.DEFAULT_SETTINGS or v != ai_gate.DEFAULT_SETTINGS[k]}


def normalise(value, tmp: str, ids: dict):
    if isinstance(value, dict):
        return {k: ("<ts>" if k == "ts" and not str(v).startswith("2026-10-1") else normalise(v, tmp, ids)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [normalise(v, tmp, ids) for v in value]
    if isinstance(value, str):
        value = value.replace(tmp, "<tmp>").replace(str(ROOT), "<root>")
        return re.sub(r"\b[0-9a-f]{32}\b", lambda m: ids.setdefault(m.group(), f"<id{len(ids)}>"), value)
    return value


def decision(d) -> dict:
    return {"allowed": d.allowed, "reason": d.reason, "row": d.row}


def reserve(*args, **kwargs):
    try:
        ticket = ai_gate.reserve(*args, **kwargs)
    except ai_gate.AiRefused as err:
        return None, {"refused": err.reason, "message": str(err), "row": err.row}
    return ticket, {"row": ticket.row, "price": ticket.price, "id": ticket.id}


def battery() -> dict:
    out: dict = {}
    out["defaults"] = [diff(ai_gate.load_settings()), ai_gate.run_limits(), ai_gate.classify_retries(), ai_gate.min_fit_score(), ai_gate.match_thresholds(), ai_gate.match_target(),
                       ai_gate.engine_fill_allowed(), ai_gate.jobops_fit_allowed(), ai_gate.qualification_allowed(), ai_gate.fit_assessment_allowed(), ai_gate.fit_service_tier(),
                       ai_gate.fit_standard_reask(), ai_gate.budget_used_up(now=NOON), ai_gate.feature_service_tier("enrichment")]
    out["budget0"] = [decision(ai_gate.check(p, m, 400, now=NOON)) for p, m in (("openai", "paid-m"), ("ollama", "x"), ("groq", "x"), ("nobody", "x"), ("odd", "x"), ("claude-code", None))]
    out["classify"] = [ai_gate.classify(p, m, u, tier=t) for p, m, u, t in (
        ("openai", "paid-m", None, None), ("openai", "tiered", None, None), ("openai", "tiered", None, "flex"), ("openai", "tiered", None, "priority"), ("openai", "noprice", None, None),
        ("openai", "other", None, None), ("ollama", "x", "http://localhost:1", None), ("ollama", "x", "http://10.0.0.2", None), ("ollama", "x", "https://api.example.com/v1", None),
        ("ollama", "x", "http://8.8.8.8", None), ("ollama", "x", "http://box.local", None), ("OpenAI", "paid-m", None, None), ("", None, None, None))]
    bad = ai_gate.settings_path()
    bad.parent.mkdir(parents=True, exist_ok=True)
    bad.write_text("{not json")
    out["broken-file"] = [ai_gate.load_settings().get("error", "")[:30], decision(ai_gate.check("openai", "paid-m", 400, now=NOON))["reason"][:60]]

    write_settings(dailyLimit=0.01, monthlyLimit=0.02, maxCallsDaily=3, maxCallsMonthly=5, estimatedOutputTokens=100, runLimitUsd=1.5, runLimitAds=7, minFitScore=101,
                   matchHighPercent=50, matchMainPercent=60, matchTarget=-1, classifyRetries=9, fitServiceTier="x", featureServiceTiers={"enrichment": "flex", "nope": "flex"},
                   roleFilter={"include": [], "near": ["  a   b "], "exclude": "x"}, unknownKey=1, automation={"enabled": False})
    out["settings"] = [ai_gate.run_limits(), ai_gate.classify_retries(), ai_gate.min_fit_score(), ai_gate.match_thresholds(), ai_gate.match_target(), ai_gate.fit_service_tier(),
                       ai_gate.feature_service_tier("enrichment"), ai_gate.feature_service_tier("tailoring"), ai_gate.role_filter_vocabulary(), diff(ai_gate.public_settings(ai_gate.load_settings()))]
    with ai_gate.context("enrichment", 7):
        out["context"] = [decision(ai_gate.check("openai", "paid-m", 400, now=NOON))["row"], ai_gate.feature_service_tier()]
    out["checks"] = [decision(ai_gate.check(*a, now=NOON, **k)) for a, k in (
        (("openai", "noprice", 400), {}), (("openai", "tiered", 400), {"service_tier": "priority"}), (("openai", "paid-m", 8000), {}), (("openai", "paid-m", 400), {"output_tokens": 100000}),
        (("openai", "paid-m", 400), {"trigger": "automation"}), (("groq", "x", 400), {"trigger": "automation"}))]

    ticket, out["r1"] = reserve("openai", "paid-m", 1000, feature="jobops-fit", job_id="j1", now=NOON)
    ticket.finish(True, input_tokens=300, output_tokens=50, cached_input_tokens=100, now=NOON, attempts=2, reported_cost_usd=0.5, http_statuses=[200])
    ticket.finish(False, now=NOON)  # once only
    ticket, out["r2"] = reserve("openai", "tiered", 400, feature="enrichment", now=NOON, service_tier="flex")
    ticket.finish(True, input_tokens=100, output_tokens=10, service_tier_actual="default", now=NOON)
    ticket, out["r3"] = reserve("openai", "tiered", 400, now=NOON, service_tier="flex")
    ticket.finish(False, error="boom sk-abcdefgh12345678 for a@b.co\n\nline", http_statuses=[429, 429], http_errors=[{"status": 429, "message": "key=abc sk-zzzzzzzzzzzz x@y.org"}, "junk"],
                  flex_unavailable=True, now=NOON)
    out["after3"] = ai_gate.totals(NOON)
    ticket, out["r4"] = reserve("openai", "paid-m", 400, now=NOON)
    out["over-caps"] = [reserve("openai", "paid-m", 400, now=NOON)[1], reserve("openai", "paid-m", 400, now=NOON + timedelta(days=1))[1]]
    if ticket:
        ticket.finish(False, error="connection", http_statuses=["connection error"], now=NOON)
    ai_gate.record_cache_hit("openai", "paid-m", feature="enrichment", job_id="j2", now=NOON)
    ai_gate.refuse("openai", "paid-m", "r" * 400, feature="jobAnalysis", job_id="j3")
    ai_gate.record_refused(ai_gate.check("openai", "paid-m", 400, now=NOON), skipped=4)
    write_settings(dailyLimit=5, monthlyLimit=10, estimatedOutputTokens=100)
    ticket, out["r5"] = reserve("openai", "paid-m", 2000, now=NOON)
    out["r5-long"] = [decision(ai_gate.check("openai", "paid-m", 3000, now=NOON))["reason"]]
    ticket, out["r6"] = reserve("openai", "paid-m", 400, now=NOON)
    ticket.finish(True, input_tokens=5000, output_tokens=10, now=NOON)
    ticket, out["r7"] = reserve("openai", "tiered", 400, now=NOON, service_tier="standard")
    ticket.finish(True, input_tokens=100, output_tokens=10, service_tier_actual="priority", now=NOON)

    write_settings(claudeCodeSubscription={"enabled": True, "maxCallsDaily": 1, "features": ["jobAnalysis", 5]})
    out["subscription"] = [ai_gate.subscription_settings(ai_gate.load_settings()), reserve("claude-code", None, 400, feature="jobAnalysis", now=NOON)[1],
                           reserve("claude-code", None, 400, feature="jobAnalysis", now=NOON)[1], reserve("claude-code", None, 400, feature="tailoring", now=NOON)[1],
                           diff(ai_gate.public_settings(ai_gate.load_settings()))]
    out["totals"] = ai_gate.totals(NOON)
    out["budget-used-up"] = [ai_gate.budget_used_up({"dailyLimit": d, "monthlyLimit": m, "timezone": "Europe/Belgrade"}, NOON) for d, m in ((0, 0), (100, 0.0001), (100, 100))]
    out["calls"] = ai_gate._calls(ai_gate.read_ledger())
    out["ledger"] = ai_gate.read_ledger()
    out["recent"] = ai_gate.recent_rows(3)
    summary = ai_gate.usage_summary(NOON)
    out["summary"] = {**{k: v for k, v in summary.items() if k not in ("recent", "settings", "pricing")}, "keys": sorted(summary), "settings": diff(summary["settings"])}

    out["validate"] = [ai_gate.validate_settings(c)[1] for c in (
        [], {"nope": 1}, {"automation": 1}, {"automation": {"x": 1, "enabled": "y"}}, {"claudeCodeSubscription": {"enabled": 1, "maxCallsDaily": 0, "features": ["zzz"], "q": 1}},
        {"claudeCodeSubscription": {"features": []}}, {"claudeCodeSubscription": 4}, {"roleFilter": {"include": [], "zz": [], "near": ["x" * 81]}}, {"roleFilter": 3},
        {"dailyLimit": -1, "monthlyLimit": True, "maxCallsDaily": 1.5, "maxCallsMonthly": -2, "runLimitUsd": "1", "runLimitAds": -1, "jobsPageSize": 0, "activeWindowDays": 366},
        {"classifyRetries": 6, "allowEngineFill": 1, "allowFitAssessment": 1, "fitStandardReask": 1, "allowJobopsFit": 1, "allowQualification": 1, "featureServiceTiers": {"x": "flex"}},
        {"minFitScore": 101, "matchHighPercent": -1, "matchMainPercent": 1.5, "matchTarget": -1, "rankWeightAdAge": 101, "rankExcludeClosed": 1, "hideForeignLanguageAds": 1,
         "recommendedPercentile": 0, "fitServiceTier": "x", "estimatedOutputTokens": -1, "currency": "usd", "timezone": "Mars/Base"},
        {"recommendedPercentile": None, "maxCallsDaily": None, "featureServiceTiers": {"enrichment": None}, "timezone": "Europe/Belgrade", "currency": "EUR"})]
    ai_gate.settings_path().unlink()
    loosen = {"dailyLimit": 3, "monthlyLimit": 20, "runLimitUsd": 2, "runLimitAds": 50, "matchTarget": 300, "allowQualification": True, "classifyRetries": 3, "allowEngineFill": True,
              "allowJobopsFit": True, "fitStandardReask": True, "estimatedOutputTokens": 10, "timezone": "Europe/Belgrade", "currency": "EUR", "automation": {"enabled": True},
              "claudeCodeSubscription": {"enabled": True, "maxCallsDaily": 2}}

    def saved(result):
        return {**result, "settings": diff(result["settings"])} if "settings" in result else result
    out["save"] = [saved(ai_gate.save_settings(loosen)), saved(ai_gate.save_settings(loosen, confirm=True)),
                   saved(ai_gate.save_settings({"claudeCodeSubscription": {"maxCallsDaily": 9, "features": ["jobAnalysis", "coverLetter"]}, "maxCallsDaily": 10})),
                   saved(ai_gate.save_settings({"maxCallsDaily": 10}, confirm=True)), saved(ai_gate.save_settings({"maxCallsDaily": None})), saved(ai_gate.save_settings({"maxCallsDaily": 20}, confirm=True)),
                   saved(ai_gate.save_settings({"matchHighPercent": 10})), saved(ai_gate.save_settings({"featureServiceTiers": {"enrichment": "flex"}, "roleFilter": {"near": ["x"]}})),
                   saved(ai_gate.save_settings({"featureServiceTiers": {"enrichment": None}})), saved(ai_gate.save_settings({"dailyLimit": 1})), ai_gate.save_settings({"dailyLimit": -1})]
    out["mode"] = oct(ai_gate.settings_path().stat().st_mode & 0o777)
    out["overrides"] = [ai_gate.validate_override(e)[1] for e in (
        1, {"provider": "Bad Name", "model": "", "class": "x", "extra": 1}, {"provider": "openai", "class": "paid", "inputPerMTok": 1}, {"provider": "ollama", "class": "local", "inputPerMTok": 1, "outputPerMTok": 1, "source": "s"},
        {"provider": "openai", "class": "unknown", "inputPerMTok": 1, "outputPerMTok": 1}, {"provider": "openai", "class": "free"}, {"provider": "openai", "class": "paid", "inputPerMTok": -1, "outputPerMTok": 1, "source": "x" * 501})]
    cheaper = [{"provider": "openai", "model": "paid-m", "class": "paid", "inputPerMTok": 1, "outputPerMTok": 1, "source": "s"}, {"provider": "openai", "model": "noprice", "class": "free", "source": "s"}]

    def priced(result):
        for entry in result.get("pricing", {}).get("entries", []):
            if entry.get("origin") == "override":
                entry.pop("checkedAt", None)
        return result
    out["pricing-put"] = [priced(ai_gate.save_pricing_overrides(cheaper)), priced(ai_gate.save_pricing_overrides(cheaper, confirm=True)), priced(ai_gate.save_pricing_overrides(cheaper + cheaper[:1])),
                          ai_gate.save_pricing_overrides("x"), priced(ai_gate.save_pricing_overrides([]))]
    out["pricing-file"] = json.loads(ai_gate.pricing_overrides_path().read_text())
    return out


def cli(command: str, payload=None) -> list:
    run = subprocess.run([sys.executable, str(ROOT / "python" / "llm" / "ai_gate.py"), command], input=json.dumps(payload) if payload is not None else "",
                         capture_output=True, text=True, env=dict(os.environ))
    return [run.returncode, json.loads(run.stdout) if run.stdout.strip() else None, run.stderr.split("\n")[0] if command in ("nope", "reserve") else ""]


def cli_battery() -> dict:
    write_settings(dailyLimit=5, monthlyLimit=10, estimatedOutputTokens=100)
    out = {"reserve": cli("reserve", {"provider": "openai", "model": "tiered", "promptChars": 400, "serviceTier": "flex", "feature": "jobAnalysis", "jobId": "j"})}
    call = out["reserve"][1]["id"]
    out["finish"] = [cli("finish", {"id": call, "ok": True, "inputTokens": 10, "outputTokens": 5, "serviceTierActual": "flex"}), cli("finish", {"id": call, "ok": True}), cli("finish", {"id": "none"})]
    out["refused"] = cli("reserve", {"provider": "openai", "model": "noprice", "promptChars": 4})
    out["rest"] = [cli("cache-hit", {"provider": "groq", "model": "m", "feature": "f"}), cli("refuse", {"provider": "openai"}), cli("settings-put", {"settings": {"dailyLimit": 99}}),
                   cli("pricing-put", {"entries": []})[0], cli("selection-get")[0], cli("nope")]
    out["usage"] = sorted(cli("usage")[1])
    rows = ai_gate.read_ledger()
    out["ledger"] = [{k: v for k, v in row.items() if k != "ts"} for row in rows]
    return out


@pytest.mark.parametrize("name, run", [("library", battery), ("cli", cli_battery)])
def test_the_gate_answers_as_recorded(name, run, tmp_path, capsys):
    got = json.loads(json.dumps(normalise(run(), str(tmp_path), {})))
    recorded = json.loads(GOLDEN.read_text()) if GOLDEN.exists() else {}
    if os.environ.get("HOLOJOB_RECORD_GATE") == "1":
        GOLDEN.write_text(json.dumps({**recorded, name: got}, indent=1, sort_keys=True) + "\n")
        return
    assert sorted(got) == sorted(recorded[name])
    for key in got:
        assert got[key] == recorded[name][key], key


# The names other tests (and callers) replace on the module must reach the gate's own code, wherever it lives.
def test_replacing_a_name_on_the_module_reaches_the_gate_itself(monkeypatch):
    zero = {"day": "d", "month": "m", "today": {"cost": 0.0, "paidCalls": 0, "subscriptionCalls": 0}, "thisMonth": {"cost": 0.0, "paidCalls": 0}}
    with monkeypatch.context() as patch:
        patch.setattr(ai_gate, "load_settings", lambda: {**ai_gate.DEFAULT_SETTINGS, "dailyLimit": 1, "monthlyLimit": 1, "minFitScore": 12})
        assert ai_gate.min_fit_score() == 12 and ai_gate.check("openai", "paid-m", 4).allowed
        patch.setattr(ai_gate, "totals", lambda *a, **k: {**zero, "today": {"cost": 9.0, "paidCalls": 0}})
        assert ai_gate.check("openai", "paid-m", 4).reason.startswith("daily AI budget reached") and ai_gate.budget_used_up() == "daily"
    with monkeypatch.context() as patch:
        patch.setattr(ai_gate, "read_ledger", lambda: [{"type": "call", "id": "a", "ts": NOON.isoformat(), "decision": "allowed", "class": "paid", "cost": 3.0}])
        assert ai_gate.totals(NOON, {"timezone": "UTC"})["today"]["cost"] == 3.0 and len(ai_gate.recent_rows()) == 1
        priced = ai_gate.classify("openai", "paid-m")
        patch.setattr(ai_gate, "classify", lambda *a, **k: {**priced, "class": "free"})
        assert ai_gate.check("openai", "paid-m", 4).row["class"] == "free"
        handed = []
        patch.setattr(ai_gate, "record_refused", lambda decision, skipped=1: handed.append(decision.reason))
        ai_gate.refuse("openai", None, "why")
        assert handed == ["why"]


def test_no_gate_module_edits_or_deletes_a_ledger_row():
    sources = [*(ROOT / "python" / "llm").glob("ai_gate.py"), *(ROOT / "python" / "llm").glob("gate_*.py"), ROOT / "python" / "storage" / "ledger_repo.py"]
    text = "".join(path.read_text() for path in sources)
    assert "UPDATE ai_ledger" not in text and "DELETE FROM ai_ledger" not in text
