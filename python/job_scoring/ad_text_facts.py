"""Free, deterministic readings of an ad's own text: its language and the contract wording it uses (owner brief 2026-12-15).

No model, no network, no profile. One definition for the app (`scorer.score_job` stamps `adLanguage` and `contractWording` on every scored row) and for the
measurement (`scripts/measure_eligibility.py`), so the two cannot drift. Both are heuristics with stated limits: the language is a stopword ratio (Serbian,
Croatian and Bosnian share one set: the heuristic cannot separate them), the contract wording is a phrase match that can never prove an ad accepts one form
ONLY. Neither blocks an ad or touches Fit.
"""

from __future__ import annotations

import html
import re
from collections import Counter

import eligibility

# ---------------------------------------------------------------- language (stopword ratio)

def _stopword_sets() -> dict[str, set[str]]:
    """Built on first use: `match_engine.gates` imports `scorer`, which imports this module, so gates cannot be imported at load time."""
    global _SETS
    if _SETS is None:
        from match_engine import gates

        sets = _RAW_SETS(gates)
        count = Counter(w for words in sets.values() for w in words)
        _SETS = {k: {w for w in words if count[w] == 1} for k, words in sets.items()}  # a token two languages share says nothing
    return _SETS


_SETS: dict[str, set[str]] | None = None


def _RAW_SETS(gates) -> dict[str, set[str]]:
    return {
    "en": set(gates._STOPWORDS),
    "sr": set("je su se da za sa od koji koja koje kao ili će ce biti smo ste nije što sto šta sta sve naš nas naša naše vaše vas mi vi "
              "ima imate radno iskustvo posao kandidat ukoliko takođe takodje "
              "је су се да за са од који која које као или ће бити смо сте није што шта све наш наша наше ваше вас ми ви".split()),
    "de": set("der die das und ist nicht mit für fur von sie wir ein eine einen den dem zu im auf bei oder auch werden als sich wird dass "
              "aus nach über uber unsere ihre ihr du dein deine uns zur zum bist sind haben hast".split()),
    "fr": set("le la les des et est pour une dans que qui du nous vous votre notre sur avec pas plus ou au aux ce cette sont être avoir".split()),
    "es": set("el los las del y en para con una por que su sus nuestro nuestra experiencia ser son como más se al".split()),
    "it": set("il gli di per con una che nel della dei delle sono non più ai alla le".split()),
    "nl": set("de het een en van voor met op te zijn wij je onze ook bij naar aan als dat".split()),
    "pl": set("się nie jest dla oraz do jak z w lub przez nasz nasze naszej".split()),
    }


_TOKEN = re.compile(r"[^\W\d_]+", re.UNICODE)
MIN_TOKENS = 25
MIN_RATIO = 0.10
LANG_LABEL = {"en": "English", "sr": "Serbian/Bosnian/Croatian", "de": "German", "other": "Other (fr, es, it, nl, pl)", "none": "Unclassified (short, empty or no signal)"}


def plain_text(job: dict) -> str:
    return " ".join(re.sub(r"<[^>]+>", " ", html.unescape(job.get("description") or "")).split())


def detect_language(text: str) -> str:
    """`en`, `sr` (Serbian / Croatian / Bosnian), `de`, `other` (fr, es, it, nl, pl) or `none` (too short, or no clear signal)."""
    tokens = _TOKEN.findall(text.lower())
    if len(tokens) < MIN_TOKENS:
        return "none"
    scores = {lang: sum(t in words for t in tokens) / len(tokens) for lang, words in _stopword_sets().items()}
    best = max(scores, key=scores.get)
    if scores[best] < MIN_RATIO:
        return "none"
    return best if best in ("en", "sr", "de") else "other"


def ad_language(job: dict) -> str:
    return detect_language(plain_text(job))


# ---------------------------------------------------------------- contract wording (phrase match, text only)
_CONTRACTOR = re.compile(
    r"\b(?:freelanc\w*|independent contractors?|self[- ]employed|1099|contractor (?:position|role|opportunity)|contract(?:ing)? (?:position|role)|"
    r"ugovor o delu|ugovor o djelu|honorar\w*|freiberuf\w*|werkvertrag|samostaln\w+ (?:preduzetnik|delatnost))\b")
_EMPLOYMENT = re.compile(
    r"\b(?:permanent (?:position|role|contract|employment|job)|employment (?:contract|agreement)|contract of employment|full[- ]time employment|"
    r"indefinite[- ]term|festanstellung|unbefristet\w*|arbeitsvertrag|anstellung|ugovor o radu|radni odnos\w*|w-?2 employee|salaried)\b")
CONTRACT_STATES = ("contractor", "employment", "both", "none", "notext")


def contract_wording(job: dict) -> str:
    """The contract wording the ad's text uses: `contractor` (B2B, contractor or freelance wording), `employment`, `both`, `none` (nothing stated) or `notext`
    (under 30 words). Wording only: an ad that says contractor may still offer employment elsewhere in its text, so this never proves an exclusive form."""
    text = plain_text(job)
    if len(text.split()) < 30:
        return "notext"
    low = text.lower()
    contractor = bool(eligibility.b2b_wording(job.get("description")) or _CONTRACTOR.search(low))
    employed = bool(_EMPLOYMENT.search(low))
    return "both" if contractor and employed else "contractor" if contractor else "employment" if employed else "none"


# ---------------------------------------------------------------- is the ad's language outside the profile's?
# The detected codes and the profile language names each stands for. Serbian, Croatian and Bosnian are one family: the stopword reading cannot tell them apart.
_FAMILY_NAMES = {
    "en": ("english",),
    "sr": ("serbian", "croatian", "bosnian", "serbo"),
    "de": ("german", "deutsch"),
    "other": ("french", "spanish", "italian", "dutch", "polish"),
}


def foreign_language(language: str, spoken: list | None) -> bool:
    """True only when the ad's detected language is clearly outside the profile's languages. `none` (short, empty, unclear) is never foreign, and neither is
    any ad when the profile lists no language at all: nothing is known to compare against. `other` (fr, es, it, nl, pl) is foreign unless the profile lists one of them."""
    names = [str(x).lower() for x in (spoken or []) if str(x).strip()]
    if language not in _FAMILY_NAMES or not names:
        return False
    return not any(word in name for name in names for word in _FAMILY_NAMES[language])
