"""The five gates, each pass, unknown or fail, decided in code (contract 5.4).

Every result comes from logic the current scorer already uses, so the engine
and matchScore read the same facts the same way:

  work_authorization  work_authorization.authorization_status, without the
                      candidate's location set (that is the location gate).
  location            the same status's OUTSIDE_ALLOWED, then
                      location_match.score_location_match's verdict.
  language            candidate.gates.languages against the languages the ad
                      requires, read in code from must-have language
                      requirements and from the ad's own sentences.
  salary_floor        salary.parse_monthly_eur and salary.below_minimum.
  role_family         the posting's llmFacts.roleTrack against the role-family
                      config (scorer.accepted_tracks); unknown when the profile
                      sets no family.

The model's quote for a gate is carried for display and decides nothing.
Unknown is never fail: a gate fails only on a stated fact that rules the job
out, the way "unknown never caps" holds for matchScore.

`job` is the discovered job with its llmFacts, not the contract's `posting`:
the gates need fields the posting does not carry (salary, isRemote,
workMode, remoteEligibility, visaSponsorship).
"""

from __future__ import annotations

import html
import re

import work_authorization as wa
from dimensions import location_match as lm
from salary import below_minimum, parse_monthly_eur
from scorer import accepted_tracks, role_on_track
from text_utils import normalize_text

from .verify import CONFIRMED_FACT_STRENGTH, _resolved

GATES = ("work_authorization", "location", "language", "salary_floor", "role_family")
PASS, UNKNOWN, FAIL = "pass", "unknown", "fail"
_RANK = {PASS: 0, UNKNOWN: 1, FAIL: 2}

AUTHORIZATION_RESULTS = {
    wa.AUTHORIZED: PASS,
    wa.SPONSORED: PASS,
    wa.NEEDS_VISA_REFUSED: FAIL,
    # Silent on sponsorship: many employers sponsor when asked, so check first.
    wa.NEEDS_VISA_SILENT: UNKNOWN,
    wa.UNKNOWN: UNKNOWN,
}

# location_match's scores, read as a verdict. Only a confirmed onsite role
# away from the candidate's own cities fails; hybrid and an unknown work mode
# are worth checking, not ruling out.
LOCATION_RESULTS = {
    lm.REMOTE_PREFERRED: PASS,
    lm.REMOTE: PASS,
    lm.PREFERRED_PLACE: PASS,
    lm.RELOCATION_ACCEPTABLE: PASS,
    lm.HYBRID_ELSEWHERE: UNKNOWN,
    lm.UNKNOWN_LOCATION: UNKNOWN,
    lm.NOT_REMOTE_UNKNOWN_MODE: UNKNOWN,
    lm.COUNTRY_ONLY_UNKNOWN_MODE: UNKNOWN,
    lm.ONSITE_ELSEWHERE: FAIL,
}

# Spoken languages, matched on folded text (text_utils), English and Serbian
# spellings. A name the table does not know is not read at all.
# The Serbian forms of a language name: "engleski", "engleskog", "engleskom", "engleskim", "engleskoj", "engleskih", "englesku". A stem with `\w*` also read a place or a
# company ("Danske Bank", "Nemacka" the country, "Hrvatska") as a language; only whole language-adjective forms count (owner brief 2026-12-15).
_END = r"(?:i|og|om|im|oj|ih|u)"

