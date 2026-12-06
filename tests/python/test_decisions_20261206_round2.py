"""Owner decisions of 2026-12-06, second set: level-only clearance lines and the edge cases Code decided (standing rule, CLAUDE.md).

The named ads' own wording (public ad text), a synthetic profile, no data on disk.
"""

import pytest

import blocking

PAD = "We build software and ship it with care. " * 3
SERBIA = {"workAuthorization": {"holds": [{"jurisdiction": "RS"}]}}
EU = {"workAuthorization": {"holds": [{"jurisdiction": "EU"}]}}


def clearance(*lines):
    job = {"description": "\n".join([PAD, *lines, PAD])}
    return blocking.clearance_state(job), blocking.clearance_unconfirmed(job)


# --- task 2: a line that names only a level -------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("lines", [
    ("Requirements:", "- 5 years of product work", "- Secret Clearance"),
    ("Minimum Qualifications", "CLEARANCE TYPE: Top Secret"),
    ("CLEARANCE REQUIRED: Yes", "CLEARANCE TYPE: Top Secret"),
    ("Top Secret clearance is required for this position", "- TS/SCI"),
])
def test_a_level_line_in_a_mandatory_section_or_beside_required_blocks(lines):
    assert clearance(*lines)[0]


@pytest.mark.parametrize("lines", [
    ("Benefits", "- Secret Clearance", "- Gym membership"),
    ("What you bring", "- 5 years", "Details", "CLEARANCE TYPE: Top Secret"),
    ("Preferred qualifications:", "- Secret Clearance"),
    ("CLEARANCE REQUIRED: No", "CLEARANCE TYPE: Secret"),
    ("Requirements:", "- Ability to obtain a Secret Clearance"),
])
def test_a_level_line_elsewhere_or_softened_stays_unconfirmed(lines):
    state, flag = clearance(*lines)
    assert state is None and flag


def test_a_preferred_level_line_blocks_nothing():
    assert clearance("Requirements:", "- Top Secret clearance preferred")[0] is None


@pytest.mark.parametrize("line", [
    "This role requires you to obtain and maintain the appropriate level of security clearance.",
    "The successful candidate must obtain a Secret clearance.",
])
def test_requires_you_to_obtain_is_unconfirmed_like_able_to_obtain(line):
    # Ocean Infinity (2026-12-06, edge case decided by Code): obtaining the clearance after hire is not a clearance already held.
    state, flag = clearance(line)
    assert state is None and flag


def test_requires_you_to_obtain_with_citizenship_stated_outright_still_blocks():
    assert clearance("This role requires you to obtain a security clearance and must be a U.S. citizen.")[0]


# --- task 4: nationality and residence stated outright (outside the US) ---------------------------------------------------------------------------------

@pytest.mark.parametrize("text", [
    # Motorola, Glasgow
    "Ability to obtain NPPV3 security clearance requiring UK residency",
    # Northrop Grumman, Delivery Manager
    "UK CITIZENSHIP REQUIRED FOR THIS POSITION: YesRELOCATION ASSISTANCE: No relocation assistance available",
    # Lockheed Martin
    "Eligibility: Applicants must be Australian citizens and be eligible to obtain and maintain an active Australian Government Defence clearance.",
    # Cohere AI Germany
    "Eligibility: This individual must be a German citizen living in Germany and fluent in German.",
    # Thales
    "This role requires you to be a UK National and achieve Security Clearance (SC) without any caveats.",
    # Capgemini
    "On site 5 days per week. Sole UK Nationals only Your role As a Project Manager",
    # Zeabuz
    "Applicants must be Norwegian citizens and eligible for security clearance.",
    "Mandatory Requirements\n* EU citizenship – mandatory.\n* Fluent English.",
    "Essential Requirements\n* 5 years in product\n* Be a British citizen; and\n* Hold clearance",
])
def test_a_nationality_or_residence_stated_outright_blocks(text):
    assert blocking.nationality_demand({"description": PAD + "\n" + text}, SERBIA)
    kinds = [r["kind"] for r in blocking.restrictions({"description": PAD + "\n" + text}, SERBIA)]
    assert "nationality" in kinds


@pytest.mark.parametrize("text", [
    "UK CITIZENSHIP REQUIRED FOR THIS POSITION: No",
    "You must be a German citizen or hold the right to work in Germany.",
    "A British citizen is preferred.",
    "Please be advised that a valid work permit for Germany is required for non-EU citizens.",  # a permit, not a citizenship
    "This is a senior-level remote opportunity for an EU citizen with a strong background in IT project management.",  # a description, unclear
    "including the UK National Lottery since 2024",
    "About you\n* Be a British citizen; and",  # not under a mandatory heading
    "Must be a UK resident or be willing to relocate to the UK.",
    "You must reside in the UK from the start date of the role.",  # Premium Credit: a move timed from the start is not "already"
])
def test_an_unclear_conditional_or_preferred_nationality_stays_unconfirmed(text):
    assert not blocking.nationality_demand({"description": PAD + "\n" + text}, SERBIA)


def test_a_right_to_work_is_not_proof_of_citizenship_and_no_profile_right_leaves_it_dormant():
    text = {"description": PAD + "\nMandatory Requirements\n* EU citizenship – mandatory."}
    assert blocking.nationality_demand(text, EU)
    assert not blocking.nationality_demand(text, {})
