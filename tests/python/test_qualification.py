"""Qualification (python/job_scoring/qualification.py): what leaves the server, and the rule that silence never fails an ad."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for sub in ("job_scoring", "cv_analysis", "llm"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import qualification as q  # noqa: E402

PROFILE = {
    "basicProfile": {"fullName": "Zorana Testovic", "email": "zorana@example.com", "phone": "+381 60 1234567", "location": "Faraway Town",
                     "experienceYears": "7", "salaryExpectation": "99999", "targetRoles": ["Chief Secret Officer"],
                     "preferredLocations": ["Hidden City"], "allowedLocations": ["Hidden Land"]},
    "resume": {"rawText": "RAWTEXT", "parsedData": {"education": ["BSc Computing"], "certifications": [],
               "experienceDetail": [{"title": "Product Manager", "start": "2019", "end": "2026", "company": "SecretCorp", "location": "Hidden City",
                                     "bullets": ["Zorana Testovic ran the SecretCorp roadmap, mail zorana@example.com"]}]}},
}
INTELLIGENCE = {"roleStrategy": {"primaryTargetRoles": ["Chief Secret Officer"]}, "jobFitPreferences": {"preferredIndustries": ["Secret Industry"]}}
ENRICHMENT = {"employers": ["SecretCorp"], "boundaries": [{"text": "no submarine experience", "stance": "none", "source": "owner-confirmed"}]}


def test_the_record_holds_no_identifier_place_salary_target_or_employer():
    block = q.profile_block(PROFILE, INTELLIGENCE, ("Zorana Testovic", []), ENRICHMENT)
    for secret in ("Zorana", "Testovic", "zorana@", "1234567", "Faraway", "Hidden", "99999", "Chief Secret", "Secret Industry", "SecretCorp", "RAWTEXT"):
        assert secret not in block["text"]


def item(kind, years=None):
    return {"id": "r1", "kind": kind, "years": years}


def mark(kind, status, evidence, years=None):
    answers = [{"id": "r1", "status": status, "evidence": evidence}]
    return q.anchor(answers, [item(kind, years)], ["H1", "B1"], ["B1"], 7)["r1"]


def test_silence_never_fails_a_requirement():
    assert mark("skill", "not_met", ["H1"]) == "unknown"  # a tool the record never names
    assert mark("domain", "not_met", ["H1"]) == "unknown"
    assert mark("experience", "not_met", []) == "unknown"
    assert mark("domain", "not_met", ["B1"]) == "not_met"  # the record says there is none


def test_met_needs_a_line_that_shows_it():
    assert mark("skill", "met", ["Z9"]) == "unknown"
    assert mark("skill", "met", ["B1"]) == "unknown"
    assert mark("experience", "met", ["H1"], years=10) == "unknown"
    assert mark("experience", "met", ["H1"], years=5) == "met"


def test_a_blocked_ad_is_a_miss_and_an_unread_one_has_no_verdict():
    assert q.decide({"blockedBy": [{"kind": "language"}]}, None)["verdict"] == q.MISS
    assert q.decide({"blockedBy": []}, None) is None
