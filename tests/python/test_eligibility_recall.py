"""Missed-block audit: markdown in the stored text, and a refusal the extraction did not mark (Step 2 rule, scoringVersion 1.5)."""

import pytest

import eligibility as el
from test_eligibility import ad, prefs

ACI_TEXT = (
    "Own the roadmap. *Applicants*\n***must be currently authorized to work in the US***\n*on a full-time basis. This position*\n"
    "***does not offer sponsorship***\n*for employment visa status or work permit now or in the future.*\n"
)
ACI_QUOTE = ("Applicants must be currently authorized to work in the US on a full-time basis. This position does not offer "
             "sponsorship for employment visa status or work permit now or in the future.")


def test_markdown_emphasis_in_the_stored_text_does_not_hide_a_verbatim_quote():
    assert el.quote_in_text(ACI_QUOTE, ACI_TEXT)
    assert el.quote_in_text("Visa sponsorship is not available for this position.", "Visa sponsorship is\n**not**\navailable for this position.")
    assert not el.quote_in_text("Visa sponsorship is available for this position.", "Visa sponsorship is\n**not**\navailable for this position.")


def test_a_refusing_quote_wrapped_in_markdown_is_a_refusal():
    job = ad(visaSponsorship="not_offered", visaEvidence=ACI_QUOTE)
    job["description"] = ACI_TEXT
    r = el.assess(job, prefs())
    assert r["state"] == el.REFUSED and r["kind"] == "refused"


@pytest.mark.parametrize("sentence", [
    "We are unable to sponsor or take over sponsorship of an employment visa.",
    "Candidates must be authorized to work in the U.S. without requiring visa transfer or sponsorship, now or in the future.",
    "USAA does not provide visa sponsorship for this role.",
    "We do not sponsor applicants for work visas.",
    "Candidates must be legally authorized to work in the us, as we cannot sponsor visas at this time.",
])
@pytest.mark.parametrize("fact", ["not_mentioned", None])
def test_a_refusal_in_the_ad_text_the_extraction_did_not_mark_is_still_a_refusal(sentence, fact):
    facts = {"visaSponsorship": fact} if fact else {}
    job = ad(extra=sentence, **facts)
    r = el.assess(job, prefs())
    assert r["state"] == el.REFUSED and r["kind"] == "refused_in_text"
    assert el.quote_in_text(r["quote"], job["description"])  # the quote is the ad's own sentence


def test_a_refusal_in_the_text_keeps_the_b2b_exception():
    job = ad(extra="We do not sponsor work visas. Contractors on a B2B basis are welcome.", visaSponsorship="not_mentioned")
    r = el.assess(job, prefs(b2bAvailable=True))
    assert r["state"] == el.UNKNOWN and r["kind"] == "b2b_exception"


@pytest.mark.parametrize("sentence", [
    "We sponsor visas for the right candidate.",
    "Visa sponsorship is available.",
    "Must be authorized to work in the US.",
    "We do not discriminate. Relocation support is offered.",
])
def test_text_without_a_refusal_stays_silent(sentence):
    assert el.assess(ad(extra=sentence, visaSponsorship="not_mentioned"), prefs())["kind"] == "silent"


def test_an_offer_marked_by_the_extraction_is_not_overridden_by_the_text_scan():
    job = ad(extra="We do not sponsor work visas for contractors. Sponsorship is available for employees.",
             visaSponsorship="offered", visaEvidence="Sponsorship is available for employees.")
    assert el.assess(job, prefs())["state"] == el.OFFERED


def test_a_refusal_in_the_text_changes_nothing_in_an_authorized_country():
    assert el.assess(ad("Warsaw, Poland", extra="We do not sponsor work visas."), prefs())["state"] == el.AUTHORIZED


def unread(location="Berlin, Germany", extra=""):
    return {**ad(location, extra=extra), "llmFacts": None}


def test_an_unread_ad_with_an_explicit_refusal_is_refused_and_a_silent_one_is_not():
    r = el.assess(unread(extra="We do not sponsor work visas."), prefs())
    assert (r["state"], r["kind"], r["basis"]) == (el.REFUSED, "refused_in_text", "not_read")
    assert el.assess(unread(), prefs())["kind"] == "not_read"


ZENDROP = "At this time, we are unable to sponsor visas for candidates based in the US."


def test_a_refusal_limited_to_us_based_candidates_does_not_apply_to_one_with_no_us_right_to_work():
    us = "West Palm Beach, Florida, United States"
    assert el.assess(unread(us, ZENDROP), prefs())["state"] == el.UNKNOWN
    assert el.assess({**ad(us, quote=ZENDROP, visaSponsorship="not_offered", visaEvidence=ZENDROP)}, prefs())["state"] == el.UNKNOWN
    assert not el.applies_to(ZENDROP, ["RS"]) and el.applies_to(ZENDROP, ["US"])
    # Unconditional wording still blocks the same ad.
    assert el.assess(unread(us, "We are unable to sponsor visas."), prefs())["state"] == el.REFUSED


def test_an_audience_named_in_another_clause_does_not_limit_a_refusal():
    glued = "For applicants residing in California, please read the notice | We are unable to offer visa sponsorship."
    assert el.applies_to(glued, ["RS"])


def test_a_clearance_nobody_sponsors_is_no_refusal_of_a_visa():
    text = "In the event the government or client does not sponsor or approve your clearance, it may result in termination."
    assert el.refusal_in_text(text) is None
    assert el.refusal_in_text("We do not sponsor work visas or security clearances.")