LANGUAGES = {
    "English": rf"english|englesk{_END}",
    "Serbian": rf"serbian|srpsk{_END}",
    "Croatian": rf"(?<!serbo-)(?<!serbo )croatian|hrvatsk{_END}",  # not the second half of "Serbo-Croatian"
    "Bosnian": rf"bosnian|bosansk{_END}",
    "Montenegrin": rf"montenegrin|crnogorsk{_END}",
    # "BCS" alone is the British Computer Society in a UK ad, so it counts only next to "language".
    "Serbo-Croatian": rf"serbo[- ]?croatian|bcms|bhs|b/c/s|bcs(?= language| speaker)",
    "Macedonian": rf"macedonian|makedonsk{_END}",
    "German": rf"german|deutsch|nemack{_END}|njemack{_END}",
    "French": rf"french|francusk{_END}",
    "Spanish": rf"spanish|spansk{_END}",
    "Italian": rf"italian|italijansk{_END}",
    "Russian": rf"russian|rusk(?:i|og|om)\b",
    "Dutch": rf"dutch|holandsk{_END}",
    "Portuguese": rf"portuguese|portugalsk{_END}",
    "Hungarian": rf"hungarian|madarsk{_END}",
    "Romanian": rf"romanian|rumunsk{_END}",
    "Bulgarian": rf"bulgarian|bugarsk{_END}",
    "Greek": rf"greek|grck{_END}",
    "Turkish": rf"turkish|tursk{_END}",
    "Swedish": rf"swedish|svedsk{_END}",
    "Norwegian": rf"norwegian|norvesk{_END}",
    "Danish": rf"danish|dansk{_END}",
    "Finnish": rf"finnish|finsk{_END}",
    "Czech": rf"czech|cesk{_END}",
    "Arabic": rf"arabic|arapsk{_END}",
    "Chinese": rf"chinese|mandarin|kinesk{_END}",
    "Japanese": rf"japanese|japansk{_END}",
}
_NAME = {lang: re.compile(rf"\b(?:{pattern})\b") for lang, pattern in LANGUAGES.items()}
# Matches exactly when some pattern of _NAME does: a text it misses names no language, and is not asked thirty times over (scoring pass speed, TD-17).
_ANY_NAME = re.compile(rf"\b(?:{'|'.join(LANGUAGES.values())})\b")

# A language counts as required only next to words that ask for it, within
# one clause: "fluency in spoken and written English", "upper-intermediate
# or higher level of English", "poznavanje engleskog jezika". A bare mention
# ("sharpen your English skills" in a benefits list) is not a requirement.
_ASK_BEFORE_STRICT = (
    r"fluen\w*|proficien\w*|native|exceptional|excellent|"
    r"advanced|intermediate|written|spoken|communicat\w*|speak\w*|"
    r"\b[abc][12]\b|tecn\w*|(?:required|mandatory|essential|must)\W+(?:\w+\W+){0,2}$"
)
# Loose markers also fit a content phrase: "knowledge of Spanish e-invoicing" is about a subject, not a language.
_ASK_BEFORE_LOOSE = r"command of|knowledge of|level of|poznavanj\w*|znanj\w*"
_ASK_BEFORE = _ASK_BEFORE_STRICT + "|" + _ASK_BEFORE_LOOSE
# "required" must follow the language directly: "Spanish, where required" is about postings, not the hire.
_ASK_AFTER_STRICT = (r"written|spoken|fluen\w*|proficien\w*|\b[abc][12]\b|jezik\w*|native|"
                     r"^\W*(?:is\s+|are\s+)?(?:required|mandatory|essential)")
_ASK_AFTER_LOOSE = r"level"  # "French accounting firms at leadership level" is not a language level
_ASK_AFTER = _ASK_AFTER_STRICT + "|" + _ASK_AFTER_LOOSE
# The word right after a language name that keeps it a language: anything else ("Spanish e-invoicing",
# "German regulation", "French accountant") makes the name a modifier of a subject, and only the strict markers can still ask.
_LANGUAGE_FOLLOWERS = frozenset(
    "and or ili as at in to for with on of by from is are be a an the it you we but while when where if that who "
    "level language languages speaker speakers speaking native mother tongue fluent fluency proficiency proficient "
    "skills skill communication written spoken verbal required mandatory essential plus advantage bonus preferred "
    "ability knowledge ideally desirable beneficial both either also not no".split())
