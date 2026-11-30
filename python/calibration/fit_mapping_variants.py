"""Offline mapping variants for the stored fit answers (owner brief 2026-11-30, analysis only).

The production mapping is `fit_p3.categorize` (frozen with its thresholds; this module never edits it). Each variant here has a mapping version id
and changes only how the core competencies count; the rule chain is the same as mapping.md. Nothing here is imported by the scoring path:
`scripts/analyze_fit_mapping.py` reads the stored answers and compares the variants with the baseline. No model call.

    p3-mout-v1      baseline, production: missing and unclear stay out of the coverage denominator (M-out). Calls fit_p3.categorize.
    p3-min-relA-v1  missing counts in the denominator as uncovered; unclear stays out. Reliability counts missing as resolved
                    (resolved = shown + transferable + contradicted + missing >= half of core).
    p3-min-relB-v1  missing counts in the denominator as uncovered; unclear stays out. Reliability unchanged
                    (resolved = shown + transferable + contradicted >= half of core; missing is not resolved).
    p3-mout-unk-v1  baseline plus the unknown-id step (below).
    p3-min-relA-v2  p3-min-relA-v1 plus the unknown-id step.
    p3-min-relB-v2  p3-min-relB-v1 plus the unknown-id step.

The unknown-id step (owner brief 2026-11-30, Task A): production anchoring (fit3.anchor) drops a cited id outside the closed 121-id product list,
so the unit vanishes from the core count. The step adds it back as one unclear core unit (never shown: it has no evidence line), so it can lower
reliability and never raises coverage. Same quote rule as a known id: only an entry marked core whose quote is found in the ad counts (an
unquoted known core id is demoted to secondary, which never enters coverage); one unit per distinct id. A role name cited as a competency (fit3's
"misplaced") is outside the list and counts too. The v1 ids keep their meaning (reports written under them stay readable); the step lives only
here, never in fit_p3.

Which reliability reading is meant is an OPEN owner decision; both are computed, neither is a proposal.
"""

from __future__ import annotations

from calibration import fit_p3

BASELINE = "p3-mout-v1"
VARIANTS = {
    BASELINE: {"missingIn": False, "missingResolved": False, "note": "production mapping (M-out)"},
    "p3-min-relA-v1": {"missingIn": True, "missingResolved": True, "note": "missing in the denominator; reliability counts missing as resolved"},
    "p3-min-relB-v1": {"missingIn": True, "missingResolved": False, "note": "missing in the denominator; reliability unchanged (missing not resolved)"},
    "p3-mout-unk-v1": {"missingIn": False, "missingResolved": False, "unknownCore": True, "note": "production mapping plus an unknown core id as an unclear core unit"},
    "p3-min-relA-v2": {"missingIn": True, "missingResolved": True, "unknownCore": True, "note": "p3-min-relA-v1 plus an unknown core id as an unclear core unit"},
    "p3-min-relB-v2": {"missingIn": True, "missingResolved": False, "unknownCore": True, "note": "p3-min-relB-v1 plus an unknown core id as an unclear core unit"},
}
UNKNOWN_PREFIX = "unknown:"


def unknown_core_units(raw: dict, known_ids, description: str) -> dict:
    """{"unknown:<id>": unclear core unit} for every distinct cited id outside known_ids that the model marked core with a quote found in the ad."""
    from match_engine.normalize import quote_in
    units = {}
    for entry in (raw or {}).get("competencies") or []:
        if not isinstance(entry, dict) or entry.get("mark") != "core":
            continue
        cid = entry.get("id")
        if not isinstance(cid, str) or not cid.strip() or cid in known_ids:
            continue
        quote = str(entry.get("quote") or "").strip()
        if quote and quote_in(quote, description):
            units.setdefault(UNKNOWN_PREFIX + cid, {"mark": "core", "status": "unclear", "evidence": None})
    return units


def coverage(c: dict, missing_in: bool) -> dict:
    """fit_p3.coverage, plus the M-in denominator when missing_in. `resolved` keeps its production meaning (shown + transferable + contradicted)."""
    cov = fit_p3.coverage(c)
    denominator = cov["resolved"] + (cov["missing"] if missing_in else 0)
    value = (cov["shown"] + 0.5 * cov["transferable"]) / denominator if denominator else None
    return {**cov, "denominator": denominator, "coverage": value}


def categorize(r: dict, second_opinion: str | None, variant: str = BASELINE, t: dict | None = None, unknown: dict | None = None) -> dict:
    """{category, rule, reason, reliable, coverage} of anchored ratings under one variant. The M-out variants delegate to production.
    unknown: this ad's unknown_core_units(); only a variant with unknownCore adds them (never over a known unit)."""
    spec = VARIANTS[variant]
    t = t or fit_p3.thresholds()
    if spec.get("unknownCore") and unknown:
        r = {**r, "C": {**r["C"], **{k: u for k, u in unknown.items() if k not in r["C"]}}}
    if not spec["missingIn"] and not spec["missingResolved"]:
        out = fit_p3.categorize(r, second_opinion, t)
        return {"category": out["category"], "rule": out["rule"], "reason": out["reason"], "reliable": out["reliable"], "coverage": out["coverage"]}
    return chain(r, second_opinion, t, coverage(r["C"], spec["missingIn"]), spec["missingResolved"])


def chain(r: dict, second_opinion: str | None, t: dict, cov: dict, missing_resolved: bool) -> dict:
    """mapping.md's rule chain over a given coverage; first match wins. With the production coverage and missing_resolved False it equals
    fit_p3.categorize (tests/python/test_fit_mapping_variants.py checks that on a synthetic grid)."""
    resolved = cov["resolved"] + (cov["missing"] if missing_resolved else 0)
    reliable = cov["core"] >= 1 and resolved >= t["reliableResolvedShare"] * cov["core"]
    v = cov["coverage"]

    def out(category, reason=None, rule=None):
        return {"category": category, "rule": rule, "reason": reason, "reliable": reliable, "coverage": cov}

    if r["R"] == "different":
        if second_opinion == "other":
            return out("Irrelevant", rule="R=different, second opinion other")
        return out("Possible", fit_p3.INSUFFICIENT)
    if r["R"] == "partial" and reliable and v is not None and v < t["weakCoveragePartial"]:
        return out("Weak", rule="W1 adjacent work, low coverage")
    if r["R"] == "core" and reliable and v is not None and v < t["weakCoverageCore"]:
        return out("Weak", rule="W2 target work, core coverage under a third")
    if r["T"] == "none" and r["D"] == "different":
        return out("Weak", rule="W3 no transfer and a different domain")
    if r["I"] == "conflicting":
        return out("Weak", rule="W5 conflict with professional interests")
    if (r["R"] == "core" and reliable and v >= t["excellentCoverage"] and r["T"] in ("direct", "transferable")
            and r["S"] in ("match", "above1") and r["I"] != "conflicting" and r["D"] != "different"):
        return out("Excellent", rule="E")
    if (r["R"] == "core" and reliable and v >= t["strongCoverage"] and r["T"] != "none"
            and r["S"] in ("below1", "match", "above1", "unclear") and r["I"] != "conflicting"):
        return out("Strong", rule="S")
    if r["R"] == "unclear" or cov["core"] == 0:
        return out("Possible", fit_p3.INSUFFICIENT)
    if not reliable:
        return out("Possible", fit_p3.WEAK_OVERLAP if cov["missing"] > cov["unclear"] else fit_p3.INSUFFICIENT)
    return out("Possible", fit_p3.WEAK_OVERLAP)
