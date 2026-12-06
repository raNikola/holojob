"""Blocking facts and the verdict (Step 2b, scoringVersion 1.5): a blocked ad is never Apply or P1, keeps its Fit number,
and every other state leaves the verdict to the score."""

import json
import sys
from pathlib import Path

import pytest

import blocking
import eligibility as el
import labels
import run_scoring
from scorer import score_job
from test_eligibility import BODY, _harness, ad, prefs, refusing

FIXTURES = Path(__file__).resolve().parent / "fixtures"
STACK = {"skillsMap": {"p": ["roadmap", "discovery"]}, "roleFamily": "product", "languages": ["Serbian (native)", "English (fluent)"]}
REFUSAL = "We do not sponsor visas."
PADDING = " ".join(["The team ships the product to customers every week and we value clear writing and calm planning."] * 12)
GERMAN = [{"kind": "language", "text": "Fluent German required", "importance": "must", "postingQuote": "Fluent German required"}]
GERMAN_PLUS = [{"kind": "language", "text": "German is a plus", "importance": "nice", "postingQuote": "German is a plus"}]


def scored(job, **p):
    prefs_ = {**prefs(), **p}
    return score_job(job, {**STACK, "jobFitPreferences": prefs_})


# --- sponsorship ----------------------------------------------------------------------------------------------------

def test_a_refused_ad_is_blocked_with_its_number_and_never_apply_or_p1():
    free = scored(refusing(REFUSAL), workAuthorization={})  # the same ad with the check dormant
    blocked = scored(refusing(REFUSAL))
    assert blocked["eligibility"]["state"] == el.REFUSED
    assert [b["kind"] for b in blocked["blockedBy"]] == ["sponsorship_refused"] and blocked["blockedBy"][0]["text"]
    assert blocked["applyRecommendation"] == labels.BLOCKED_LABEL and blocked["priority"] == labels.BLOCKED_LABEL
    assert isinstance(blocked["matchScore"], int) and blocked["matchScore"] == free["matchScore"]  # the number does not move
    assert blocked["matchLabel"] == labels.match_label(blocked["matchScore"])
    assert any(r.startswith("Blocked:") for r in blocked["reasons"])


def test_right_to_work_required_without_a_refusal_is_unconfirmed_never_blocked():
    r = scored(refusing("You must have the right to work in Germany."))
    assert (r["eligibility"]["state"], r["eligibility"]["kind"]) == (el.UNKNOWN, "right_to_work_required") and r["blockedBy"] == []


@pytest.mark.parametrize("make, state", [
    (lambda: ad("Warsaw, Poland"), el.AUTHORIZED),
    (lambda: ad(quote="Visa sponsorship is available.", visaSponsorship="offered", visaEvidence="Visa sponsorship is available."), el.OFFERED),
    (lambda: ad(), el.UNKNOWN),  # silent
    (lambda: {**ad(), "llmFacts": {}}, el.UNKNOWN),  # not read: no facts, but a description
    (lambda: refusing(REFUSAL, extra="We hire contractors on a B2B basis."), el.UNKNOWN),  # b2b exception (b2bAvailable below)
])
def test_the_other_states_do_not_block_and_leave_the_verdict_to_the_score(make, state):
    r = scored(make(), **{"workAuthorization": {**prefs()["workAuthorization"], "b2bAvailable": True}})
    assert r["eligibility"]["state"] == state and r["blockedBy"] == []
    assert (r["applyRecommendation"], r["priority"]) == labels.verdict(r["matchScore"], r["redFlags"])
    assert r["applyRecommendation"] != labels.BLOCKED_LABEL


def test_the_b2b_exception_is_not_blocked_but_the_same_ad_without_b2b_is():
    job = refusing(REFUSAL, extra="We hire contractors on a B2B basis.")
    assert scored(job, workAuthorization={**prefs()["workAuthorization"], "b2bAvailable": True})["blockedBy"] == []
    assert scored(job)["blockedBy"][0]["kind"] == "sponsorship_refused"


def test_dormant_authorization_blocks_nothing():
    r = scored(refusing(REFUSAL), workAuthorization={})
    assert r["eligibility"] is None and r["blockedBy"] == []


