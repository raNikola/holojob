"""Owner decisions of 2026-12-06: the named ads' own wording (public ad text), synthetic profile, no data on disk."""

import pytest

import blocking

PAD = "We build software and ship it with care. " * 3


def clearance(*lines):
    job = {"description": "\n".join([PAD, *lines, PAD])}
    return blocking.clearance_state(job), blocking.clearance_unconfirmed(job)


@pytest.mark.parametrize("lines", [
    # Ngc 2e0ed50
    ("CLEARANCE REQUIRED FOR START: Yes", "CLEARANCE TYPE: Top Secret"),
    ("RELOCATION ASSISTANCE: Relocation assistance may be availableCLEARANCE REQUIRED FOR START: YesCLEARANCE TYPE: Top Secret",),
    ("- Active DoD Top Secret clearance with a background investigation within the past 5 years or enrolled in Continuous Evaluation.",),
    ("- Current Special Access Program (SAP) clearance",),
    ("Active TS/SCI with polygraph",),
    ("Requirements:", "* Active Secret security clearance"),
    ("Must possess an active Secret clearance and be able to obtain TS/SCI.",),
])
def test_a_clearance_the_ad_requires_already_blocks(lines):
    assert clearance(*lines)[0]


@pytest.mark.parametrize("line", [
    "CLEARANCE REQUIRED FOR START: No",
    "Active Secret clearance preferred.",
    "An active security clearance is a plus.",
    "No active security clearance is required.",
    "Candidates with an active clearance are encouraged to apply.",
    "A current U.S. Department of Defense (DoD) Secret security clearance or the ability to obtain and maintain one.",
])
def test_an_optional_or_alternative_clearance_does_not_block(line):
    assert clearance(line)[0] is None


def test_an_active_clearance_under_an_optional_heading_does_not_block():
    assert clearance("Preferred qualifications:", "* Active Secret security clearance")[0] is None


@pytest.mark.parametrize("line", [
    "Ability to obtain a Secret clearance",
    "Ability to obtain a U.S. security clearance is required.",
    "Must be able to obtain a security clearance.",
    "You must be eligible to obtain a Top Secret clearance.",
    "Ability to obtain and maintain an active Secret clearance",
])
def test_being_able_to_obtain_one_is_unconfirmed(line):
    state, flag = clearance(line)
    assert state is None and flag


@pytest.mark.parametrize("line", [
    "You must be able to obtain a U.S. Government security clearance (Requires U.S. Citizenship).",
    "U.S. Citizen capable of obtaining Secret Clearance (Mandatory).",
    "Must have U.S. Citizenship in order to obtain the clearance and must be able to obtain post-hire clearance.",
    "Applicants must be Australian citizens and be eligible to obtain an Australian Government Defence security clearance.",
    "This position requires applicants to be either U.S. Persons or persons eligible to obtain export authorizations.",
])
def test_citizenship_stated_outright_still_blocks(line):
    assert clearance(line)[0]


def test_avav_stays_blocked_on_its_own_citizenship_line():
    state, _ = clearance("Able to obtain and maintain a U.S. Department of Defense Security Clearance", "ITAR", "U.S. Citizenship required")
    assert state and "Citizenship required" in state["quote"]
