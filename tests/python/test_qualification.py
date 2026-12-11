"""Qualification (python/job_scoring/qualification.py): what leaves the server, what may disqualify, and that silence never lowers a match."""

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


def marked(*answers, kinds=()):
    items = [{"id": f"r{n}", "kind": (kinds[n - 1] if n <= len(kinds) else "experience"), "text": f"req {n}"} for n in range(1, len(answers) + 1)]
    given = [{"id": f"r{n}", "tier": a[0], "status": a[1], "evidence": a[2], "sameAs": a[3] if len(a) > 3 else ""} for n, a in enumerate(answers, 1)]
    return q.fold(q.anchor(given, items, ["H1", "B1"], ["B1"]))


def test_silence_is_unknown_not_a_gap():
    assert marked(("detail", "gap", []))[0]["status"] == "unknown"  # a tool the record never names
    assert marked(("detail", "gap", ["B1"]))[0]["status"] == "gap"  # the record says there is none
    assert marked(("core", "met", ["Z9"]))[0]["status"] == "unknown"
    assert marked(("core", "met", ["B1"]))[0]["status"] == "unknown"


def test_a_confirmed_gap_lowers_the_percentage_unknown_does_not_and_one_gap_is_paid_once():
    base = q.measure(marked(("core", "met", ["H1"]), ("core", "gap", [])))
    unknown = q.measure(marked(("core", "met", ["H1"]), ("core", "gap", []), ("detail", "unknown", []), ("core", "gap", [], "r2")))
    detail_gap = q.measure(marked(("core", "met", ["H1"]), ("core", "gap", []), ("detail", "gap", ["B1"])))
    assert base["percent"] == unknown["percent"] == 50
    assert unknown["coverage"] < base["coverage"]
    assert detail_gap["percent"] < base["percent"]


def row(**extra):
    reqs = [{"kind": "experience", "importance": "must", "text": "ran a roadmap"}]
    return {"llmFacts": {"_fingerprint": "x", "requirements": reqs}, **extra}


def answered(status):
    return {"answers": [{"id": "r1", "tier": "core", "status": status, "evidence": ["H1"], "sameAs": ""}], "ids": ["H1"], "noneIds": []}


def test_a_professional_gap_never_blocks_and_eligibility_always_does():
    assert q.decide(row(), answered("gap"))["state"] == q.MATCHED
    assert q.decide(row(blockedBy=[{"kind": "language"}]), answered("met"))["state"] == q.BLOCKED


def test_an_unknown_work_permit_changes_nothing_and_an_unconfirmed_hard_condition_is_unclear():
    plain = q.decide(row(), answered("met"))
    permit = q.decide(row(eligibility={"state": "unknown"}, regional={"outcome": "unconfirmed", "code": "support_unconfirmed"}), answered("met"))
    assert (permit["state"], permit["percent"]) == (plain["state"], plain["percent"])
    assert q.decide(row(languageState={"unconfirmed": [{"language": "German"}]}), answered("met"))["state"] == q.UNCLEAR


def test_too_little_known_is_unclear_not_a_band():
    assert q.decide(row(), answered("unknown"))["state"] == q.UNCLEAR
    assert q.decide({"blockedBy": []}, None) is None


def test_an_ad_without_usable_text_is_not_matched_yet_never_unclear():
    # owner 2026-12-10: Not read = no usable text; nothing was read, so nothing can be unclear. Blocked rules are unchanged.
    for mark in ({"readStatus": "not_read"}, {"dataStatus": "not_read"}, {"matchLabel": "Not read"}):
        assert q.decide(row(**mark), None) is None
        assert q.decide(row(**mark), answered("met")) is None
        assert q.decide(row(**mark, blockedBy=[{"kind": "language"}]), None)["state"] == q.BLOCKED
    unread = {**row(llmFacts={"_fingerprint": "f", "requirements": []}), "readStatus": "not_read"}  # a read of an empty ad: no musts, so "nothing checkable" before
    assert q.decide(unread, None) is None
    assert q.decide(row(llmFacts={"_fingerprint": "f", "requirements": []}), None)["state"] == q.UNCLEAR  # usable text, nothing checkable: still Unclear
    rows = [dict(unread)]
    assert q.stamp(rows, q.Answers({}))["none"] == 1 and "qualification" not in rows[0]


def test_a_first_round_answer_is_never_read_as_a_verdict():
    reqs = q.reqs_hash(row())
    assert q.Answers({"old": {"reqs": reqs, "answers": []}}).find(row())[0] is None