# --- language -------------------------------------------------------------------------------------------------------

def test_a_required_language_the_profile_does_not_speak_blocks():
    job = ad("Warsaw, Poland", requirements=GERMAN, extra=PADDING + " Fluent German required.")
    r = scored(job)
    assert r["languageGap"] and [b["kind"] for b in r["blockedBy"]] == ["language"]
    assert r["applyRecommendation"] == labels.BLOCKED_LABEL and r["priority"] == labels.BLOCKED_LABEL
    assert r["matchScore"] == scored(ad("Warsaw, Poland", extra=PADDING))["matchScore"]


def test_a_nice_to_have_language_is_no_blocker():
    r = scored(ad("Warsaw, Poland", requirements=GERMAN_PLUS, extra=PADDING + " German is a plus."))
    assert r["languageGap"] == [] and r["blockedBy"] == []


def test_a_required_language_the_profile_speaks_is_no_blocker():
    job = ad("Warsaw, Poland", extra=PADDING + " Fluent English required.", requirements=[{**GERMAN[0], "text": "Fluent English required", "postingQuote": "Fluent English required"}])
    assert scored(job)["blockedBy"] == []


# --- location -------------------------------------------------------------------------------------------------------

def loc(job, allowed):
    return blocking.location_state(job, {**prefs(), "allowedLocations": allowed})


def test_location_is_dormant_without_allowed_locations():
    assert loc(ad("Berlin, Germany"), []) is None


def test_a_named_place_outside_the_allowed_ones_is_outside():
    assert loc(ad("Berlin, Germany"), ["RS"])["state"] == blocking.OUTSIDE


def test_a_named_place_inside_the_allowed_ones_is_in():
    assert loc(ad("Belgrade, Serbia"), ["RS"])["state"] == blocking.IN


def test_a_bare_remote_is_neither_in_nor_outside():
    job = {**ad("Remote"), "workMode": "remote"}
    assert loc(job, ["RS"])["state"] == blocking.UNKNOWN
    assert loc(job, ["RS", "REMOTE"])["state"] == blocking.UNKNOWN


def test_an_unknown_country_is_unknown_never_outside():
    assert loc(ad(""), ["RS"])["state"] == blocking.UNKNOWN


def test_only_an_outside_location_blocks():
    outside = scored(ad("Berlin, Germany"), allowedLocations=["RS"])
    assert [b["kind"] for b in outside["blockedBy"]] == ["location"] and outside["priority"] == labels.BLOCKED_LABEL
    assert outside["locationState"]["state"] == blocking.OUTSIDE
    inside = scored(ad("Belgrade, Serbia"), allowedLocations=["RS"])
    assert inside["blockedBy"] == [] and inside["locationState"]["state"] == blocking.IN
    remote = scored({**ad("Remote"), "workMode": "remote"}, allowedLocations=["RS"])
    assert remote["blockedBy"] == []


# --- verdict, judge path, unread -------------------------------------------------------------------------------------

@pytest.mark.parametrize("score", [0, 39, 40, 54, 55, 69, 70, 75, 76, 100])
def test_verdict_without_blockers_is_the_old_rule_and_with_blockers_never_apply_or_p1(score):
    apply_rec = labels.apply_recommendation(score, [])
    assert labels.verdict(score, []) == (apply_rec, labels.priority(score, apply_rec, []))
    assert labels.verdict(score, [], [{"kind": "language", "text": "x"}]) == ("Blocked", "Blocked")


def test_the_fit_judge_adjustment_keeps_a_blocked_ad_blocked():
    import llm_enhancer
    intelligence = json.loads((FIXTURES / "candidate-intelligence.json").read_text(encoding="utf-8"))
    row = scored(refusing(REFUSAL))
    row = {**row, "matchScore": 70, "scoreBeforeCaps": 70, "hardCapped": False}
    answer = {"fit": "strong", "fit_reason": "x", "requirements": [{"requirement": "a", "status": "met", "evidence": "b"}],
              "missing": [], "dealbreakers": []}
    judge = llm_enhancer.LlmFitEnhancer("openai", "gpt-4o", threshold=0, complete=lambda *a, **k: answer)
    out = judge.enhance(refusing(REFUSAL), row, intelligence)
    assert out["matchScore"] == 75 and out["llmFit"]["adjustment"] == 5  # the judge moved the number...
    assert (out["applyRecommendation"], out["priority"]) == ("Blocked", "Blocked")  # ...and the ad stays blocked


