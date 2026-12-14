"""Scoring pass speed, second package (owner brief 2026-12-14): every speed-up gives what the old definition gave.

Synthetic text only. Each test sets the function against a copy of its old definition (written out here), over crafted and random texts, edge cases first: a skip that is only
right for ASCII, or only right in the common case, would be an output change. The multi-process helpers run in a fresh interpreter (a pool is never forked from a process with
other threads, and pytest-xdist workers have some).
"""

from __future__ import annotations

import json
import os
import random
import re
import subprocess
import sys
import unicodedata

import pytest

import location_text
import redact
from match_engine import gates, normalize
from text_utils import fold_accents

SNIPPETS = [
    "Call +381 11 234 5678 or 00381 11 234 5678.", "Phone: 064/123-4567, tel. (011) 234-5678", "WhatsApp 555-123-4567", "whatſapp +1 (555) 123-4567",
    "Mail jobs@example.com or HR.Team+x@sub.example.co.uk", "no contact here", "Salary 120 000 - 150 000 EUR", "ID 2024-0001-1234, 3.14.159.2653", "TEL 0641234567",
    "Candidates must be based in Germany.", "Remote - US only.", "Residents of Serbia only", "We hire nationals of Canada", "Remote (France)", "France, remote", "UK remote role",
    "right to work in the United Kingdom", "Remote in the EU", "Ｒｅｍｏｔｅ（Ｕｓａ）", "REMOTE: ITALY", "k remote İstanbul remote", "Niš, Đorđe, Zürich",
    "Fluent German is required. English is a plus.", "German or English required", "Native Serbian speaker", "Preferred: French", "<p>Spanish is mandatory</p>", "Bonus: Italian",
]


def texts(n: int, seed: int) -> list[str]:
    rnd = random.Random(seed)
    out = ["", "x", "@", "+", "00", "(", "0", "remote", "only", "ſ", "K"]
    for _ in range(n):
        out.append(rnd.choice([" ", "\n", ". ", " - "]).join(rnd.choice(SNIPPETS) for _ in range(rnd.randint(1, 6))))
    return out


# --- redact.mask_ad_contacts -----------------------------------------------------------------------------------------------------------------------------
def old_mask_ad_contacts(text: str):
    emails = len(redact.EMAIL_RE.findall(text))
    text = redact.EMAIL_RE.sub("[EMAIL]", text)
    phones = 0

    def phone(m):
        nonlocal phones
        number = m.group(1) if m.re.groups else m.group(0)
        if not redact._ad_phone(number):
            return m.group(0)
        phones += 1
        return m.group(0).replace(number, "[PHONE]") if m.re.groups else "[PHONE]"

    for pattern in redact.AD_PHONE_RES:
        text = pattern.sub(phone, text)
    spans = [m.span() for m in redact._AD_RUN_RE.finditer(text)
             if redact._phone_in_ad(m.group(0), text[max(0, m.start() - 40): m.start()], text[m.end(): m.end() + 8])]
    phones += len(spans)
    text = redact._replace_spans(text, spans, "[PHONE]")
    return text, {"emails": emails, "phones": phones}


@pytest.mark.parametrize("text", texts(600, 1))
def test_mask_ad_contacts_is_the_old_function(text):
    assert redact.mask_ad_contacts(text) == old_mask_ad_contacts(text)


# --- match_engine.normalize ------------------------------------------------------------------------------------------------------------------------------
def old_normalize(text):
    text = unicodedata.normalize("NFKC", str(text or ""))
    return " ".join(fold_accents(text).split()).casefold()


@pytest.mark.parametrize("text", [None, "", "  Plain  text\n", "Niš ĐORĐE Straße ﬁ ① Ｆｕｌｌ", "é combining", 12, 0, ["a"], *texts(40, 2)])
def test_normalize_is_the_old_function_and_stays_so_when_called_again(text):
    assert normalize.normalize(text) == old_normalize(text)
    assert normalize.normalize(text) == old_normalize(text)


def test_quote_in_is_unchanged():
    ad = "We are looking for a Product  Manager in Niš.\nMust have 5 years of experience."
    assert normalize.quote_in("product manager in nis", ad) and not normalize.quote_in("designer", ad) and not normalize.quote_in("", ad) and not normalize.quote_in(None, ad)


# --- gates.language_demands ------------------------------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("description", texts(80, 3))
def test_language_demands_is_the_uncached_function_and_each_caller_gets_its_own_list(description):
    job = {"description": description}
    for requirements in (None, [], [{"kind": "language", "importance": "must", "text": "German", "postingQuote": "German is required"}],
                         [{"kind": "language", "importance": "nice", "text": "French or Italian"}, {"kind": "skill", "importance": "must", "text": "SQL"}]):
        expected = gates._language_demands(job, requirements)
        first = gates.language_demands(job, requirements)
        assert first == expected
        first.append("changed by a caller")
        assert gates.language_demands(job, requirements) == expected
        assert gates.language_demands({"description": description + " "}, requirements) == gates._language_demands({"description": description + " "}, requirements)


