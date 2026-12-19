"""Text helpers for job scoring."""

from __future__ import annotations

import html
import re
import unicodedata
from functools import lru_cache

TOKEN_RE = re.compile(r"[a-z0-9+#.]+", re.I)
TERM_TOKEN_RE = re.compile(r"[a-z0-9+#]+")
TERM_STOPWORDS = frozenset(
    {"and", "or", "of", "the", "to", "for", "in", "with", "a", "an"}
)

# Letters that carry no combining mark, so NFKD leaves them untouched.
_FOLD_MAP = str.maketrans({
    "đ": "d", "Đ": "D",
    "ø": "o", "Ø": "O",
    "ł": "l", "Ł": "L",
    "ß": "ss",
})

class _DropCombining(dict):
    """A `str.translate` table that deletes combining marks and keeps every other character: built lazily, one code point at a time."""

    def __missing__(self, code_point: int):
        ch = chr(code_point)
        self[code_point] = None if unicodedata.combining(ch) else ch
        return self[code_point]


_DROP_COMBINING = _DropCombining()


def fold_accents(text: str) -> str:
    """Strip diacritics so "Nis" and "Nis" compare equal.

    Job boards spell Serbian place and company names both ways. A location
    that fails to match raises nothing -- it just scores as a mismatch --
    so folding is applied to every comparison rather than case by case.

    Same result as `"".join(ch for ch in NFKD(text.translate(_FOLD_MAP)) if not combining(ch))`, which was the whole of it before the speed-up (scoring pass
    speed, owner brief 2026-12-09): plain ASCII is returned as it is (nothing in it decomposes, folds or combines), and the marks are deleted by one translate.
    """
    if text.isascii():
        return text
    decomposed = unicodedata.normalize("NFKD", text.translate(_FOLD_MAP))
    return decomposed.translate(_DROP_COMBINING)

@lru_cache(maxsize=2048)
def _normalized(text: str) -> str:
    unescaped = html.unescape(text)
    no_tags = re.sub(r"<[^>]+>", " ", unescaped)
    collapsed = re.sub(r"\s+", " ", no_tags).strip().lower()
    return fold_accents(collapsed)


def normalize_text(text: str) -> str:
    """Unescaped, tag-free, one-spaced, lower case and unaccented. A pure function of its text, remembered for the last 2048 texts: a scoring pass normalises the
    same ad text hundreds of times (one call per rule that reads it), and a string is immutable, so the remembered answer is the answer."""
    if not text:
        return ""
    return _normalized(text)


def tokenize(text: str) -> set[str]:
    return {t.lower() for t in TOKEN_RE.findall(normalize_text(text)) if len(t) > 1}


def contains_any(haystack: str, needles: list[str]) -> bool:
    h = normalize_text(haystack)
    return any(n and normalize_text(n) in h for n in needles)

def singularize(token: str) -> str:
    """Enough stemming to let "stakeholders" match "stakeholder"."""
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 4 and token.endswith("es") and not token.endswith("ses"):
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
        return token[:-1]
    return token


def term_tokens(text: str) -> set[str]:
    """Tokens used for keyword and corpus comparison. The caller gets its own set."""
    return set(_term_tokens(text)) if text else set()


@lru_cache(maxsize=256)
def _term_tokens(text: str) -> frozenset[str]:
    """One scored row asks for the same ad's tokens many times; a pure function of an immutable string (scoring pass speed, TD-17)."""
    return frozenset(
        singularize(token)
        for token in TERM_TOKEN_RE.findall(normalize_text(text))
        if len(token) > 1 and token not in TERM_STOPWORDS
    )