def test_remote_limited_to_a_country_is_unknown_when_remote_is_allowed_and_outside_when_it_is_not():
    job = {**ad("Remote"), "workMode": "remote", "llmFacts": {"roleTrack": "product_management", "remoteEligibility": ["DE"]}}
    assert loc(job, ["RS", "REMOTE"])["state"] == blocking.UNKNOWN  # remote is welcome, but a German-only hire is not evidence for Serbia
    assert loc(job, ["RS"])["state"] == blocking.OUTSIDE


def test_an_unread_ad_with_no_blocker_keeps_not_assessed():
    r = scored({**ad(), "description": ""})
    assert r["readStatus"] == "not_read" and r["blockedBy"] == []
    assert r["applyRecommendation"] == labels.INSUFFICIENT_APPLY and r["matchScore"] is None


def test_rescore_blocks_without_a_model_call(tmp_path, monkeypatch):
    jobs_file = _harness(tmp_path, monkeypatch)
    jobs_file.write_text(json.dumps({"meta": {"sourceRunId": "run"}, "jobs": [refusing(REFUSAL)]}))
    import llm_enhancer

    def forbidden(*a, **k):
        raise AssertionError("a Re-score must never call a model")

    monkeypatch.setattr(llm_enhancer, "complete_json", forbidden)
    monkeypatch.setattr("socket.socket.connect", forbidden)
    output = tmp_path / "scored.json"
    monkeypatch.setattr(sys, "argv", ["run_scoring.py", "--intelligence", str(tmp_path / "intel.json"), "--jobs", str(jobs_file),
                                      "--manual", str(tmp_path / "manual_jobs.json"), "--output", str(output)])
    assert run_scoring.main() == 0
    row = json.loads(output.read_text())["jobs"][0]
    assert row["priority"] == "Blocked" and row["applyRecommendation"] == "Blocked" and row["blockedBy"][0]["kind"] == "sponsorship_refused"
    assert row["scoringVersion"] == "1.7"


# --- Step 2c: language blocks must be confirmed; the original verdict is kept ------------------------------------------

GERMAN_JOB = dict(requirements=GERMAN, extra=PADDING + " Fluent German required.")


def lang_scored(job, languages):
    return score_job(job, {**STACK, "languages": languages, "jobFitPreferences": prefs()})


def test_a_confirmed_language_demand_needs_a_quote_found_in_the_ad():
    quoted = lang_scored(ad("Warsaw, Poland", **GERMAN_JOB), STACK["languages"])
    assert quoted["languageState"]["blocking"] == ["German"] and [b["kind"] for b in quoted["blockedBy"]] == ["language"]
    invented = [{**GERMAN[0], "postingQuote": "Fluent German is mandatory for this team"}]
    r = lang_scored(ad("Warsaw, Poland", requirements=invented, extra=PADDING + " Fluent German."), STACK["languages"])
    assert r["languageState"]["blocking"] == [] and r["blockedBy"] == []
    assert r["languageState"]["unconfirmed"] == [{"language": "German", "why": blocking.UNCONFIRMED_QUOTE_NOT_IN_AD}]
    assert any(x.startswith("Language unconfirmed:") for x in r["reasons"])
    assert r["blockedFrom"] is None and r["applyRecommendation"] != labels.BLOCKED_LABEL


def test_a_demand_read_only_from_the_ad_clauses_has_no_quote_and_is_unconfirmed():
    r = lang_scored(ad("Warsaw, Poland", extra=PADDING + " Fluent German."), STACK["languages"])
    assert r["languageState"]["blocking"] == [] and r["blockedBy"] == []
    assert r["languageState"]["unconfirmed"] == [{"language": "German", "why": blocking.UNCONFIRMED_NO_QUOTE}]


