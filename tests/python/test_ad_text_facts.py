"""Free readings of an ad's text (owner brief 2026-12-15): one definition for the scorer and the measurement; the language switch and the Contract type filter read them."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for sub in ("python/job_scoring", "python", "scripts"):
    sys.path.insert(0, str(ROOT / sub))

import ad_text_facts  # noqa: E402
import recommended_window  # noqa: E402

EN = "We are looking for a person who is able to work with our team and the company to deliver the product that you will own and we are glad to have you with us. " * 2
SR = "Tražimo osobu koja je spremna da radi sa našim timom i koja ima iskustvo u radu sa proizvodom za koji je odgovorna, ukoliko ste kandidat javite nam se. " * 2
DE = "Wir sind ein Team und wir suchen eine Person, die mit uns für die Produkte arbeitet und auch unsere Kunden zu den Zielen bringt, das ist nicht einfach und wird gut. " * 2


def test_detection_is_one_definition_for_the_app_and_the_measurement():
    import measure_eligibility

    assert measure_eligibility.detect_language is ad_text_facts.detect_language
    assert measure_eligibility.plain_text is ad_text_facts.plain_text
    assert [ad_text_facts.detect_language(t) for t in (EN, SR, DE, "short text")] == ["en", "sr", "de", "none"]


def test_foreign_only_when_clearly_outside_the_profile_languages():
    spoken = ["English (fluent)", "Serbian (native)"]
    assert ad_text_facts.foreign_language("de", spoken) is True
    assert ad_text_facts.foreign_language("en", spoken) is False
    assert ad_text_facts.foreign_language("sr", ["Bosnian"]) is False  # one family
    assert ad_text_facts.foreign_language("sr", ["Croatian"]) is False
    assert ad_text_facts.foreign_language("none", spoken) is False  # Unknown is never foreign
    assert ad_text_facts.foreign_language("de", []) is False  # a profile with no language: nothing to compare against
    assert ad_text_facts.foreign_language("de", ["German"]) is False


def test_contract_wording_states():
    pad = " filler words about the team and the product " * 8
    assert ad_text_facts.contract_wording({"description": "short"}) == "notext"
    assert ad_text_facts.contract_wording({"description": "Freelance product owner role." + pad}) == "contractor"
    assert ad_text_facts.contract_wording({"description": "A permanent position in our office." + pad}) == "employment"
    assert ad_text_facts.contract_wording({"description": "Permanent position or freelance work." + pad}) == "both"
    assert ad_text_facts.contract_wording({"description": "Nothing about the form." + pad}) == "none"


def test_window_removes_foreign_ads_before_it_is_formed_and_keeps_protected_ones():
    rows = [{"jobId": f"r{i}", "jobopsScore": 90 - i, "firstSeen": "2026-12-01", "qualification": "matched", "matchPercent": 95} for i in range(4)]
    rows[0]["adLanguageForeign"] = True
    rows[1]["adLanguageForeign"] = True
    rows[1]["protectedAd"] = True  # Saved: never in the window (it takes no place), never hidden by the switch
    args = dict(matching=True, target=2, line=70)
    assert recommended_window.recommended_window_ids(rows, **args) == ["r0", "r2"]
    assert recommended_window.recommended_window_ids(rows, **args, hide_foreign=True) == ["r2", "r3"]
    assert recommended_window.recommended_window_ids(rows, matching=True, target=None, line=70, hide_foreign=True) == ["r2", "r3"]