# A clause that calls the language a plus is a nice-to-have, not a gate.
_OPTIONAL = re.compile(
    r"\b(?:plus|advantage|bonus|nice[- ]to[- ]haves?|preferred|desirable|prednost|an asset|beneficial|ideally|optional|"
    r"highly recommended|(?:would be )?fantastic if)\b")
# "B2 or above", "C1 oder höher", "B2 or C1" say a level, not a second language (owner decision 2026-12-05). Removed before an "or" is read
# as an alternative between languages. Matches raw and folded text.
_LEVEL_OR = re.compile(
    r"(?:\b(?:and/or|or|oder|ili)\b|/)\s*(?:above|higher|better|more|greater|upwards|h(?:ö|oe|o)her|besser|mehr|vi[sš]e)\b"
    r"|(?<=\b[abc][12])\+?\s*(?:\bor\b|\boder\b|\bili\b|/)\s*(?=[abc][12]\b)", re.I)


def without_level_or(text: str) -> str:
    return _LEVEL_OR.sub(" ", text)


# "German or English", "English and/or Russian": any one of the named languages will do.
_ALTERNATIVE = re.compile(r"\b(?:or|and/or|ili)\b|/")
# Clauses are cut from the raw ad, before normalize_text collapses its line
# breaks and tags: one bullet is one clause, so a "preferred" in one bullet
# does not hide the language another bullet requires.
_CLAUSE_BREAK = re.compile(r"<[^>]+>|[.;!?\n\u2022]|\s[-*]\s")


_LINE_BREAK = re.compile(r"\n|<br\s*/?>|</?(?:p|li|div|ul|ol|tr|h\d)\b[^>]*>", re.I)
_BULLET = re.compile(r"^\W{0,3}[-*\u2022\u00b7\u25aa\u2023\u25e6]\s")


def _is_heading(line: str, text: str) -> bool:
    """A short line that is not a bullet or a sentence: "Nice to have (but not required)", "**What you bring**"."""
    return bool(text) and len(text) <= 70 and len(text.split()) <= 9 and not _BULLET.match(line.strip()) \
        and not re.search(r"[.;,!?]$", text)


def _clauses_marked(description: str) -> list[tuple[str, bool]]:
    """(clause, under a preferred heading): bullets below "Preferred Qualifications" or "Nice to have" are optional
    until the next heading. A heading that does not say so ends the section."""
    out: list[tuple[str, bool]] = []
    under = False
    for line in _LINE_BREAK.split(html.unescape(description or "")):
        text = normalize_text(line)
        if _is_heading(line, text):
            under = bool(_OPTIONAL.search(text))
        for part in _CLAUSE_BREAK.split(line):
            clause = normalize_text(part)
            if clause:
                out.append((clause, under))
    return out


def _clauses(description: str) -> list[str]:
    return [clause for clause, _ in _clauses_marked(description)]


def _languages_in(text: str) -> set[str]:
    if not _ANY_NAME.search(text):
        return set()
    return {lang for lang, pattern in _NAME.items() if pattern.search(text)}


REQUIRED, OPTIONAL, MENTIONED = "required", "optional", "mentioned"


def _split_by_marker(clause: str) -> list[str]:
    """A clause cut at the commas where "a plus" starts or stops applying:
    "German is an advantage, fluent English required" is two statements."""
    parts = clause.split(", ")
    out = [parts[0]]
    for part in parts[1:]:
        if bool(_OPTIONAL.search(out[-1])) != bool(_OPTIONAL.search(part)):
            out.append(part)
        else:
            out[-1] += ", " + part
    return out


def _requirement_groups(req: dict) -> list[frozenset]:
    """The alternative groups one kind-language requirement names: one group for "A or B", else one per language."""
    if req.get("kind") != "language":
        return []
    text = normalize_text(f"{req.get('text') or ''} {req.get('postingQuote') or ''}")
    named = _languages_in(text)
    if not named:
        return []
    return [frozenset(named)] if _ALTERNATIVE.search(without_level_or(text)) else [frozenset({lang}) for lang in named]