def test_language_demands_keeps_the_error_of_an_unreadable_description():
    for bad in (12345, ["x"]):
        with pytest.raises(Exception):
            gates._language_demands({"description": bad})
        with pytest.raises(Exception):
            gates.language_demands({"description": bad})


# --- location_text._restrictions -------------------------------------------------------------------------------------------------------------------------
def old_restrictions(text: str) -> list[str]:
    found: list[str] = []
    folded = location_text._fold(text)
    for frame in location_text._frames():
        for m in frame.finditer(folded):
            name = m.group("c")
            code = location_text._table()[0].get(name) or ("US" if name == "us" and re.search(r"\bUS\b", text) else None)
            if code and code not in found:
                found.append(code)
    return found


@pytest.mark.parametrize("text", texts(500, 4))
def test_restrictions_are_the_old_function(text):
    assert location_text._restrictions(text) == old_restrictions(text)


EDGE_TEXTS = [
    "germany only", "germany   only", "germany\tonly", "germany\u00a0only", "germany - only", "germany -  only", "germany--only", "germanyonly", "germany only only", "only germany only",
    "united states of america only", "bosnia and herzegovina residents", "us only", "us-only", "uk residents", "uk\nresidents", "france remote", "france   remote", "france) remote",
    "(france)remote", "france – remote", "france \u2014 remote", "france: remote", "france, remote", "france,remote", "france :  , remote", "remote remote germany remote", "germany remote germany only",
    "usa remote us remote", "germany" + " " * 300 + "only", "germany" + " " * 300 + "remote", "x" * 500 + "germany only", "germany national", "germany nationals", "germany national only",
    "serbia remote. canada only. mexico residents, spain citizens", "k" * 50 + " remote", "ｇｅｒｍａｎｙ only", "Germany ONLY", "GERMANY REMOTE", "İtaly only", "no match here at all",
]


@pytest.mark.parametrize("text", EDGE_TEXTS + texts(300, 5))
def test_every_frame_gives_the_matches_of_finditer_with_the_same_spans_and_names(text):
    folded = location_text._fold(text)
    for number, frame in enumerate(location_text._frames()):
        expected = [(m.span(), m.group("c")) for m in frame.finditer(folded)]
        assert [(m.span(), m.group("c")) for m in location_text._frame_matches(number, frame, folded)] == expected, (number, text[:60])


def test_the_words_a_frame_needs_are_in_it():
    # the skip is right only while the frame text itself holds the word: a change of a frame must change the skip with it
    assert "only" in location_text._FRAMES[0] and location_text._FRAMES[5].endswith("remote\\b")
    folded_cases = ["germany only", "germany residents", "citizens of france", "nationals of spain", "germany remote", "germany: remote", "germany)remote", "germany – remote"]
    for case in folded_cases:
        assert location_text._restrictions(case) == old_restrictions(case)


# --- fast_json and rowmap, in a fresh interpreter --------------------------------------------------------------------------------------------------------
CHILD = r"""
import json, random, sys
import fast_json, rowmap
fast_json.MIN_ROWS = 3
rowmap.MIN_ROWS = 3
rnd = random.Random(7)
def val(d=0):
    k = rnd.random()
    if d > 3 or k < .3:
        return rnd.choice([None, True, False, 1, -3, 2.5, 1e22, 0.1, float(10**16), "é\n\"x \ud83d", "", "plain", "line\nbreak"])
    if k < .6:
        return [val(d + 1) for _ in range(rnd.randint(0, 3))]
    return {f"k{i}é": val(d + 1) for i in range(rnd.randint(0, 3))}
for n in (0, 1, 2, 5, 600):
    payload = {"meta": {"a": 1, "b": {"c": [1, 2, {}], "d": []}, "e": "ü\n"}, "jobs": [{"id": i, "v": val(), "w": {}, "z": []} for i in range(n)]}
    assert fast_json.dumps_scored(payload) == json.dumps(payload, indent=2), n
other = {"jobs": [], "meta": {}}
assert fast_json.dumps_scored(other) == json.dumps(other, indent=2)
three = {"meta": {}, "jobs": [{}] * 5, "extra": 1}
assert fast_json.dumps_scored(three) == json.dumps(three, indent=2)
rows = [{"i": i, "t": "x" * (i % 7)} for i in range(700)]
f = lambda row: (row["i"], row["t"].upper())
assert rowmap.map_rows(f, rows) == [f(r) for r in rows]
try:
    rowmap.map_rows(lambda row: 1 // (row["i"] - 400), rows)
    raise SystemExit("no error")
except ZeroDivisionError:
    pass
print("ok")
"""


def test_scored_file_text_and_row_map_equal_the_plain_ones_in_a_fresh_interpreter():
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}
    done = subprocess.run([sys.executable, "-c", CHILD], env=env, capture_output=True, text=True, timeout=300)
    assert done.returncode == 0 and done.stdout.strip() == "ok", done.stderr[-2000:]
    assert "DeprecationWarning" not in done.stderr
