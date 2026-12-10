"""The strict employer key a mute compares (owner brief 2026-12-10, correction 1). A port of ApplyPack `src/employer.ts` `employerKey` (ADR 0056).

Accents and case folded, "&" read as "and", punctuation gone, a leading "the" and a CLOSED list of trailing legal forms dropped ("Acme, Inc.", "ACME Inc" and "Acme" are
one employer). Nothing else is dropped: "Acme Group", "Acme Labs" and "Acme Technologies" stay other companies, because a mute that swallowed a different employer would hide
ads nobody asked to hide. Own deviation from ApplyPack: none in the rule; the JS port (`src/modules/mutes/employerKey.js`) is held equal by `tests/fixtures/employer-keys.json`.

This is NOT `company_key` (the lenient key the ledger and the watchlist use; it also strips "group", "technologies" and a trailing country). A mute must not merge
what a watchlist star may.
"""

from __future__ import annotations

import re
import unicodedata

MAX_EMPLOYER_CHARS = 120

# What a feed writes when it names no employer (`remoteok`, `wwr`, Djinni: "Unknown"; `yc`: "YC Startup"). Such a name is no company: it is never muted, never followed on the
# watchlist, never a dedupe or repost key, so employer-less ads are never grouped together (owner brief 2026-12-10, B2). The JS twin is `src/modules/mutes/employerKey.js`.
PLACEHOLDERS = frozenset({"unknown", "yc startup", "unspecified", "not named", "n a", "none", "confidential", "anonymous"})

LEGAL_FORMS = (
    ("inc",), ("incorporated",), ("llc",), ("llp",), ("lp",), ("ltd",), ("limited",), ("corp",), ("corporation",),
    ("co",), ("plc",), ("pte",), ("pty",), ("pvt",), ("gmbh",), ("ag",), ("kg",), ("se",), ("ug",), ("sa",), ("sas",),
    ("sarl",), ("srl",), ("spa",), ("sl",), ("bv",), ("nv",), ("oy",), ("oyj",), ("ab",), ("as",), ("asa",), ("aps",),
    ("kft",), ("zrt",), ("ou",), ("sro",), ("doo",), ("ooo",),
    ("and", "co"), ("s", "a"), ("s", "l"), ("b", "v"), ("n", "v"), ("s", "r", "l"), ("s", "p", "a"),
    ("s", "r", "o"), ("d", "o", "o"), ("sp", "z", "o", "o"), ("e", "v"), ("ug", "haftungsbeschrankt"),
)
_NOT_WORD = re.compile(r"[\W_]+")


def _ends_with(words: list[str], form: tuple[str, ...]) -> bool:
    return len(words) > len(form) and tuple(words[len(words) - len(form):]) == form


def employer_key(name) -> str | None:
    """The key two spellings of one company share, or None for a name with no letters or digits."""
    text = unicodedata.normalize("NFKD", str(name or ""))
    text = "".join(ch for ch in text if not unicodedata.category(ch).startswith("M")).lower().replace("&", " and ")
    words = [w for w in _NOT_WORD.sub(" ", text).strip().split(" ") if w]
    if len(words) > 1 and words[0] == "the":
        words = words[1:]
    while True:
        forms = [f for f in LEGAL_FORMS if _ends_with(words, f)]
        if not forms:
            break
        words = words[: len(words) - len(max(forms, key=len))]
    return " ".join(words) or None


def is_placeholder(name) -> bool:
    """True for a name that says no company: empty, no letters, or one of PLACEHOLDERS."""
    key = employer_key(name)
    return key is None or key in PLACEHOLDERS