def must_language_quotes(requirements: list[dict] | None) -> dict[frozenset, list[str]]:
    """The extraction's postingQuote for each must-have language group: {group: [quote, ...]}. The caller checks a quote against the ad."""
    out: dict[frozenset, list[str]] = {}
    for req in requirements or []:
        if req.get("importance") == "must" and req.get("postingQuote"):
            for group in _requirement_groups(req):
                out.setdefault(group, []).append(str(req["postingQuote"]))
    return out


_DEMANDS_CACHE: dict[tuple[str, str], tuple[tuple[frozenset, str], ...]] = {}
_DEMANDS_CACHE_ROWS = 16


def language_demands(job: dict, requirements: list[dict] | None = None) -> list[tuple[frozenset, str]]:
    """`_language_demands`, remembered for the last few (ad text, requirements) pairs. The answer is a function of those two and nothing else, and one scored row asks it
    several times (the language state, the gap, the engine gate): scoring pass speed, owner brief 2026-12-14. Every caller gets its own list."""
    description = job.get("description") or ""
    if not isinstance(description, str):
        return _language_demands(job, requirements)
    key = (description, repr(requirements))
    held = _DEMANDS_CACHE.get(key)
    if held is None:
        if len(_DEMANDS_CACHE) >= _DEMANDS_CACHE_ROWS:
            _DEMANDS_CACHE.clear()
        held = _DEMANDS_CACHE[key] = tuple(_language_demands(job, requirements))
    return list(held)


def _language_demands(job: dict, requirements: list[dict] | None = None) -> list[tuple[frozenset, str]]:
    """What the ad asks for in languages: [(alternatives, level)], level required, optional or mentioned.

    `alternatives` is the set of languages of which one is enough ("German or
    English"). A must-have language requirement is required, any other
    importance optional (the extraction says which). The ad's own clauses are
    read as well: a language next to words that ask for it is required unless
    the clause calls it a plus; a bare mention is only "mentioned" and
    settles nothing. Required wins over optional wins over mentioned.
    """
    demands: dict[frozenset, str] = {}

    def add(group, level):
        group = frozenset(group)
        rank = (MENTIONED, OPTIONAL, REQUIRED)
        if group and rank.index(level) >= rank.index(demands.get(group, MENTIONED)):
            demands[group] = level

    for req in requirements or []:
        for group in _requirement_groups(req):
            add(group, REQUIRED if req.get("importance") == "must" else OPTIONAL)
    extracted = set().union(*demands) if demands else set()
    for clause, under_heading in ((part, under) for c, under in _clauses_marked(job.get("description") or "")
                                  for part in _split_by_marker(c)):
        if not _ANY_NAME.search(clause):
            continue
        optional = under_heading or bool(_OPTIONAL.search(clause))
        asked = set()
        for lang, name in _NAME.items():
            for match in name.finditer(clause):
                before = clause[max(0, match.start() - 40):match.start()]
                after = clause[match.end():match.end() + 40]
                follower = re.match(r"[\s-]*([a-z]+)", clause[match.end():])
                modifier = bool(follower) and follower.group(1) not in _LANGUAGE_FOLLOWERS
                ask_before = _ASK_BEFORE_STRICT if modifier else _ASK_BEFORE
                ask_after = _ASK_AFTER_STRICT if modifier else _ASK_AFTER
                if re.search(ask_before, before) or re.search(ask_after, after):
                    asked.add(lang)
        # The extraction already says how the ad treats a language it extracted; the clause is not read again.
        named = _languages_in(clause) - extracted
        asked &= named
        if len(named) > 1 and _ALTERNATIVE.search(without_level_or(clause)) and asked:
            add(named, OPTIONAL if optional else REQUIRED)
            continue
        for lang in named:
            add({lang}, OPTIONAL if optional else (REQUIRED if lang in asked else MENTIONED))
    # An extracted requirement already says how the ad treats a language: drop its bare mentions.
    settled = set().union(*(g for g, level in demands.items() if level != MENTIONED)) if demands else set()
    return [(g, level) for g, level in demands.items() if level != MENTIONED or not (g <= settled)]


