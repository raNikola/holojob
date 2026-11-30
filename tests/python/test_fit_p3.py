"""Fit P3 (evaluation only): the owner's mapping rules of 2026-11-30 and what the request may carry. No file under data/ is read or written."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for sub in ("cv_analysis", "llm", "job_scoring"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

from calibration import fit_p3  # noqa: E402

ROLES, COMPS, DOMAINS = fit_p3.lists()
TARGET = next(n for n, c in ROLES.items() if c == "target")
IDS = [c["id"] for c in COMPS[:4]]
AD = "We need someone to own the product roadmap. Requires stakeholder management. Requires discovery. Requires analytics. Requires delivery. Senior role."
BLOCK = {"ids": ["H1", "H1.1", "B1", "B2"], "stances": {"B1": "none", "B2": "limited"}}


def raw(statuses, evidence=None, level="senior", transfer="transferable"):
    quotes = ["stakeholder management", "discovery", "analytics", "delivery"]
    return {"function": {"role": TARGET, "quote": "own the product roadmap"}, "title": {"role": "Other", "quote": ""},
            "competencies": [{"id": i, "mark": "core", "quote": q, "status": s, "evidence": (evidence or {}).get(i, "H1.1" if s in ("shown", "transferable") else None)}
                             for i, q, s in zip(IDS, quotes, statuses)],
            "transfer": {"value": transfer, "quote": "own the product roadmap"}, "interests": {"value": "unclear", "quote": ""},
            "ad_level": {"value": level, "quote": "Senior role"}, "ad_domain": {"value": None, "quote": ""}}


def cat(r, level="senior", second="target"):
    return fit_p3.categorize(fit_p3.ratings(r, AD, "Product Manager", BLOCK, level, None), second)


def test_strong_needs_half_of_the_core_competencies_resolved():
    assert cat(raw(["shown", "shown", "missing", "missing"]))["category"] in ("Strong", "Excellent")  # 2 of 4 resolved
    low = cat(raw(["shown", "missing", "missing", "missing"]))  # 1 of 4 resolved: coverage 1.0 but not reliable
    assert low["category"] == "Possible" and low["reason"] == fit_p3.WEAK_OVERLAP  # judged absent, not undecidable
    unsure = cat(raw(["shown", "unclear", "unclear", "missing"]))
    assert unsure["category"] == "Possible" and unsure["reason"] == fit_p3.INSUFFICIENT


def test_missing_stays_out_of_the_denominator():
    c = cat(raw(["shown", "shown", "missing", "missing"]))["coverage"]
    assert c["resolved"] == 2 and c["coverage"] == 1.0


def test_two_levels_below_the_ad_is_possible_not_weak():
    r = raw(["shown", "shown", "shown", "shown"], level="lead")
    out = cat(r, level="mid")  # the candidate is two levels below the ad
    assert fit_p3.ratings(r, AD, "", BLOCK, "mid", None)["S"] == "below2"
    assert out["category"] == "Possible" and out["reason"] == fit_p3.WEAK_OVERLAP


def test_contradicted_only_from_a_boundary_with_stance_none():
    r = fit_p3.ratings(raw(["shown", "shown", "transferable", "missing"], evidence={IDS[0]: "B1", IDS[1]: "B2"}), AD, "", BLOCK, "senior", None)
    assert r["C"][IDS[0]]["status"] == "contradicted"
    assert r["C"][IDS[1]]["status"] == "shown"  # a limited boundary is not an absence
    model_says = raw(["shown", "shown", "shown", "shown"])
    model_says["competencies"][2]["status"] = "contradicted"  # the model may not set it
    assert fit_p3.ratings(model_says, AD, "", BLOCK, "senior", None)["C"][IDS[2]]["status"] == "unclear"


def test_irrelevant_only_when_the_second_opinion_agrees():
    r = raw(["missing"] * 4)
    other = next(n for n, c in ROLES.items() if c == "other")
    r["function"] = {"role": other, "quote": "own the product roadmap"}
    assert cat(r, second="other")["category"] == "Irrelevant"
    for second in ("target", "adjacent", None):
        out = cat(r, second=second)
        assert out["category"] == "Possible" and out["secondOpinion"] in ("disagrees", "pending")


def test_unknown_never_lowers_below_possible():
    r = raw(["unclear"] * 4, level="unclear", transfer="unclear")
    r["function"]["quote"] = "a sentence that is not in the ad"
    out = cat(r)
    assert out["category"] == "Possible" and out["reason"] == fit_p3.INSUFFICIENT


def test_a_level_gap_alone_is_never_weak():
    r = raw(["shown", "shown", "shown", "shown"], level="junior")
    out = cat(r, level="head")  # the candidate is far above the ad: Possible, not Weak (owner 2026-11-30)
    assert fit_p3.ratings(r, AD, "", BLOCK, "head", None)["S"] == "above2"
    assert out["category"] == "Possible" and out["reason"] == fit_p3.WEAK_OVERLAP


def test_weak_only_on_anchored_ratings():
    r = raw(["shown", "shown", "shown", "shown"])
    r["interests"] = {"value": "conflicting", "quote": "Senior role"}
    assert cat(r)["rule"].startswith("W5")  # quote found in the ad
    r["interests"]["quote"] = "a sentence that is not in the ad"  # unverified: the rating is unclear and no Weak rule fires
    assert cat(r)["category"] != "Weak"


def test_the_request_carries_no_excluded_profile_field():
    profile = {"basicProfile": {"fullName": "Zorka Qwertic", "email": "zorka@example.com", "phone": "+381 64 123 4567", "location": "Nis",
                                "minSalaryEur": 4321, "preferredLocations": ["Lisbon"], "allowedLocations": ["PT"], "languages": ["Serbian"],
                                "experienceYears": "14 years"},
               "resume": {"parsedData": {"summary": "SUMMARY-SENTINEL", "workExperience": ["WORKEXP-SENTINEL"],
                                         "experienceDetail": [{"title": "Product Lead", "start": "2020", "end": "2024", "bullets": ["Owned the roadmap"]}],
                                         "links": ["https://example.com/zorka"]}},
               }
    intelligence = {"candidateSummary": {"seniorityLevel": "lead"}, "roleStrategy": {"primaryTargetRoles": ["Product Manager"]},
                    "jobFitPreferences": {"preferredLocations": ["Lisbon"], "minSalaryEur": 4321, "preferredIndustries": ["fintech"]}}
    block = fit_p3.build_profile(profile, intelligence, ("Zorka Qwertic", ["https://example.com/zorka"]), None)
    prompt = fit_p3.build_prompt("p3", block, {"title": "Product Manager", "description": "Own the roadmap.", "company": "ACME-SENTINEL",
                                               "location": "Lisbon"}, ("Zorka Qwertic", ["https://example.com/zorka"]))
    for forbidden in ("Zorka", "Qwertic", "zorka@example.com", "123 4567", "4321", "Lisbon", "Nis", "Serbian", "14 years", "SUMMARY-SENTINEL", "WORKEXP-SENTINEL",
                      "example.com", "ACME-SENTINEL"):
        assert forbidden not in prompt
    assert "Owned the roadmap" in prompt and "fintech" in prompt


def test_the_three_prompts_share_one_input_block():
    block = {"text": "L1: LEVEL: lead", "sha256": "x", "ids": ["L1"], "stances": {}}
    job = {"title": "Product Manager", "description": "Own the roadmap."}
    shared = [fit_p3.build_prompt(w, block, job).split("CATEGORY DEFINITIONS (", 1)[1] for w in ("p1", "p2", "p3")]
    assert shared[0] == shared[1] == shared[2]


def test_p1_p2_irrelevant_needs_the_second_opinion_and_a_verified_quote():
    ad = "We need a backend engineer to write Go services."
    irr = {"category": "Irrelevant", "reason": "x", "quotes": ["write Go services"]}
    assert fit_p3.categorize_simple("p1", irr, ad, "other")["category"] == "Irrelevant"
    assert fit_p3.categorize_simple("p1", irr, ad, "target")["category"] == "Possible"
    assert fit_p3.categorize_simple("p1", irr, ad, None)["secondOpinion"] == "pending"
    unquoted = {"score": 20, "reason": "x", "quotes": ["a sentence that is not in the ad"]}
    assert fit_p3.categorize_simple("p2", unquoted, ad, "other")["category"] == "Possible"
    weak = {"score": 45, "reason": "x", "quotes": ["write Go services"]}
    assert fit_p3.categorize_simple("p2", weak, ad, "target")["category"] == "Weak"
