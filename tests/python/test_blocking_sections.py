"""Third round (owner decision 2026-12-04): a required language blocks, a preferred one does not. A demand under a heading that
says mandatory is required without the word "required", and a required "A and/or B and C" list is more than one demand."""

import pytest

import blocking
import eligibility as el
from test_blocking import PADDING, STACK


def lang_of(*lines):
    return blocking.language_state({"description": "\n".join([PADDING, *lines])}, STACK)


@pytest.mark.parametrize("heading, line, names", [
    ("**Requirements**", "* Fluent in German and English", ["German"]),
    ("## Must-haves", "- Fluent German and English", ["German"]),
    ("Required qualifications:", "Fluent in French and English", ["French"]),  # no bullet: the line is content, not a heading
    ("**Required attributes**", "* Professional proficiency in English, as well as in either of German or Polish", ["German"]),
])
def test_a_language_demand_under_a_mandatory_heading_blocks_with_the_ads_quote(heading, line, names):
    state = lang_of(heading, line)
    assert state["blocking"] == names
    evidence = state["evidence"][0]
    assert evidence["rule"] == "mandatory_section" and el.quote_in_text(evidence["quote"], line)


@pytest.mark.parametrize("heading, line", [
    ("**Nice to have**", "* Fluent in German"),
    ("**Preferred requirements**", "* Fluent in German"),
    ("**Nice to have (but not required)**", "* German language proficiency (B2 or above)"),
    ("**About you**", "* Fluent in German and English"),  # the heading does not say mandatory: open owner question
    ("**Requirements**", "* Excellent communication skills in German and English (C1 German strongly preferred)."),  # YouTrain
    ("**Requirements**", "* Additional proficiency in German, Dutch, French or Polish is preferred."),
    ("**Requirements**", "* Dutch: Professional working proficiency (strong preference)"),
    ("**Requirements**", "* Fluent in English, French is a +"),
    ("**Requirements**", "* Ability to communicate in English and one other European language (e.g., French or German) fluently."),
    ("**Requirements**", "* Experience of the German market and excellent stakeholder management"),
    ("**Requirements**", "* Fluent in English and/or German"),
])
def test_a_language_the_mandatory_section_does_not_demand_never_blocks(heading, line):
    assert lang_of(heading, line)["blocking"] == []


def test_the_mandatory_section_ends_at_the_next_heading():
    assert lang_of("**Requirements**", "* Product strategy", "**What we offer**", "* Advanced German courses")["blocking"] == []


@pytest.mark.parametrize("line, names", [
    ("* Good level of Dutch and/or French and English is required.", ["Dutch or French"]),  # Expleo
    ("* Fluency in English and French or Dutch is required.", ["Dutch or French"]),
    ("* Fluency in English or German is required.", []),
    ("* Fluency in Dutch, French and/or English is required.", []),
])
def test_a_required_and_or_list_is_not_satisfied_by_english_alone(line, names):
    assert lang_of("**Qualifications**", line)["blocking"] == names