def required_languages(job: dict, requirements: list[dict] | None = None) -> set[str]:
    """Every language some required demand names (alternatives included)."""
    return set().union(*(g for g, level in language_demands(job, requirements) if level == REQUIRED), set())


# Languages that count as one for the candidate: speaking any member covers all of them, and
# `also` are covered too. Small on purpose; an entry is an owner decision (ENGINE_CONTRACT.md).
# Croatian, Bosnian, Montenegrin and Macedonian are not covered (owner decision 2026-12-05): each needs its own entry in the profile.
# "Serbo-Croatian" is a name that includes Serbian.
LANGUAGE_COVERAGE = (
    {"members": frozenset({"Serbian", "Serbo-Croatian"}), "also": frozenset()},
)


def covered_languages(spoken: set[str]) -> set[str]:
    """The languages the list covers: those it names, plus a spoken one's close relatives."""
    covered = set(spoken)
    for group in LANGUAGE_COVERAGE:
        if spoken & group["members"]:
            covered |= group["members"] | group["also"]
    return covered


# Where a language requirement settled in code points for its evidence: the
# candidate's own language list, which is never sent to the provider.
LANGUAGES_EVIDENCE_ID = "gates.languages"


def _spoken(gates: dict) -> dict[str, str]:
    """Each language the candidate lists, by name, with the entry that names it ("English (fluent)")."""
    spoken = {}
    for entry in gates.get("languages") or []:
        for lang in _languages_in(normalize_text(entry)):
            spoken.setdefault(lang, entry)
    return spoken


def settle_language(req: dict, candidate: dict) -> dict | None:
    """A kind-language requirement resolved in code, or None to leave it to the matcher.

    The spoken-languages list is closed: a language is covered when it is on
    the list or a close relative of a listed one (covered_languages). The
    language name only, not the level. MET when the requirement is covered
    (every language it names, or any one of them when they are alternatives),
    credited as the candidate's own statement (CONFIRMED_FACT_STRENGTH).
    Not covered: CONTRADICTED (settled in code), whatever the importance; a CV item that mentions
    the language hands an optional requirement to the matcher as before, and
    for a must-have it is a conflict (the gate fails the ad) that is reported
    in `conflict`, not decided. UNKNOWN when the candidate lists no languages
    at all. A requirement that names no language the table knows goes to the
    matcher.
    """
    if req.get("kind") != "language":
        return None
    text = normalize_text(f"{req.get('text') or ''} {req.get('postingQuote') or ''}")
    named = _languages_in(text)
    if not named:
        return None
    gates = candidate.get("gates") or {}
    if not gates.get("languages"):
        return _resolved(req, "UNKNOWN", None, None, False, 0)
    spoken = _spoken(gates)
    covered = covered_languages(set(spoken))
    ok = bool(named & covered) if _ALTERNATIVE.search(without_level_or(text)) else named <= covered
    if ok:
        entries = {spoken[lang] for lang in spoken if named & covered_languages({lang})}
        return _resolved(req, "MET", LANGUAGES_EVIDENCE_ID, "; ".join(sorted(entries)), True, CONFIRMED_FACT_STRENGTH)
    lacking = named - covered
    mentioned = set().union(*(_languages_in(normalize_text(e.get("text") or "")) for e in candidate.get("evidence") or []))
    if lacking & mentioned:
        if req.get("importance") != "must":
            return None
        missing = _resolved(req, "CONTRADICTED", None, None, False, 0)
        missing["conflict"] = (f"language requirement {req.get('id')!r} is must-have and not covered by the profile's "
                               f"languages, but a CV item mentions {', '.join(sorted(lacking & mentioned))}")
        return missing
    return _resolved(req, "CONTRADICTED", None, None, False, 0)