def test_an_empty_declared_language_list_makes_the_block_dormant():
    r = lang_scored(ad("Warsaw, Poland", **GERMAN_JOB), [])
    assert r["languageState"]["listDeclared"] is False and r["languageState"]["blocking"] == [] and r["blockedBy"] == []
    assert r["languageState"]["unconfirmed"] == [{"language": "German", "why": blocking.UNCONFIRMED_NO_LIST}]
    assert r["applyRecommendation"] != labels.BLOCKED_LABEL


def test_an_alternative_one_declared_language_covers_is_no_blocker_and_no_flag():
    alt = [{**GERMAN[0], "text": "Fluent German or English required", "postingQuote": "Fluent German or English required"}]
    r = lang_scored(ad("Warsaw, Poland", requirements=alt, extra=PADDING + " Fluent German or English required."), STACK["languages"])
    assert r["blockedBy"] == [] and r["languageState"]["unconfirmed"] == []


def _unblocked(job, languages, monkeypatch):
    monkeypatch.setattr(blocking, "blockers", lambda *a, **k: [])
    return lang_scored(job, languages)


@pytest.mark.parametrize("make", [
    lambda: ad("Warsaw, Poland", **GERMAN_JOB),
    lambda: refusing(REFUSAL),
    lambda: refusing(REFUSAL, extra=PADDING + " Fluent German required.", requirements=GERMAN),
], ids=["language", "sponsorship", "both"])
def test_blocked_from_equals_what_the_code_computes_with_no_blocker(make, monkeypatch):
    blocked = lang_scored(make(), STACK["languages"])
    assert blocked["blockedBy"] and blocked["priority"] == labels.BLOCKED_LABEL
    free = _unblocked(make(), STACK["languages"], monkeypatch)
    assert free["blockedBy"] == [] and free["blockedFrom"] is None
    assert blocked["blockedFrom"] == {"applyRecommendation": free["applyRecommendation"], "priority": free["priority"]}
    assert blocked["matchScore"] == free["matchScore"] and blocked["scoreBeforeCaps"] == free["scoreBeforeCaps"]


def test_after_a_profile_edit_the_verdict_is_the_stored_original():
    job = ad("Warsaw, Poland", **GERMAN_JOB)
    before = lang_scored(job, STACK["languages"])
    after = lang_scored(job, [*STACK["languages"], "German (fluent)"])
    assert after["blockedBy"] == [] and after["blockedFrom"] is None
    assert before["blockedFrom"] == {"applyRecommendation": after["applyRecommendation"], "priority": after["priority"]}


@pytest.mark.parametrize("score", [0, 39, 40, 54, 55, 69, 70, 75, 100])
@pytest.mark.parametrize("flags", [[], ["Relocation required"]])
def test_blocked_from_is_the_unblocked_verdict_for_every_score(score, flags):
    assert labels.blocked_from(score, flags, None) is None
    assert labels.blocked_from(score, flags, [{"kind": "language"}]) == dict(zip(("applyRecommendation", "priority"), labels.verdict(score, flags)))


def test_the_fit_judge_path_keeps_the_original_verdict_of_a_blocked_ad():
    import llm_enhancer
    intelligence = json.loads((FIXTURES / "candidate-intelligence.json").read_text(encoding="utf-8"))
    row = {**scored(refusing(REFUSAL)), "matchScore": 70, "scoreBeforeCaps": 70, "hardCapped": False}
    answer = {"fit": "strong", "fit_reason": "x", "requirements": [{"requirement": "a", "status": "met", "evidence": "b"}],
              "missing": [], "dealbreakers": []}
    out = llm_enhancer.LlmFitEnhancer("openai", "gpt-4o", threshold=0, complete=lambda *a, **k: answer).enhance(refusing(REFUSAL), row, intelligence)
    assert out["blockedFrom"] == dict(zip(("applyRecommendation", "priority"), labels.verdict(75, out["redFlags"])))


# --- Step 2d: a softened language demand never blocks (audit of the 72 Blocked rows, 2026-11-18) -----------------------

