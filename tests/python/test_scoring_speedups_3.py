"""TD-17: three shortcuts in the scoring pass, each against what it replaced. A wrong one would silently change scores or blocking."""

from __future__ import annotations

import random
import re

import domain_transfer
import text_utils
from match_engine import gates

MARKERS = [m for group in ("domains", "capabilities") for d in domain_transfer.ADJACENCY[group].values() for m in d["markers"]]


def test_a_marker_is_found_exactly_as_before():
    for marker in MARKERS:
        for text in ("", marker, f"a {marker} b", f"x{marker}", f"{marker}s", f"9{marker}", f"-{marker}.", marker[:-1], f"{marker[:-1]} {marker}", f"x{marker} {marker}"):
            old = re.search(rf"(?<![a-z0-9]){re.escape(marker)}(?![a-z0-9])", text) is not None
            assert domain_transfer._has(text, marker) is old, (marker, text)


NAMES = ["english", "german", "serbian", "serbo-croatian", "serbo croatian", "croatian", "engleski", "engleskog jezika", "srpski", "french", "spanish", "dutch", "germany", "englishman", "frenchise", ""]
FRAMES = ["fluent {} required", "{} is a plus", "{} or {} at b2 level or higher", "our {} accountants", "nice to have:\n- {}\n- sql", "you speak {}, {} preferred", "{}-based team. {} speakers only", "no language here"]


def test_language_demands_are_as_before(monkeypatch):
    rng = random.Random(1)
    ads = ["\n".join(rng.choice(FRAMES).format(rng.choice(NAMES), rng.choice(NAMES)) for _ in range(rng.randint(1, 6))) for _ in range(600)]
    requirements = [{"kind": "language", "text": "German B2", "importance": "must"}]
    new = [(gates._language_demands({"description": ad}), gates._language_demands({"description": ad}, requirements), [gates._languages_in(line) for line in ad.split("\n")]) for ad in ads]
    with monkeypatch.context() as patch:
        patch.setattr(gates, "_ANY_NAME", re.compile(""))  # matches everything: the code before the shortcut
        old = [(gates._language_demands({"description": ad}), gates._language_demands({"description": ad}, requirements), [gates._languages_in(line) for line in ad.split("\n")]) for ad in ads]
    assert new == old
    assert len({repr(a[0]) for a in new}) > 50  # the ads do ask for things


def test_term_tokens_are_as_before_and_the_caller_owns_them():
    for text in ("", "a", "Stakeholders, roadmaps and APIs!", "Niš <b>categories</b> &amp; boxes", "the of and", "C++ and .NET processes"):
        old = {text_utils.singularize(t) for t in text_utils.TERM_TOKEN_RE.findall(text_utils.normalize_text(text)) if len(t) > 1 and t not in text_utils.TERM_STOPWORDS}
        first = text_utils.term_tokens(text)
        assert first == old
        first.add("changed by the caller")
        assert text_utils.term_tokens(text) == old
