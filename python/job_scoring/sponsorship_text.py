"""What an ad's own words say about sponsorship, a visa or a work permit: refusals (shared by eligibility and the regional rules).

Pure text, standard library only, so the discovery side (which must not put job_scoring on sys.path) can load it by path.
"""

from __future__ import annotations

import html
import re
from functools import lru_cache

# What a quote must show before "not_offered" counts as a refusal: sponsorship, a visa or a permit refused or
# excluded. A quote that only requires an existing right to work ("must be authorized to work in X") refuses nothing.
_STOP = r"[^.;!?]"
_NEG = r"(?:\bnot\b|n't\b|\bcannot\b|\bcan\s+not\b|\bunable\b|\bnever\b|\bno\s+longer\b|\bineligible\b)"
_SPONSOR = r"sponsor\w*"
_PERMIT = r"(?:visas?|work\s+permits?|work\s+authori[sz]ation|employment\s+authori[sz]ation|immigration)"
_REFUSAL_PATTERNS = [re.compile(p) for p in (
    # "do not sponsor", "unable to sponsor", "not eligible for ... sponsorship", "must not require sponsorship"
    rf"{_NEG}{_STOP}{{0,60}}?\b{_SPONSOR}",
    # "do not provide visa support", "cannot offer work permits": a need / require / have / hold in between is a candidate duty.
    rf"{_NEG}(?:(?!\b(?:need|needs|require|requires|required|have|has|hold|holds)\b){_STOP}){{0,60}}?\b{_PERMIT}",
    # "no visa sponsorship available", "no sponsorship", "no visa support"
    rf"\bno\b(?:\s+[\w-]+){{0,3}}?\s+(?:{_SPONSOR}|visa\s+(?:support|assistance))",
    # "without the need for ... sponsored work authorization", "without sponsorship"
    rf"\bwithout\b{_STOP}{{0,60}}?\b{_SPONSOR}",
    # "sponsorship is not available", "visa sponsorship unavailable"
    rf"\b{_SPONSOR}(?:\s+[\w-]+){{0,3}}?[\s:,-]+(?:not|unavailable)\b|\b{_SPONSOR}\s+\w*n't\b",
    # "require sponsorship now or in the future"
    rf"\b(?:requir\w+|need\w*){_STOP}{{0,40}}?{_SPONSOR}{_STOP}{{0,40}}?\b(?:now\s+or\s+in\s+the\s+future|in\s+the\s+future|at\s+any\s+time)",
)]


def refuses_sponsorship(evidence: str | None) -> bool:
    """True when the ad's own quote refuses or excludes sponsorship, a visa or a work permit."""
    return _refuses(str(evidence or ""))


@lru_cache(maxsize=8192)
def _refuses(evidence: str) -> bool:
    """A pure function of the string, remembered: reading an ad asks it for the same sentences several times (scoring pass speed, owner brief 2026-12-14)."""
    text = re.sub(r"\s+", " ", evidence.lower().replace("\u2019", "'")).strip()
    return bool(text) and any(p.search(text) for p in _REFUSAL_PATTERNS)


def refusal_sentences(description):
    """Every sentence of the ad that refuses sponsorship, a visa or a permit, in order (verbatim from the stored text)."""
    plain = re.sub(r"\*+|_{2,}", " ", re.sub(r"<[^>]+>", " ", html.unescape(str(description or ""))))
    for part in re.split(r"\n\s*\n|(?<=[.!?])\s+", plain):
        sentence = " ".join(part.split())
        if 8 <= len(sentence) <= 400 and refuses_sponsorship(sentence):
            yield sentence


def refusal_sentence(description) -> str | None:
    """The ad's first sentence that refuses sponsorship, a visa or a permit, or None."""
    return next(refusal_sentences(description), None)