def _must(quote):
    return [{**GERMAN[0], "text": quote, "postingQuote": quote}]


@pytest.mark.parametrize("quote", [
    "Excellent communication skills in English (German is a plus)",
    "Fluent in English, fluent in German is beneficial; additional languages are advantageous.",
    "Fluency in English, both written and spoken; proficiency in German is a strong plus.",
    "Fluency in English; German language skills are a plus",
    "German preferred",
    "Nice to have: fluent German",
])
def test_a_must_have_the_ad_itself_softens_is_unconfirmed_never_blocked(quote):
    r = lang_scored(ad("Warsaw, Poland", requirements=_must(quote), extra=PADDING + " " + quote), STACK["languages"])
    assert r["languageState"]["blocking"] == [] and r["blockedBy"] == []
    assert r["languageState"]["unconfirmed"] == [{"language": "German", "why": blocking.UNCONFIRMED_SOFTENED}]
    assert r["blockedFrom"] is None and r["applyRecommendation"] != labels.BLOCKED_LABEL


def test_a_softening_word_next_to_the_quote_in_the_same_line_unconfirms_it():
    job = ad("Warsaw, Poland", requirements=_must("Fluent German"), extra=PADDING + " * Nice to have: Fluent German\n* Roadmaps")
    assert lang_scored(job, STACK["languages"])["languageState"]["unconfirmed"][0]["why"] == blocking.UNCONFIRMED_SOFTENED


HARD = "Fluent German (required, as you will work in a German-speaking team)"


@pytest.mark.parametrize("after", [
    " and English at C1 level, both written and spoken Nice to Have Experience in B2B",
    ".\n* Media experience is a plus",
    ". **Preferred Qualifications** * Roadmaps",
])
def test_a_softening_word_in_another_requirement_does_not_unconfirm_a_hard_demand(after):
    job = ad("Warsaw, Poland", requirements=_must(HARD), extra=PADDING + " " + HARD + after)
    r = lang_scored(job, STACK["languages"])
    assert r["languageState"]["blocking"] == ["German"] and [b["kind"] for b in r["blockedBy"]] == ["language"]


# --- regional rules (owner brief 2026-12-02) ------------------------------------------------------------------------

def test_a_us_onsite_ad_is_blocked_by_the_regional_rule_and_its_number_does_not_move():
    import regional_scoring
    us = {**ad(), "location": "Austin, TX", "workMode": "onsite"}
    r = scored(us, relocation="abroad")
    assert "region_excluded" in [b["kind"] for b in r["blockedBy"]] and r["applyRecommendation"] == labels.BLOCKED_LABEL
    assert r["regional"]["outcome"] == "exclude" and r["regional"]["code"] == "us_onsite"
    assert regional_scoring.excluded_before_paid_step(us, {**prefs(), "relocation": "abroad"}), "the paid steps skip it"
    off = scored(us, relocation="abroad", workAuthorization={})  # no work rights: the rules are dormant
    assert off["regional"] is None and r["matchScore"] == off["matchScore"]


def test_an_inferred_us_exclusion_says_it_is_an_assumption_and_a_stated_one_does_not():
    inferred = scored({**ad(), "location": "Austin, TX", "workMode": None}, relocation="abroad")
    stated = scored({**ad(), "location": "Austin, TX", "workMode": "onsite"}, relocation="abroad")
    text = lambda r: next(b["text"] for b in r["blockedBy"] if b["kind"] == "region_excluded")
    assert "inferred from the US city location, no remote mark" in text(inferred)
    assert "inferred" not in text(stated)


# --- security clearance (owner decision 2026-12-04) -------------------------------------------------------------------

DANISH = ("Bear in mind, that we need you to confirm that you can obtain a security clearance by the Danish Defense Intelligence "
          "Service, and that all adults in your household are not posing any risk to the related risk-evaluation.")


def test_terma_asking_to_confirm_a_clearance_can_be_obtained_is_unconfirmed():
    """Owner decision 2026-12-05 (replaces decision 9 of 2026-12-04)."""
    job = ad("Warsaw, Poland", extra=DANISH)
    assert blocking.clearance_state(job) is None
    assert blocking.clearance_unconfirmed(job)["quote"] == DANISH
    assert scored(job)["blockedBy"] == []


