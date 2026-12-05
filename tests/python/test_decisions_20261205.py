"""Owner decisions of 2026-12-05: the named ads' own wording (public ad text), synthetic profile, no data on disk."""

import pytest

import blocking
import run_budget

PREFS = {"country": "Serbia", "workAuthorization": {"holds": [{"jurisdiction": "RS"}]}}
PAD = "We build software and ship it with care. " * 3


def us_remote(sentence):
    return blocking.us_residence_demand({"description": f"{PAD}\n{sentence}\n{PAD}"}, PREFS)


@pytest.mark.parametrize("sentence", [
    "The application window is expected to close on: 12/21/2026 This is a remote role based in the USA.",  # Cisco
    "***This is a remote position for candidates located anywhere in the continental US.\n"
    "* Raken is a fast-growing company based in Carlsbad, California, serving thousands of customers worldwide.",  # Raken
    "This is a US-based remote position.",
    "You can work from anywhere in the United States.",
    "This role is fully remote within the US.",
])
def test_a_remote_ad_limited_to_us_residents_blocks(sentence):
    assert us_remote(sentence)


@pytest.mark.parametrize("sentence", [
    "We serve thousands of customers worldwide.",
    "We are a remote-first company based in the USA.",
    "This is a remote role based in the US or Canada.",
    "Candidates may work remotely from anywhere in the US and Europe.",
    "For this remote position based in the US, the salary range is $100,000 to $120,000.",
    "If this is a remote role based in the US, state law applies.",
    "Our drivers deliver anywhere in the US.",
    "Flexibility to work from anywhere in the United States for most positions",
])
def test_other_mentions_of_the_us_do_not_restrict_a_remote_ad(sentence):
    assert us_remote(sentence) is None


def clearance(sentence):
    job = {"description": f"{PAD}\n{sentence}\n{PAD}"}
    return blocking.clearance_state(job), blocking.clearance_unconfirmed(job)


@pytest.mark.parametrize("sentence", [
    "Able to obtain and maintain a U.S. Department of Defense Security Clearance",  # Avav
    "U.S. citizenship may be required, depending on the specific position and applicable government or contractual requirements.",  # Jobgether
    "U.S. Citizenship is required for all positions with a government clearance and certain other restricted positions.",  # Ngc
    "However, U.S. Citizenship, Permanent Residency or other appropriate status is required for certain positions, "
    "in accord with U.S. import & export regulations.",  # Parker Hannifin
    "Must be able to obtain and maintain a US DOW Security Clearance",
])
def test_conditional_clearance_wording_is_unconfirmed_not_blocked(sentence):
    blocked, flagged = clearance(sentence)
    assert blocked is None and flagged


@pytest.mark.parametrize("sentence", [
    "CLEARANCE REQUIRED FOR START: Yes, Secret clearance, able to obtain and maintain program approval",
    "You must hold an active Secret clearance and be able to obtain and maintain TS/SCI.",
    "You must be a U.S. citizen and able to obtain and maintain a security clearance.",
    "U.S. citizenship is required.",
    "U.S. citizenship and the ability to obtain and maintain a DHS Public Trust clearance.",
    "US Citizen with the ability to obtain and maintain DoD Top Secret security clearance",
    "Ability to obtain a Secret clearance",
])
def test_a_clearly_stated_unmet_clearance_still_blocks(sentence):
    assert clearance(sentence)[0]


def test_applied_saved_and_kept_ads_are_their_own_first_group():
    active = [{"id": "a", "ownerProtected": True}, {"id": "b", "ownerProtected": False}]
    protected = run_budget.protected_ids(active)
    new = {"jobId": "a", "firstSeen": "2026-12-05T10:00:00+00:00"}
    groups = [g for g in run_budget.GROUPS if run_budget.in_group(new, g, {}, "2026-12-05T00:00:00+00:00", protected)]
    assert protected == {"a"} and run_budget.GROUPS[0] == "protected" and groups == ["protected"]
    assert not run_budget.in_group({"jobId": "b"}, "protected", {}, None, protected)


def test_keep_does_not_change_the_fit_order():
    kept = {"matchScore": 40, "applyRecommendation": "Skip", "keptByUser": True}
    assert run_budget.tier_rank(kept) == run_budget.tier_rank({**kept, "keptByUser": False})