def _prefs(gates: dict) -> dict:
    """candidate.gates in the jobFitPreferences shape the existing modules read."""
    return {
        "workAuthorization": gates.get("workAuthorization") or {},
        "allowedLocations": gates.get("allowedLocations") or [],
        "preferredLocations": gates.get("preferredLocations") or [],
        "remotePreference": gates.get("remotePreference") or "",
        "relocation": gates.get("relocation") or "none",
        "country": gates.get("country") or "",
    }


def work_authorization_result(job: dict, gates: dict) -> str:
    prefs = {**_prefs(gates), "allowedLocations": []}
    return AUTHORIZATION_RESULTS[wa.authorization_status(job, prefs)["status"]]


def location_result(job: dict, gates: dict) -> str:
    """Fail outside the allowed places; unknown when a remote ad does not say Serbia is included; pass when it does."""
    prefs = _prefs(gates)
    authorization = wa.authorization_status(job, prefs)
    if authorization["status"] == wa.OUTSIDE_ALLOWED:
        return FAIL
    state = (authorization.get("location") or {}).get("state")
    if state == "unknown":
        return UNKNOWN
    if state == "pass":
        return PASS
    score, _ = lm.score_location_match(job, {"jobFitPreferences": prefs})
    result = LOCATION_RESULTS[score]
    # "Elsewhere" means away from the cities the candidate named; with none
    # named, nothing is known to be elsewhere.
    if result == FAIL and not _commute_places(prefs):
        return UNKNOWN
    return result


def _commute_places(prefs: dict) -> list[str]:
    """The cities location_match treats as places to commute to (countries never are)."""
    named = [normalize_text(p) for p in prefs["preferredLocations"]]
    return [p for p in named if p and p != "remote" and not lm.country_of_name(p)]


def language_result(job: dict, gates: dict, requirements: list[dict] | None = None) -> str:
    """Fail on a required language the closed list does not cover; unknown when nothing is settled.

    Required means the extraction marks it must-have or the ad's clause asks
    for it ("fluent", "required", "native"). Covered means on the candidate's
    list or a close relative of a listed language (covered_languages); of
    alternatives ("German or English") one is enough. A preferred or plus
    language never fails, and a bare mention settles nothing. Unknown also
    when the candidate lists no languages. Only the language is compared,
    not the level.
    """
    spoken = set(_spoken(gates))
    required = [alternatives for alternatives, level in language_demands(job, requirements) if level == REQUIRED]
    if not required or not spoken:
        return UNKNOWN
    covered = covered_languages(spoken)
    return PASS if all(group & covered for group in required) else FAIL


# A required-language cap rests on the ad's own words, so it needs a text that can be read: enough words, English
# (the name table and the ask markers are English-centred), and not cut off. Thresholds are a first signal, unvalidated.
LANGUAGE_MIN_WORDS = 100
LANGUAGE_MIN_STOPWORD_RATIO = 0.12
_STOPWORDS = frozenset(
    "the and of to a in for with you our is are will be as on we your that this or an by at from have has can "
    "work team about what who they their it more role experience product".split())
_TEASER_END = re.compile(r"(\.\.\.|\u2026|\[\.\.\.\]|\[\u2026\]|read more|show more|see more)\s*$", re.I)


def language_text_readable(job: dict) -> bool:
    """False for an empty, short, truncated or non-English description: no language cap is read from it."""
    text = " ".join(re.sub(r"<[^>]+>", " ", html.unescape(job.get("description") or "")).split())
    words = text.split()
    if len(words) < LANGUAGE_MIN_WORDS or _TEASER_END.search(text):
        return False
    status = f"{job.get('descriptionStatus') or ''} {job.get('descriptionSource') or ''}".lower()
    if any(mark in status for mark in ("teaser", "trunc", "partial", "snippet", "summary")):
        return False
    tokens = re.findall(r"[a-zA-Z']+", text.lower())
    return bool(tokens) and sum(t in _STOPWORDS for t in tokens) / len(tokens) >= LANGUAGE_MIN_STOPWORD_RATIO