@pytest.mark.parametrize("sentence, state", [
    ("Active Secret clearance", "blocked"),  # already required (owner decision 2026-12-06)
    ("Security clearance", "unconfirmed"),
    ("Eligible to obtain a German security clearance", "unconfirmed"),
    ("You must hold an active security clearance.", "blocked"),
    ("Candidates must hold an active U.S. Secret clearance.", "blocked"),  # "U.S." does not end the sentence
    ("Applicants are required to be a U.S. citizen.", "blocked"),
])
def test_a_required_or_held_clearance_blocks_and_a_bare_line_stays_unconfirmed(sentence, state):
    job = ad("Warsaw, Poland", extra=sentence)
    found = blocking.clearance_state(job)
    assert bool(found) == (state == "blocked")
    assert (found or blocking.clearance_unconfirmed(job))["quote"] == sentence


@pytest.mark.parametrize("sentence", [
    "Security Clearance Requirement: None", "Security clearance.", "We need you to know that no security clearance is required.",
])
def test_a_clearance_that_is_not_demanded_stays_unblocked(sentence):
    assert blocking.clearance_state(ad("Warsaw, Poland", extra=sentence)) is None


# --- languages without a reading, and in ads not written in English (owner decision 2026-12-04) -----------------------

DECLARED = {"languages": ["Serbian (native)", "English (fluent)"]}
RUSSIAN = ("<li>Languages: Fluent Russian (required, as you\u2019ll be working in a Russian-speaking team) and English at C1 level, "
           "both written and spoken.</li>")
GERMAN_AD = ("Wir suchen eine Person f\u00fcr unser Produktteam in Berlin. Du verantwortest die Roadmap und arbeitest eng mit der "
             "Entwicklung zusammen. ") * 8
GERMAN_QUOTES = [  # epilot, Axel Springer, Liebherr
    "Du verf\u00fcgst \u00fcber sehr gute Deutsch- und Englischkenntnisse in Sprache und Schrift.",
    "hervorragende Kommunikationsf\u00e4higkeiten auf Deutsch und Englisch",
    "Hervorragende Kommunikationsf\u00e4higkeiten in Englisch und Deutsch, verbunden mit der F\u00e4higkeit, komplexe Themen zu vermitteln",
]


def unread_job(extra):
    return {**ad("Warsaw, Poland", extra=PADDING + " " + extra), "llmFacts": None}


@pytest.mark.parametrize("text", [RUSSIAN, RUSSIAN.replace("<", "&lt;").replace(">", "&gt;")])
def test_an_unread_ad_that_says_fluent_russian_is_required_blocks(text):  # Fundraise Up
    assert blocking.language_state(unread_job(text), DECLARED)["blocking"] == ["Russian"]


@pytest.mark.parametrize("text, why", [
    ("You have an excellent command of English and German (B2).", blocking.UNCONFIRMED_NO_QUOTE),  # required or optional: not said
])
def test_an_unread_ad_that_does_not_say_the_language_is_required_stays_unconfirmed(text, why):
    state = blocking.language_state(unread_job(text), DECLARED)
    assert state["blocking"] == [] and [u["why"] for u in state["unconfirmed"]] == [why]


def german_job(quote):
    return {"description": GERMAN_AD + quote, "llmFacts": {"requirements": [
        {"kind": "language", "importance": "must", "text": "German language skills", "postingQuote": quote}]}}


@pytest.mark.parametrize("quote", GERMAN_QUOTES)
def test_a_german_written_ad_with_a_verified_quote_blocks(quote):
    assert blocking.language_state(german_job(quote), DECLARED)["blocking"] == ["German"]


@pytest.mark.parametrize("quote, why", [
    ("Du sprichst Deutsch und Englisch.", blocking.UNCONFIRMED_NO_LEVEL),
    ("Sehr gute Deutschkenntnisse sind von Vorteil.", blocking.UNCONFIRMED_SOFTENED),
    ("Sehr gute Kenntnisse in Englisch oder Deutsch.", blocking.UNCONFIRMED_ALTERNATIVE),
])
def test_a_german_quote_with_no_level_a_plus_or_an_english_alternative_never_blocks(quote, why):
    state = blocking.language_state(german_job(quote), DECLARED)
    assert state["blocking"] == [] and [u["why"] for u in state["unconfirmed"]] == [why]


