"""Regional rules (owner brief 2026-12-02): the rules that decide what the candidate sees, with synthetic ads and a synthetic profile."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python" / "job_scoring"))
import regional_rules as rr  # noqa: E402

PREFS = {"workAuthorization": {"holds": [{"jurisdiction": "RS"}]}, "relocation": "abroad"}
RULES = rr.load_rules(Path("/nonexistent/regional-rules.json"))[0]


def run(job, prefs=PREFS, text=None):
    return rr.classify(job, prefs, RULES, text=bool(job.get("description")) if text is None else text)


def test_us_onsite_is_excluded_even_when_the_ad_offers_relocation():
    job = {"location": "Austin, TX", "title": "Product Manager", "workMode": "onsite", "description": "We offer relocation support and visa sponsorship."}
    assert run(job)["outcome"] == rr.EXCLUDE
    assert run({**job, "workMode": "hybrid"})["outcome"] == rr.EXCLUDE


def test_us_onsite_is_settled_before_any_description_is_fetched():
    assert rr.classify({"location": "Austin, TX", "title": "Product Manager"}, PREFS, RULES, text=False)["outcome"] == rr.EXCLUDE


def test_us_remote_limited_to_residents_is_excluded_and_unknown_territory_is_kept_with_a_warning():
    base = {"location": "United States", "isRemote": True}
    assert run({**base, "description": "You must reside in the United States."})["outcome"] == rr.EXCLUDE
    assert run({**base, "description": "A great team building tools."})["outcome"] == rr.WARN
    assert run({**base, "description": "Work from anywhere in the world."})["outcome"] == rr.KEEP
    assert rr.classify(base, PREFS, RULES, text=False)["outcome"] == rr.UNDECIDED  # the text decides


def test_non_remote_outside_the_home_country_needs_stated_support():
    base = {"location": "Berlin, Germany", "workMode": "onsite"}
    assert run({**base, "description": "We offer relocation support."})["outcome"] == rr.KEEP
    assert run({**base, "description": "Visa sponsorship is available for this role."})["outcome"] == rr.KEEP
    assert run({**base, "description": "A product role in Berlin."})["outcome"] == rr.UNCONFIRMED
    assert rr.classify(base, PREFS, RULES, text=False)["outcome"] == rr.UNDECIDED


def test_an_explicit_refusal_is_blocked_but_right_to_work_alone_never_is():
    base = {"location": "Berlin, Germany", "workMode": "onsite"}
    assert run({**base, "description": "We do not sponsor visas."})["outcome"] == rr.BLOCKED
    assert run({**base, "description": "You must have the right to work in Germany."})["outcome"] == rr.UNCONFIRMED


def test_the_candidates_own_willingness_to_relocate_is_not_employer_support():
    job = {"location": "Berlin, Germany", "workMode": "onsite", "description": "The candidate must be willing to relocate to Berlin."}
    assert run(job)["outcome"] == rr.UNCONFIRMED
    assert rr.text_signals("No relocation assistance is offered; we do not offer visa sponsorship.")["relocation"] is False


def test_a_country_the_profile_holds_a_right_in_is_kept_and_nothing_names_the_owner():
    assert run({"location": "Belgrade, Serbia", "workMode": "onsite"})["outcome"] == rr.KEEP
    us_holder = {"workAuthorization": {"holds": [{"jurisdiction": "US"}]}, "relocation": "none"}
    assert run({"location": "Austin, TX", "workMode": "onsite"}, prefs=us_holder)["outcome"] == rr.KEEP


def test_no_work_rights_in_the_profile_leaves_the_rules_dormant():
    assert run({"location": "Austin, TX", "workMode": "onsite"}, prefs={})["outcome"] == rr.KEEP


def test_relocation_none_leaves_non_us_onsite_to_the_existing_location_rules():
    job = {"location": "Berlin, Germany", "workMode": "onsite", "description": "A product role."}
    assert run(job, prefs={**PREFS, "relocation": "none"})["outcome"] == rr.KEEP


def test_an_ad_listing_a_country_the_candidate_can_work_in_is_kept():
    assert run({"location": "Austin, TX; Belgrade, Serbia", "workMode": "onsite"})["outcome"] == rr.KEEP


@pytest.mark.parametrize("key", ["modes", "whenUnknown"])
def test_a_bad_owner_override_falls_back_to_the_defaults(tmp_path, key):
    path = tmp_path / "r.json"
    path.write_text('{"%s": {"us": {"onsite": "nonsense"}, "place": "nonsense"}}' % key, encoding="utf-8")
    rules, problems = rr.load_rules(path)
    assert problems and rules["modes"]["us"]["onsite"] == "exclude"


@pytest.mark.parametrize("location, countries", [
    ("Palo Alto, CA, USA", ["US"]),
    ("Wilmington, DE 19801, United States", ["US"]),
    ("Toronto, Canada; Boston, MA, USA", ["CA", "US"]),
    ("Berlin, DE", ["DE"]),
])
def test_a_us_state_code_before_the_us_is_not_a_country(location, countries):
    assert rr.job_countries({"location": location}) == countries


def test_a_sentence_saying_the_role_is_remote_overrides_an_inferred_onsite_mode():
    """Walpole (Siemens Healthineers): a US city in the location, "This is a remote role" in the text."""
    job = {"location": "Walpole, Massachusetts, United States of America", "title": "Project Manager"}
    said = run({**job, "description": "This is a remote role well suited to an ambitious professional."})
    assert (said["mode"], said["modeBasis"]) == ("remote", "stated") and said["outcome"] != rr.EXCLUDE
    for unsure in ("This is not a remote role.", "This role is remote or hybrid.", "If this role is remote, the range below applies."):
        assert run({**job, "description": unsure})["outcome"] == rr.EXCLUDE, unsure
    assert run({**job, "description": "This is a remote role.", "workMode": "onsite"})["outcome"] == rr.EXCLUDE  # a stated mode stands


@pytest.mark.parametrize("job, countries", [
    ({"location": "San Francisco, CA", "site": "linkedin"}, ["US"]),
    ({"location": "Chicago, IL", "site": "linkedin"}, ["US"]),
    ({"location": "Newark, DE", "site": "workday", "llmFacts": {"jobCountry": "US"}}, ["US"]),
    ({"location": "Hamburg, DE", "site": "zoho_recruit"}, ["DE"]),  # another board may write a country code
])
def test_a_city_with_an_ambiguous_two_letter_code(job, countries):
    assert rr.job_countries(job) == countries