def uncovered_required_languages(job: dict, gates: dict, requirements: list[dict] | None = None) -> list[str]:
    """The languages a required demand names that the profile list does not cover, "A or B" for an alternative group.

    Empty unless language_result fails (a confirmed mismatch) on a text that can be read; unknown never caps.
    """
    if language_result(job, gates, requirements) != FAIL or not language_text_readable(job):
        return []
    covered = covered_languages(set(_spoken(gates)))
    groups = [g for g, level in language_demands(job, requirements) if level == REQUIRED and not (g & covered)]
    return sorted(" or ".join(sorted(g)) for g in groups)


def salary_floor_result(job: dict, gates: dict) -> str:
    """Unknown without a floor; fail only when even the top of a readable range is under it."""
    floor = gates.get("minSalaryEur")
    if floor is None:
        return UNKNOWN
    below = below_minimum(parse_monthly_eur(job.get("salary")), floor)
    return FAIL if below else PASS


def role_family_result(job: dict, role_family: str | None) -> str:
    """The posting's role track against the tracks the candidate's family accepts.

    Unknown when the profile sets no family, the ad's track was not read, or
    the track is "other" or has no evidence quote: nothing is assumed in any
    of those cases. The role class is retired (2026-12-10): the track test (scorer.role_on_track) decides alone.
    """
    if not role_family:
        return UNKNOWN
    _, tracks = accepted_tracks({"roleFamily": role_family})
    on_track = role_on_track(job, tracks)  # the scorer's one answer (the track test)
    return UNKNOWN if on_track is None else PASS if on_track else FAIL


def gate_results(job: dict, candidate: dict, quotes=None, requirements: list[dict] | None = None) -> list[dict]:
    """All five gates in contract order, each {gate, result, quote}.

    `quotes` is the matcher's gates[] ({gate, quote}) or a dict by gate name;
    a gate it does not cover gets a null quote.
    """
    if isinstance(quotes, list):
        quotes = {q.get("gate"): q.get("quote") for q in quotes if isinstance(q, dict)}
    quotes = quotes or {}
    gates = candidate.get("gates") or {}
    results = {
        "work_authorization": work_authorization_result(job, gates),
        "location": location_result(job, gates),
        "language": language_result(job, gates, requirements),
        "salary_floor": salary_floor_result(job, gates),
        "role_family": role_family_result(job, candidate.get("roleFamily")),
    }
    return [{"gate": gate, "result": results[gate], "quote": quotes.get(gate)} for gate in GATES]


# The gates that need only what is stored with the ad (its text, llmFacts and
# the candidate's profile): a fail here is known before any model call.
CHEAP_GATES = ("language", "work_authorization", "location", "role_family")


def cheap_gate_report(job: dict, candidate: dict) -> tuple[list[str], str]:
    """(the CHEAP_GATES that fail for this ad, its location verdict); unknown never fails."""
    reqs = (job.get("llmFacts") or {}).get("requirements")
    results = {g["gate"]: g["result"] for g in gate_results(job, candidate, None, reqs)}
    return [g for g in CHEAP_GATES if results[g] == FAIL], results["location"]


def cheap_gate_failures(job: dict, candidate: dict) -> list[str]:
    """The CHEAP_GATES that fail for this ad, from the existing gate functions; unknown never fails."""
    return cheap_gate_report(job, candidate)[0]


def bucket_for(gates: list[dict]) -> str:
    """Any fail: blocked; else any unknown: check_first; else apply (contract 5.4)."""
    worst = max((_RANK[g["result"]] for g in gates), default=_RANK[PASS])
    return {0: "apply", 1: "check_first", 2: "blocked"}[worst]
