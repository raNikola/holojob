"""The one text normalization quotes are compared under (contract section 5.2)."""

from __future__ import annotations

import unicodedata
from functools import lru_cache

from text_utils import fold_accents


@lru_cache(maxsize=256)
def _normalized(text: str) -> str:
    text = unicodedata.normalize("NFKC", text)
    return " ".join(fold_accents(text).split()).casefold()


def normalize(text: str | None) -> str:
    """NFKC, diacritics folded as text_utils folds them, whitespace collapsed, case folded.

    A pure function of its string, so the last 256 texts are remembered (scoring pass speed, owner brief 2026-12-14): `quote_in` normalises the same ad text once per quote,
    and a string is immutable, so the remembered answer is the answer."""
    return _normalized(str(text or ""))


def quote_in(quote: str | None, source: str | None) -> bool:
    """True when the quote, normalized, is a non-empty substring of the normalized source."""
    needle = normalize(quote)
    return bool(needle) and needle in normalize(source)