def test_a_declared_language_is_never_compared_by_level():
    state = blocking.language_state(unread_job("Native English is required."), DECLARED)
    assert state["blocking"] == [] and state["unconfirmed"] == []


# --- optional wording on real ads (2026-12-04): the language bullet of each ad, and the neighbouring bullet where it matters ----

BOTH = ("Very good German language skills", "Very good English language skills")


def language_ad(lines, quote, texts, readable=False):
    """`readable` pads the text with English so the clause reader runs; otherwise only the verified quote is judged."""
    reqs = [{"kind": "language", "text": t, "importance": "must", "postingQuote": quote} for t in texts]
    return {"description": (PADDING + "\n" if readable else "") + lines, "llmFacts": {"requirements": reqs}}


@pytest.mark.parametrize("line, quote, readable", [
    ("* Sehr gute Deutsch- und Englischkenntnisse runden dein Profil ab", None, False),  # E.ON
    ("* Sehr gute Deutsch- und Englischkenntnisse in Wort und Schrift runden Ihr Profil ab.", None, False),  # TDK-Micronas, German ad
    ("* Full professional proficiency in English and German rounds out your profile.", None, True),  # TDK-Micronas, English ad
    ("* Dein Profil wird abgerundet durch Deine sehr guten Deutsch- und Englischkenntnisse, die Dir helfen.",
     "Dein Profil wird abgerundet durch Deine sehr guten Deutsch- und Englischkenntnisse", False),  # Siemens Healthineers
    ("* Sehr gute Deutschkenntnisse runden dein Profil ab", "Sehr gute Deutschkenntnisse", True),  # the phrase beside the quote
])
def test_a_language_that_rounds_off_the_profile_is_optional(line, quote, readable):
    state = blocking.language_state(language_ad(line, quote or line.strip("* "), BOTH, readable), DECLARED)
    assert state["blocking"] == []
    assert [(u["language"], u["why"]) for u in state["unconfirmed"]] == [("German", blocking.UNCONFIRMED_SOFTENED)]


@pytest.mark.parametrize("before, line, language, text", [
    ("* Zertifizierung als Scrum Master von Vorteil", "* Sehr gute Deutschkenntnisse (mind. Niveau B2)", "German",
     "Very good German proficiency"),  # HDI
    ("* Erfahrung mit User Stories und Roadmaps von Vorteil", "* Fließende Deutschkenntnisse in Wort und Schrift", "German",
     "Fluent German"),  # ÖGK
    ("* Un vernis technique est un vrai plus", "* Une aisance avec la donnée et un excellent niveau FR / EN", "French",
     "Excellent French language proficiency"),  # Mendo
    ("* Erfahrung mit PACS wünschenswert", "* Sehr gute Deutsch- und Englischkenntnisse sowie Reisebereitschaft", "German",
     "Very good German language skills"),  # Siemens Healthineers, the second ad
    ("* Gute Präsentationen runden dein Profil ab", "* Sehr gute Deutschkenntnisse erforderlich", "German", "Very good German"),
])
def test_an_optional_word_on_another_bullet_does_not_unblock_a_required_language(before, line, language, text):
    job = language_ad(f"{before}\n{line}", line.strip("* "), (text,))
    assert blocking.language_state(job, DECLARED)["blocking"] == [language]


# --- owner decisions of 2026-12-04, second round ----------------------------------------------------------------------

# Decision 1 (TDK-Micronas, English ad): the language line says "rounds out your profile", another line conditions consideration on it.
CONDITION = "Unfortunately, applications without a valid work permit and sufficient German language skills may not be considered."


