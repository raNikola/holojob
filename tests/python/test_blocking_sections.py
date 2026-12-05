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


# --- 2026-12-05: "or above" is a level, and a sub-heading does not end the mandatory section ---------------------------

@pytest.mark.parametrize("line", [
    "* Fluent in English and Russian - both written and spoken (B2+ or higher).",  # Neo Group
    "* Excellent communication in English and German (B2 or above) is required.",  # immowelt
    "* Fluent communication skills in English alongside professional working German proficiency at C1 level or above.",  # Plantura
    "* Fluent English and German at C1 level or higher, as many of our customers work in German.",  # SANOVIO
    "* Fluent English and German (B2 or C1) required.",
])
def test_a_level_or_above_is_not_an_alternative_between_the_languages(line):
    from match_engine import gates as g

    other = "Russian" if "Russian" in line else "German"
    groups = [group for group, level in g.language_demands({"description": line}) if level == g.REQUIRED]
    assert frozenset({other}) in groups and not any({"English", other} <= group for group in groups)
    assert lang_of("**Requirements**", line)["blocking"] == [other]


@pytest.mark.parametrize("lines", [
    ("**Requirements**", "**Experience**", "* You speak fluent English and German (C1 or above)."),  # JUPUS
    ("Experience required-", "2-4 years", "**Language -**", "Fluent Danish"),  # HCLTech
])
def test_a_heading_directly_under_a_mandatory_heading_does_not_end_the_section(lines):
    assert lang_of(*lines)["blocking"] == ["German" if "German" in lines[-1] else "Danish"]


def test_an_optional_heading_directly_under_a_mandatory_heading_still_ends_it():
    assert lang_of("**Requirements**", "**Nice to have**", "* Fluent in German")["blocking"] == []