def test_an_ad_that_conditions_consideration_on_a_language_requires_it():
    line = "Full professional proficiency in English and German rounds out your profile."
    job = language_ad(f"* {line}\n\n{CONDITION}", line, ("Full professional proficiency in German",), readable=True)
    state = blocking.language_state(job, DECLARED)
    assert state["blocking"] == ["German"] and state["unconfirmed"] == []
    assert blocking.language_state(job, {"languages": ["German", "English"]})["blocking"] == []


@pytest.mark.parametrize("text, language", [  # decision 2: said outright, no level
    ("Russian is required.", "Russian"),
    ("German language skills are a must.", "German"),
    ("Swedish or another Nordic language is required.", "Swedish"),
    ("Fluent in Swedish, written and oral is a requirement.", "Swedish"),
    ("English (required), French (required).", "French"),
    ("You must be based in Germany and be fluent in German, working with our customers.", "German"),
])
def test_a_language_the_ad_says_is_required_blocks_without_a_level(text, language):
    assert blocking.language_state(unread_job(text), DECLARED)["blocking"] == [language]


@pytest.mark.parametrize("text", [
    "Fluent spoken and written English (Finnish not mandatory).",
    "You must be able to attain Swedish security clearance.",
    "Our postings are available in English, and in Spanish, where required.",
    "Advanced level of English (mandatory) and French.",
    "German is a plus.",
])
def test_a_language_the_ad_does_not_demand_never_blocks(text):
    assert blocking.language_state(unread_job(text), DECLARED)["blocking"] == []


def test_a_plus_on_another_language_of_the_quote_does_not_soften_the_required_one():
    line = "Fluent in German and English; additional languages are an asset."
    assert blocking.language_state(language_ad(f"* {line}", line, ("Fluent German",), readable=True), DECLARED)["blocking"] == ["German"]
    soft = "Fluent in English; German is a plus."
    assert blocking.language_state(language_ad(f"* {soft}", soft, ("German",), readable=True), DECLARED)["blocking"] == []


def kinds(sentence, location="Remote", **p):
    return [b["kind"] for b in blocking.restrictions({"location": location, "description": sentence}, {**prefs(), **p})]


@pytest.mark.parametrize("sentence", [  # decision 3
    "Candidates must be located in the United States.",
    "Remote and must live in the U.S.",
    "We require staff members to reside in and work in the continental United States.",
    "US based applicants only.",
    "We are not considering candidates who are unable to work and reside in the continental U.S.",
])
def test_a_demand_to_be_in_the_us_already_blocks(sentence):
    assert kinds(sentence) == ["us_residence"]


@pytest.mark.parametrize("sentence", [
    "We are a US-based remote company.",
    "You are based in Europe or on the US East Coast.",
    "Candidates must be located in the US or Canada.",
    "For US based candidates only - the base salary is listed below.",
    "You must be authorized to work in the United States.",  # a right to work asked for stays Unconfirmed
    "You work with us and must live our values.",
])
def test_a_mention_of_the_us_is_not_a_residence_demand(sentence):
    assert kinds(sentence) == []


@pytest.mark.parametrize("sentence, location, kind", [  # decision 4
    ("Applicants must currently reside in one of the following states to be considered.", "Remote", "state_restriction"),
    ("We will only employ those who are legally authorized to work in the United States.", "Remote", "right_to_work"),
    ("We can only consider candidates who already have the legal right to work in the country where the position is based.",
     "Milan, Italy", "right_to_work"),
])
def test_an_explicit_restriction_the_candidate_does_not_meet_blocks(sentence, location, kind):
    assert kinds(sentence, location) == [kind]


def test_a_restriction_the_candidate_meets_or_a_plain_right_to_work_does_not_block():
    rights = prefs()["workAuthorization"]
    only = "We will only employ those who are legally authorized to work in the United States."
    assert kinds(only, workAuthorization={**rights, "holds": [*rights["holds"], {"jurisdiction": "US"}]}) == []
    assert kinds("You must have the right to work in Italy.", "Milan, Italy") == []
    assert kinds(only, workAuthorization={}) == []
    blocked = score_job({**ad(), "description": ad()["description"] + " " + only}, {**STACK, "jobFitPreferences": prefs()})
    assert "right_to_work" in [b["kind"] for b in blocked["blockedBy"]]  # the scorer carries it
