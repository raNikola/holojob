"""Blocking facts: what makes an ad one the candidate cannot take (Step 2b, scoringVersion 1.5, no score change).

A blocked ad keeps its Fit number and stays visible; only the verdict (Apply / priority) reads this. Each blocker is a fact
the profile already expresses:

  sponsorship_refused  eligibility.py state "sponsorship_refused" (a refusing quote found in the ad, or a right to work required outside
                       the authorized countries; B2B wording keeps it unknown)
  language             the ad REQUIRES a language the profile's declared list does not cover, shown by the ad's own words: either
                       the extraction's must-have postingQuote found in the description, or a clause that says outright it is required
                       ("required" / "mandatory" / "must" / "essential" / "is a requirement"; no level needed). Anything less is
                       "unconfirmed": a flag beside the score, never Blocked (Step 2c, owner decisions 2026-12-04). A text the clause
                       reader cannot read (not English) blocks only on a verified quote that states a level.
                       A sentence saying applications without the language may not be considered requires it too (2026-12-04, second round).
                       With no declared language list the check is dormant: every required language shows as unconfirmed.
                       A language demand under a heading that says mandatory blocks without "required" (third round, `clause_demands`),
                       and a required "A and/or B and C" is (A or B) and C. A declared language is never compared by level: only presence on the list.
  location             the ad names a place outside the profile's allowedLocations, or states a geography outside them
  security_clearance   the ad REQUIRES a security clearance (security / TS-SCI / top secret / secret / public trust / NATO secret clearance)
                       or a US citizenship / "U.S. person" status (scoringVersion 1.6, owner brief 2026-11-18). Evidence is verbatim: a must-have
                       requirement whose postingQuote is found in the ad, or a sentence of the ad text; in both the sentence must say it is required (DEMAND wording), not be softened
                       (`softened`, Step 2d) and not negated ("no clearance required"). A bare mention ("Security clearance.", a benefits line)
                       is `clearance_unconfirmed`: a flag beside the score, never Blocked. The profile holds no clearance field, so no one is exempt.
  us_residence         the ad says a candidate must already live / be based in the US (not "based in the US" as a description, not "or Canada")
  state_restriction    the ad requires residence in one of the US states it lists
  right_to_work        the ad says only people with the right to work are considered, for a place where the profile holds none.
                       A right to work merely asked for stays Unconfirmed (eligibility.py). (These three: 2026-12-04, second round.)

Location is a state: "in" / "outside" / "unknown" (None when the profile sets no allowedLocations: dormant). A bare "Remote" with no
country is not country evidence: unknown, never "in", never "outside". The profile has no on-site exclusion field of its own;
allowedLocations is its only place list, so a place outside it is the only location fact used.
"""

from __future__ import annotations

import html
import re

import eligibility
import work_authorization as wa
from geography import REMOTE, covers, resolve_countries
from text_utils import normalize_text

IN, OUTSIDE, UNKNOWN = "in", "outside", "unknown"


def location_state(job: dict, prefs: dict, found: dict | None = None) -> dict | None:
    """{"state": in|outside|unknown, "reason"} against allowedLocations, or None when the profile sets none.

    `found` is the row's `resolve_places` result when the caller already has it."""
    found = found or wa.resolve_places(job, prefs)
    allowed, restricted, loc, remote = found["allowed"], found["restricted"], found["location"], found["remote"]
    if not allowed:
        return None
    countries = [a for a in allowed if a != REMOTE]
    if loc and loc["state"] == "fail":
        return {"state": OUTSIDE, "reason": loc["reason"]}
    if restricted:
        if any(covers(a, p) for a in countries for p in restricted):
            return {"state": IN, "reason": f"{found['place']} is inside the locations you will take a job in"}
        if not (remote and REMOTE in allowed):
            return {"state": OUTSIDE, "reason": f"{found['place']} is outside the locations you will take a job in"}
        return {"state": UNKNOWN, "reason": f"remote, limited to {found['place']}: the ad does not say a hire may live in your places"}
    if loc and loc["state"] == "pass":
        return {"state": IN, "reason": loc["reason"]}
    return {"state": UNKNOWN, "reason": "the ad names no country, so the location was not checked"}


UNCONFIRMED_NO_LIST = "no_declared_languages"
UNCONFIRMED_NO_QUOTE = "no_quote"  # no must-have quote and no clause saying outright it is required
UNCONFIRMED_QUOTE_NOT_IN_AD = "quote_not_in_ad"
UNCONFIRMED_SOFTENED = "softened"  # the ad's own words make the language optional (a plus, preferred ...): the must-have mark is wrong
UNCONFIRMED_NO_LEVEL = "no_level"  # a non-English quote that states no level
UNCONFIRMED_ALTERNATIVE = "english_alternative"  # the quote offers English as an alternative in a wording the requirement does not carry

# Wording that makes a demand optional (Step 2d). Checked on the quote and on the few words beside it in the same clause.
SOFTENING = re.compile(
    r"\b(?:nice[- ]to[- ]have|(?:a|an|big|strong|real|definite|major)\s+plus|preferred|preferably|advantages?|advantageous|bonus|"
    r"desirable|beneficial|helpful|ideally|optional|an\s+asset|not\s+(?:required|necessary|mandatory))\b",
    re.I,
)
# "These languages round off your profile" (English and German) makes a language optional. Languages only: the clearance rule reads SOFTENING.
ROUNDS_OFF = re.compile(
    r"\bround(?:s|ed|ing)?\s+(?:off|out)\s+(?:your|the)\s+profile\b|"
    r"\brunde(?:n|t)\s+(?:dein|ihr)\s+profil\b[^.;\n]{0,20}?\bab\b|"
    r"\bprofil\s+wird\s+abgerundet\b",
    re.I,
)
_SOFT_REACH = 40  # characters read before and after the quote
_CLAUSE_EDGE = re.compile(r"[.;\n]|\*\s")


def _plain(text) -> str:
    return re.sub(r"[ \t]+", " ", html.unescape(re.sub(r"<[^>]+>", " ", str(text or ""))).replace("’", "'"))


def softened(quote, description, pattern: re.Pattern = SOFTENING) -> str | None:
    """The softening word that makes the quoted demand optional, or None. Reads the quote and up to 40 characters either side of it,
    stopping at a sentence end, a line break or a bullet, so a "Nice to Have" heading or a "plus" on another line is not read into it.
    """
    q = _plain(quote).strip()
    hit = pattern.search(q)
    if hit:
        return hit.group(0)
    ad, pos = _plain(description), -1
    piece = re.split(r"\.{3}|…", q)[0].strip()
    if piece:
        pos = ad.lower().find(piece.lower())
    if pos < 0:
        return None
    before = ad[max(0, pos - _SOFT_REACH):pos]
    edges = list(_CLAUSE_EDGE.finditer(before))
    before = before[edges[-1].end():] if edges else before
    after = ad[pos + len(piece):pos + len(piece) + _SOFT_REACH]
    edge = _CLAUSE_EDGE.search(after)
    after = after[:edge.start()] if edge else after
    hit = pattern.search(before) or pattern.search(after)
    return hit.group(0) if hit else None


def language_softened(quote, description) -> bool:
    """True when the ad's own words make the quoted language demand optional."""
    return bool(softened(quote, description) or softened(quote, description, ROUNDS_OFF))


# The three patterns below read folded text (normalize_text: lower case, no diacritics).
# A stated level, in the languages the stored ads are written in. Without one a newly read demand stays unconfirmed.
LEVEL = re.compile(
    r"\b(?:fluen\w*|native|proficien\w*|advanced|excellent|exceptional|(?:upper[- ])?intermediate|very\s+good|business[- ]level|"
    r"professional\s+(?:working\s+)?(?:level|proficiency)|mother\s+tongue|[abc][12]|"
    r"sehr\s+gut\w*|gute[snrm]?|flie(?:ss|\u00df)\w*|verhandlungssicher\w*|hervorragend\w*|ausgezeichnet\w*|exzellent\w*|muttersprach\w*|souveran\w*|sicher\s+(?:in|auf)|"
    r"vloeiend\w*|vlot|sterke|courant\w*|couramment|aisee?|niveau\s+avance|ottim[ao]|dominio|sujuva\w*|mycket\s+god|flytende|flydende)\b")
# "A plus" outside English. SOFTENING covers the English words.
SOFTENING_OTHER = re.compile(
    r"\b(?:von\s+vorteil|wunschenswert|idealerweise|vorteilhaft|pluspunkt|souhaite\w*|un\s+atout|apprecie\w*|een\s+pre|meriterande|"
    r"meritterende|eduksi|preferibil\w*|valorable|se\s+valorara|deseable|en\s+fordel)\b")
_ENGLISH_ALTERNATIVE = re.compile(
    r"\b(?:engl\w*|anglais|inglese|ingles|engelsk\w*|englannin)\b[-\s]*\b(?:oder|ou|eller|ili)\b|\bengels\w*\s+of\b|"
    r"\b(?:oder|ou|eller|ili)\s+(?:auf\s+|in\s+)?(?:engl|anglais|ingl|engels)|\bof\s+(?:in\s+het\s+)?engels")
_EXPLICIT = re.compile(r"\b(?:required|mandatory|essential|must)\b")
_EXPLICIT_REACH = 40
# "Finnish language skills is an absolute requirement", "French and English, both written and spoken, are required": further off.
_EXPLICIT_LATER = re.compile(r"^[^()]{0,90}?\b(?:is|are)\s+(?:an?\s+)?(?:\w+\s+)?(?:required|mandatory|essential|requirement)\b")
_CONDITIONAL = re.compile(r"\b(?:where|as|if|when)\s+required\b")  # "Spanish, where required" is about postings
_NOT_DEMANDED = re.compile(r"\b(?:not|no)\s+(?:an?\s+)?(?:required|mandatory|essential|necessary|must|requirement)\b")
# "required to be based in Germany and be fluent in German", "must be a French citizen living in France with fluency in French".
_DEMANDS_FLUENCY = re.compile(r"\b(?:must|required\s+to)\b[^.;]{0,90}?\b(?:fluen\w*|proficien\w*)\s+(?:in\s+)?$")
# "business-fluent German skills in ... communication (minimum C1 level required ...)".
_LEVEL_REQUIRED = re.compile(r"^[^.;()]{0,90}?\(\s*minimum\s+[abc][12](?:\s+level)?\s+required\b")
# "advanced level of English (mandatory) and French": the word in brackets belongs to the language before it, not the one after.
_BRACKETED_BEFORE = re.compile(r"\((?:required|mandatory|essential|a\s+must)\)\s*(?:and|,|&)\s*$")


def _quote_verdict(quotes: list[str], description) -> str | None:
    """None when a verified quote may block a text the clause reader cannot read, else why it stays unconfirmed."""
    folded = [normalize_text(_plain(q)) for q in quotes]
    if any(language_softened(q, description) or softened(f, normalize_text(_plain(description)), SOFTENING_OTHER) for q, f in zip(quotes, folded)):
        return UNCONFIRMED_SOFTENED
    if any(_ENGLISH_ALTERNATIVE.search(f) for f in folded):
        return UNCONFIRMED_ALTERNATIVE
    return None if any(LEVEL.search(f) for f in folded) else UNCONFIRMED_NO_LEVEL


def _says_required(part: str, name: re.Match) -> bool:
    """True when the clause says outright that the language named at `name` is required."""
    from match_engine import gates as g

    # "Swedish security clearance", "German market": the name qualifies a subject, so nothing here asks for the language.
    follower = re.match(r"[\s-]*([a-z]+)", part[name.end():])
    if follower and follower.group(1) not in g._LANGUAGE_FOLLOWERS and not g._languages_in(follower.group(1)):
        return False
    after = part[name.end():]
    own = _EXPLICIT.search(after[:_EXPLICIT_REACH])  # "English (required), French (required)": French has its own
    if _BRACKETED_BEFORE.search(part[:name.start()]) and not own:
        return False
    near = part[max(0, name.start() - _EXPLICIT_REACH):name.end() + _EXPLICIT_REACH]
    if _NOT_DEMANDED.search(near) or _CONDITIONAL.search(near):
        return False
    return bool(_EXPLICIT.search(near) or _EXPLICIT_LATER.search(after) or _LEVEL_REQUIRED.search(after)
                or _DEMANDS_FLUENCY.search(part[:name.start()]))


def stated_demand(group: frozenset, description) -> str | None:
    """The first clause that says outright that a language of `group` is required, else None.

    No level is needed (owner decision 2026-12-04, second round). The clause is the ad's own words (folded). A clause under an
    optional heading, or one that calls the language a plus, is not a demand.
    """
    from match_engine import gates as g

    for clause, under_optional in g._clauses_marked(description):
        for part in g._split_by_marker(clause):
            if under_optional or SOFTENING.search(part) or not all(g._NAME[lang].search(part) for lang in group):
                continue
            if any(_says_required(part, name) for lang in group for name in g._NAME[lang].finditer(part)):
                return part
    return None


def _quote_softened(group: frozenset, quote, description) -> bool:
    """language_softened, read on the sentences of the quote that name the language: in "Fluent in German and English; additional
    languages are an asset" the asset is not German."""
    from match_engine import gates as g

    pieces = [p.strip() for p in re.split(r"(?<=[^\W\d])[.;]\s+|(?<=\))[.;]\s+", _plain(quote)) if p.strip()]
    named = [p for p in pieces if any(g._NAME[lang].search(normalize_text(p)) for lang in group)]
    return any(language_softened(p, description) for p in named or [quote])


# "Applications without a valid work permit and sufficient German skills may not be considered": consideration depends on the
# language, so the ad requires it (owner decision 2026-12-04, second round), whatever another line calls it. Folded text.
_CONDITIONED = re.compile(
    r"\b(?:applications?|applicants|candidates)\s+without\b([^.;]{0,120}?)\b(?:may|will|can)\s*(?:not|n't)\s+be\s+considered\b")
_SKILL_AFTER = r"(?:\s+language)?\s+(?:skills|knowledge|proficiency)\b"


def conditioned_languages(description) -> set[str]:
    """The languages the ad makes a condition of being considered at all."""
    from match_engine import gates as g

    out = set()
    for clause, _ in g._clauses_marked(description):
        for hit in _CONDITIONED.finditer(clause):
            out |= {lang for lang, name in g._NAME.items() if re.search(f"(?:{name.pattern}){_SKILL_AFTER}", hit.group(1))}
    return out


# --- the ad's own mandatory section, and mixed "A and/or B and C" lists (owner decision 2026-12-04, third round) --------------
# A heading counts as mandatory only when its own words say so. "What you bring", "Your profile", "About you" or a plain
# "Qualifications" do not (open owner question), and neither does anything below an optional heading. Folded text.
_MANDATORY_HEADING = re.compile(
    r"\b(?:required|requirements?|mandatory|must[- ]?haves?|essential|minimum|basic qualifications|anforderungen|"
    r"stellenanforderungen|voraussetzungen|functie[- ]?eisen|uslovi|requisitos|requisiti|exigences|prerequis)\b")
_OPTIONAL_HEADING = re.compile(r"\b(?:desired|desirable|not required|additional)\b")
# Read only by this rule, on top of SOFTENING (which the clearance rule shares): "French is a +", "Japanese ideal".
_SOFT_HERE = re.compile(r"\ba \+|\(\+\)|\+\s*$|\bideal\b(?!\s+candidate)|\bwelcome\b|\bhighly recommended\b|\bpreference\b")
_OR = re.compile(r"\bor\b|\boder\b|\bili\b|/")
_AND = re.compile(r"\band\b(?!\s*/)|&|\bas well as\b|\bplus\b|\bund\b")


def sections(description) -> list[tuple[str, str | None]]:
    """(raw line, the mandatory heading above it or None). Any other heading ends the mandatory section, except one that follows a
    mandatory heading with no content line between them (a sub-heading, or a short line read as one): only an optional one ends it there
    (owner decision 2026-12-05)."""
    from match_engine import gates as g

    out, mandatory, empty = [], None, False  # empty: the mandatory section has no content line yet
    for line in g._LINE_BREAK.split(html.unescape(description or "")):
        text = normalize_text(line)
        if not text:
            continue
        bare = text.strip(" *_#:")
        titled = line.strip().startswith("#") or line.strip().rstrip("*_ ").endswith(":")
        # A short unpunctuated line that names a language is content ("Fluent in French and English"), not a heading.
        if g._is_heading(line, bare) and not _CLEARANCE_LEVEL.search(bare) and (titled or _MANDATORY_HEADING.search(bare) or not g._languages_in(bare)):
            optional = g._OPTIONAL.search(bare) or SOFTENING.search(bare) or _OPTIONAL_HEADING.search(bare) or _NO_ANSWER.search(bare)
            if _MANDATORY_HEADING.search(bare) and not optional:
                mandatory, empty = " ".join(line.split()).strip(" *_#:"), True
            elif optional or not empty:
                mandatory = None
            continue
        empty = False
        out.append((line, mandatory))
    return out


def _named(part: str) -> list[tuple[int, int, str]]:
    """The languages named as languages, in order; "German market" or "French law" names a subject."""
    from match_engine import gates as g

    found = []
    for lang, name in g._NAME.items():
        for hit in name.finditer(part):
            follower = re.match(r"[\s-]*([a-z]+)", part[hit.end():])
            if follower and follower.group(1) not in g._LANGUAGE_FOLLOWERS and not g._languages_in(follower.group(1)):
                continue
            found.append((hit.start(), hit.end(), lang))
    return sorted(found)


def language_groups(part: str) -> tuple[list[frozenset], bool]:
    """(the alternative groups of one clause, whether it mixes "or" with "and").

    "or" binds its two neighbours, "and" separates them, a bare comma takes the next connector of the list:
    "Dutch and/or French and English" is (Dutch or French) and English; "Dutch, French or English" is any one of them.
    """
    from match_engine import gates as g

    part = g.without_level_or(part)
    names = _named(part)
    if not names:
        return [], False
    joins, nxt = [], "and"
    for i in range(len(names) - 2, -1, -1):
        between = part[names[i][1]:names[i + 1][0]]
        nxt = "and" if _AND.search(between) else "or" if _OR.search(between) else nxt if "," in between else "and"
        joins.insert(0, nxt)
    groups = [{names[0][2]}]
    for join, (_, _, lang) in zip(joins, names[1:]):
        if join == "or":
            groups[-1].add(lang)
        else:
            groups.append({lang})
    return [frozenset(x) for x in groups], "or" in joins and "and" in joins


def _asked(part: str) -> bool:
    """True when a language of the clause stands next to wording that asks for a command of it (a bare mention does not)."""
    from match_engine import gates as g

    for start, end, _ in _named(part):
        before, after = part[max(0, start - 40):start], part[end:end + 40]
        if _NOT_DEMANDED.search(part[max(0, start - 40):end + 40]) or _CONDITIONAL.search(part[max(0, start - 40):end + 40]):
            continue
        if (re.search(g._ASK_BEFORE_STRICT, before) or re.search(g._ASK_AFTER_STRICT, after)
                or LEVEL.search(before) or LEVEL.search(after) or re.search(r"\blanguages?\s*:", before)):
            return True
    return False


# "one other European language (e.g., French or German)": the names are examples, the demand is not for them. Read on the raw line.
_EXAMPLES = re.compile(r"\b(?:e\.\s?g\.|such as|for example|for instance)([^)\n]{0,80})", re.I)


def _optional_here(text: str) -> bool:
    from match_engine import gates as g

    return any(p.search(text) for p in (SOFTENING, SOFTENING_OTHER, ROUNDS_OFF, g._OPTIONAL, _SOFT_HERE))


def _statements_of(clause: str) -> list[str]:
    """The parts of a clause read on their own. "German is an advantage, fluent English required" is two; a language list
    ("German, Dutch, French or Polish is preferred") is one, so the optional word covers all of it."""
    from match_engine import gates as g

    if _optional_here(clause) and any(g._languages_in(piece) and len(piece.split()) <= 1 for piece in clause.split(", ")):
        return [clause]
    return g._split_by_marker(clause)


def clause_demands(description) -> list[dict]:
    """[{"group", "quote", "rule", "heading"}] for the demands read from the ad's own lines.

    mandatory_section: a language demand under a mandatory heading, with or without "required".
    mixed_list: an outright requirement of "A and/or B and C", which is more than one group.
    A clause that makes the language optional is neither. The quote is the ad's own line.
    """
    from match_engine import gates as g

    out = []
    for line, heading in sections(description):
        if any(g._languages_in(normalize_text(hit.group(1))) for hit in _EXAMPLES.finditer(line)):
            continue
        for raw in g._CLAUSE_BREAK.split(line):
            clause = normalize_text(raw)
            for part in _statements_of(clause) if clause else []:
                if _optional_here(part):
                    continue
                groups, mixed = language_groups(part)
                if heading and groups and _asked(part):
                    rule = "mandatory_section"
                elif mixed and any(_says_required(part, hit) for name in g._NAME.values() for hit in name.finditer(part)):
                    rule = "mixed_list"
                else:
                    continue
                quote = " ".join(raw.split()).strip(" *_#:-")
                out += [{"group": group, "quote": quote, "rule": rule, "heading": heading} for group in groups]
    return out


def language_state(job: dict, intelligence: dict) -> dict:
    """{"blocking": [names], "unconfirmed": [{"language", "why"}], "listDeclared": bool, "evidence": [...]} for the languages
    the ad requires. `evidence` is the ad's line behind each `clause_demands` blocker (owner decision 2026-12-04, third round).

    A required demand the declared list does not cover (close relatives count; an "A or B" group is covered by one) is blocking
    only when a must-have language requirement of the extraction names it with a postingQuote found in the ad's description
    (eligibility.quote_in_text). Otherwise unconfirmed: a demand read from the ad's clauses has no quote, an unread ad has no
    extraction, and an empty list declares nothing. A clause that says outright the language is required (`stated_demand`) blocks too. An ad whose
    text cannot be read (gates.language_text_readable) says nothing beyond the extraction's verified quotes.
    """
    from match_engine import gates as g

    declared = [str(x) for x in intelligence.get("languages") or []]
    spoken = set(g._spoken({"languages": declared}))
    out = {"blocking": [], "unconfirmed": [], "listDeclared": bool(spoken), "evidence": []}
    requirements = (job.get("llmFacts") or {}).get("requirements") or None
    covered = g.covered_languages(spoken)
    quotes = g.must_language_quotes(requirements)
    description = job.get("description") or ""
    readable = g.language_text_readable(job)
    if not readable:
        for group, found in quotes.items():
            verified = [q for q in found if eligibility.quote_in_text(q, description)]
            if not spoken or not verified or group & covered:
                continue
            name = " or ".join(sorted(group))
            why = _quote_verdict(verified, description)
            if why:
                out["unconfirmed"].append({"language": name, "why": why})
            else:
                out["blocking"].append(name)
    for group, level in g.language_demands(job, requirements) if readable else []:
        if level == g.OPTIONAL or group & covered:
            continue
        name = " or ".join(sorted(group))
        if level == g.MENTIONED:  # "German language skills are a must": the demand reader's markers miss it
            if spoken and stated_demand(group, description):
                out["blocking"].append(name)
            continue
        if not spoken:
            out["unconfirmed"].append({"language": name, "why": UNCONFIRMED_NO_LIST})
        elif any(eligibility.quote_in_text(q, description) for q in quotes.get(group, [])):
            if any(_quote_softened(group, q, description) for q in quotes[group] if eligibility.quote_in_text(q, description)):
                out["unconfirmed"].append({"language": name, "why": UNCONFIRMED_SOFTENED})
            else:
                out["blocking"].append(name)
        else:
            if stated_demand(group, description):
                out["blocking"].append(name)
                continue
            why = UNCONFIRMED_QUOTE_NOT_IN_AD if quotes.get(group) else UNCONFIRMED_NO_QUOTE
            out["unconfirmed"].append({"language": name, "why": why})
    for lang in sorted(conditioned_languages(description) - covered) if spoken else []:
        if lang not in out["blocking"]:
            out["blocking"].append(lang)
        out["unconfirmed"] = [u for u in out["unconfirmed"] if u["language"] != lang]
    # most ads name no language outside the list: their lines are not read
    candidates = spoken and readable and g._languages_in(normalize_text(description)) - covered
    for demand in clause_demands(description) if candidates else []:
        if demand["group"] & covered or not eligibility.quote_in_text(demand["quote"], description):
            continue
        name = " or ".join(sorted(demand["group"]))
        if not any(e["language"] == name for e in out["evidence"]):
            out["evidence"].append({"language": name, "quote": demand["quote"][:300], "rule": demand["rule"], "heading": demand["heading"]})
        if name not in out["blocking"]:
            out["blocking"].append(name)
        out["unconfirmed"] = [u for u in out["unconfirmed"] if u["language"] != name]
    out["blocking"].sort()
    out["unconfirmed"].sort(key=lambda u: u["language"])
    return out


# What counts as a clearance or a US-status demand. A bare "clearance" or "citizenship" is not enough: "clearance sale", "EU citizenship".
CLEARANCE = re.compile(
    r"\b(?:(?:top[- ]secret|secret|public[- ]trust|nato[- ]secret|ts/sci)(?:\s+security)?\s+clearance|security\s+clearance|ts/sci|top[- ]secret|"
    r"(?:u\.?s\.?|united\s+states)\s+(?:citizen(?:ship)?|national|person)s?|citizen(?:ship)?\s+of\s+the\s+(?:u\.?s\.?|united\s+states)|"
    r"(?:citizen|national)s?\s+of\s+the\s+(?:u\.?s\.?|united\s+states)|"
    r"clearance\s+(?:type|level)\s*:\s*(?:top[- ]secret|secret|public[- ]trust|nato[- ]secret|ts/sci))\b",
    re.I,
)
# A line that names only a clearance LEVEL ("CLEARANCE TYPE: Top Secret", "- Secret Clearance", "TS/SCI"), no US status.
_CLEARANCE_LEVEL = re.compile(
    r"\b(?:(?:top[- ]secret|secret|public[- ]trust|nato[- ]secret|ts/sci)(?:\s+security)?\s+clearance|ts/sci|top[- ]secret|"
    r"clearance\s+(?:type|level)\s*:\s*(?:top[- ]secret|secret|public[- ]trust|nato[- ]secret|ts/sci))\b",
    re.I,
)
_CLEARANCE_NEGATION = re.compile(r"\b(?:no|not|without|never|neither|nor)\b[^.;\n]{0,25}$", re.I)
_CLEARANCE_NEGATION_AFTER = re.compile(r"^[^.;\n]{0,25}\b(?:not\s+(?:required|needed|necessary)|isn't\s+required|is\s+not\s+a\s+requirement)\b", re.I)
# "We need you to confirm that you can obtain a security clearance" is not a demand here: Unconfirmed (owner decision 2026-12-05).
# The sentence must SAY the ad requires it. A bare "Security clearance." or a benefits-list line is a mention, not a demand (owner rule 2026-11-19).
DEMAND = re.compile(
    r"\b(?:requires?|required|requiring|must|mandatory|need(?:s|ed)?\s+to|essential|prerequisite|ability\s+to|able\s+to|strictly|necessary)\b",
    re.I,
)
_SENTENCES = re.compile(r"\n\s*\n|(?<=[.!?])\s+|\s*\*\s+|\n")


# _SENTENCES, but "U.S." does not end a sentence: "must hold an active U.S. Secret clearance" is one. The text is not rewritten, so quotes stay verbatim.
_CLEARANCE_SENTENCES = re.compile(r"\n\s*\n|(?<=[.!?])(?<!\bU\.S\.)(?<!\bU\. S\.)(?<!\bU\.S\.A\.)\s+|\s*\*\s+|\n")


def _mention(sentence: str, description) -> bool:
    """True when the sentence names a clearance / US status that nothing negates and the ad does not soften (a mention, not yet a demand)."""
    plain = _plain(sentence)
    for hit in CLEARANCE.finditer(plain):
        if _CLEARANCE_NEGATION.search(plain[:hit.start()]) or _CLEARANCE_NEGATION_AFTER.search(plain[hit.end():]):
            continue
        return not softened(plain, description)
    return False


# A clearance the candidate must ALREADY hold blocks, with or without a demand word (owner decision 2026-12-06): "CLEARANCE REQUIRED FOR START: Yes",
# "Active DoD Top Secret clearance". This replaces the reading of a bare "Active ... clearance" line as a mention.
_CLEARANCE_NOUN = r"(?:(?:security|secret|public[- ]trust|dod|doe|nato|sap|special\s+access\s+program)\b[^.;\n]{0,40}?\bclearance|ts/sci|top[- ]secret|(?<![a-z] )clearance)"
_EXISTING = re.compile(
    r"clearance\s+required\s+(?:for|to|at)\s+(?:the\s+)?start\s*:?\s*yes|"
    rf"\b(?:active|current|existing)\b(?:\s+(?!or\b|and\b)[\w./()&'-]+,?){{0,5}}?\s+{_CLEARANCE_NOUN}",
    re.I,
)
_NOT_A_SECURITY_CLEARANCE = re.compile(r"\b(?:customs|medical|height|ground|export|tax|site)\s+clearance", re.I)
# Not a demand about this candidate: a preference, a condition on the reader, an offer of the employer's, or "none needed".
_NOT_REQUIRED_NOW = re.compile(
    r"\b(?:desired|encouraged|welcomed?|priority|prefer\w*|sponsor\w*|if\s+(?:you|required|applicable|needed)|may\s+be\s+required|"
    r"not\s+(?:be\s+)?(?:required|needed|necessary)|no\s+active)\b",
    re.I,
)
_OBTAIN = re.compile(r"\b(?:(?:able|ability|eligible|eligibility)\s+to\s+obtain|(?:capable|capability)\s+of\s+obtaining|(?:must\s+)?obtain(?:ing)?)\b", re.I)
_OR_BEFORE = re.compile(r"\bor\s+(?:(?:have|possess|be)\s+)?(?:(?:the|an?)\s+)?$", re.I)  # "... or the ability to obtain one": either will do


def _under_optional(sentence: str, description) -> bool:
    """True when the line sits under an optional heading ("Preferred qualifications"): a clearance listed there is not asked for."""
    from match_engine import gates as g

    words = normalize_text(sentence).strip(" -*\u2022")[:60]
    marked = [optional for clause, optional in g._clauses_marked(description) if words and words in clause]
    return bool(marked) and all(marked)


def _existing(sentence: str, description) -> bool:
    """True when the sentence asks for a clearance already held, with no "or able to obtain one" beside it."""
    plain = _plain(sentence)
    obtain = _OBTAIN.search(plain)
    head = plain[:obtain.start()] if obtain else plain
    hit = _EXISTING.search(head)
    if not hit or (obtain and _OR_BEFORE.search(head)):
        return False
    if _NOT_REQUIRED_NOW.search(plain) or _NOT_A_SECURITY_CLEARANCE.search(plain) or _CLEARANCE_NEGATION.search(plain[:hit.start()]):
        return False
    return not softened(plain, description) and not _under_optional(plain, description)


# Conditional wording asks for nothing the candidate must already hold: Unconfirmed, never Blocked (owner decisions 2026-12-05 and 2026-12-06).
_CONDITIONAL_CLEARANCE = re.compile(
    r"\bmay\s+be\s+required\b|"
    r"\brequired\s+for\s+(?:all\s+positions\s+with\s+[^.;]{0,60}?\s+and\s+)?(?:certain|some)\s+(?:\w+\s+){0,2}?(?:positions?|roles?)\b|"
    r"\b(?:(?:able|ability|eligible|eligibility)\s+to\s+obtain|(?:capable|capability)\s+of\s+obtaining|"
    # "requires you to obtain a clearance" (2026-12-06, edge case decided by Code): obtaining it is the work of the first months, like "able to obtain";
    # not a clearance already held. A citizenship stated outright in the same sentence still blocks (`_US_STATUS_OUTRIGHT`).
    r"(?:requires?|required|requiring|must|need(?:s|ed)?|will\s+need)\s+(?:(?:you|candidates?|applicants?|the\s+successful\s+candidate)\s+)?(?:to\s+)?(?:be\s+able\s+to\s+)?obtain(?:ing)?)\b"
    r"(?=[^;]{0,120}?(?:clearance|ts/sci|\bsci\b|top[- ]secret|public[- ]trust|\bone\b))",
    re.I,
)
# In the same sentence this still states an unmet demand beside the conditional wording: US citizenship or status outright.
_US_STATUS_OUTRIGHT = re.compile(
    r"\b(?:must\s+be\s+(?:an?\s+)?(?:u\.?s\.?|united\s+states)\s+(?:citizen|person|national)s?|"
    r"(?:u\.?s\.?|united\s+states)\s+citizenship\s+(?:is\s+)?required(?!\s+for\b)|"
    r"(?:u\.?s\.?|united\s+states)\s+citizen(?:ship)?\s+(?:(?:and|with)\s+(?:the\s+)?(?:be\s+)?)?(?:able|ability|eligible|capable)\b|"
    r"(?:must\s+(?:have|hold)|requires?|requiring)\s+(?:an?\s+)?(?:u\.?s\.?|united\s+states)\s+citizen(?:ship)?\b|"
    r"must\s+be\s+(?:an?\s+)?(?:australian|british|canadian|uk)\s+citizens?\b)",
    re.I,
)


def _demanded(sentence: str, description) -> bool:
    """True when the sentence REQUIRES a clearance / US status: one already held, or a mention in demand wording that is not conditional."""
    plain = _plain(sentence)
    if _existing(plain, description):
        return True
    if _CONDITIONAL_CLEARANCE.search(plain) and not _US_STATUS_OUTRIGHT.search(plain):
        return False
    return _mention(sentence, description) and bool(DEMAND.search(plain))


_REQUIRED_NEXT = re.compile(r"\b(?:required|mandatory|must)\b", re.I)


def _level_line_demanded(description) -> str | None:
    """The line that names only a clearance level and stands in a mandatory-requirements section or next to "required", else None.

    Owner decision 2026-12-06 (task 2): "CLEARANCE TYPE: Top Secret" / "- Secret Clearance" block under a mandatory heading ("Requirements",
    "Minimum qualifications") or beside a line that says "required"; anywhere else they stay Unconfirmed. Conditional, softened, optional-heading and
    negated lines never block."""
    from match_engine import gates as g

    under = {raw: heading for raw, heading in sections(description)}
    lines = [(raw, under.get(raw)) for raw in g._LINE_BREAK.split(html.unescape(description or "")) if raw.strip()]  # headings stay: "Clearance required: Yes"
    for i, (raw, mandatory) in enumerate(lines):
        plain = " ".join(re.sub(r"\*+|_{2,}", " ", _plain(raw)).split())
        if not 8 <= len(plain) <= 600 or not _CLEARANCE_LEVEL.search(plain) or not _mention(plain, description):
            continue
        if _CONDITIONAL_CLEARANCE.search(plain) or _NOT_REQUIRED_NOW.search(plain) or _NOT_A_SECURITY_CLEARANCE.search(plain) \
                or _under_optional(plain, description):
            continue
        near = [" ".join(_plain(lines[j][0]).split()) for j in (i - 1, i + 1) if 0 <= j < len(lines)]
        beside = any("clearance" in n.lower() and _REQUIRED_NEXT.search(n) and not _NO_ANSWER.search(n) and not _NOT_REQUIRED_NOW.search(n) for n in near)
        if mandatory or beside:
            return plain
    return None


_NO_ANSWER = re.compile(r"\brequired[^.;\n]{0,15}:\s*no\b", re.I)


def clearance_state(job: dict) -> dict | None:
    """{"kind": "security_clearance", "quote", "basis"} when the ad requires a clearance or US status, else None.

    Reads (1) the extraction's must-have requirements: the postingQuote must be found in the ad (eligibility.quote_in_text), (2) the ad's own
    sentences, for an extraction that marked nothing. The quote is always text of the ad, so it is verbatim by construction.
    """
    description = job.get("description") or ""
    for req in (job.get("llmFacts") or {}).get("requirements") or []:
        quote = str((req or {}).get("postingQuote") or "") if isinstance(req, dict) else ""
        if (req or {}).get("importance") == "must" and quote and CLEARANCE.search(_plain(quote)) \
                and eligibility.quote_in_text(quote, description) and _demanded(quote, description):
            return {"kind": "security_clearance", "quote": quote[:300], "basis": "requirement"}
    for part in _CLEARANCE_SENTENCES.split(re.sub(r"\*+|_{2,}", " ", _plain(description))):
        sentence = " ".join(part.split())
        if 8 <= len(sentence) <= 600 and (CLEARANCE.search(sentence) or _EXISTING.search(sentence)) and _demanded(sentence, description):
            return {"kind": "security_clearance", "quote": sentence[:300], "basis": "ad_text"}
    level = _level_line_demanded(description)
    if level:
        return {"kind": "security_clearance", "quote": level[:300], "basis": "ad_text"}
    return None


def clearance_unconfirmed(job: dict) -> dict | None:
    """{"quote"} when the ad mentions a clearance / US status without saying it is required (a bare "Security clearance.", a benefits line).

    A flag beside the score, never Blocked. None when the mention is a blocker (clearance_state) or the ad has none.
    """
    if clearance_state(job):
        return None
    description = job.get("description") or ""
    for req in (job.get("llmFacts") or {}).get("requirements") or []:
        quote = str((req or {}).get("postingQuote") or "") if isinstance(req, dict) else ""
        if (req or {}).get("importance") == "must" and quote and CLEARANCE.search(_plain(quote)) \
                and eligibility.quote_in_text(quote, description) and _mention(quote, description):
            return {"quote": quote[:300]}
    for part in _CLEARANCE_SENTENCES.split(re.sub(r"\*+|_{2,}", " ", _plain(description))):
        sentence = " ".join(part.split())
        if 8 <= len(sentence) <= 600 and CLEARANCE.search(sentence) and _mention(sentence, description):
            return {"quote": sentence[:300]}
    return None


# --- the employer's residence demand (second round, decision 3) ----------------------------------------------------------------
_US = r"(?:USA?\b|(?i:united\s+states(?:\s+of\s+america)?\b))"  # "US" in capitals only: "us" is a pronoun
_IN_US = rf"(?i:(?:with)?in\s+(?:the\s+)?(?:continental\s+)?){_US}"
_MUST_BE_IN_US = (
    re.compile(
        r"(?i:\b(?:must|needs?\s+to|required\s+to|requires?\s+(?:\w+\s+){1,3}to)\s+(?:currently\s+|already\s+)?"
        r"(?:be\s+(?:currently\s+|physically\s+)?(?:located|based|residing|resident|living)|(?:reside|live)(?:\s+and\s+work)?(?:\s+in\s+and\s+work)?)\s+)"
        + _IN_US),
    re.compile(r"(?i:\bmust\s+(?:reside|live))\s+(?i:in\s+and\s+work\s+)" + _IN_US),
    re.compile(r"(?i:\brequire[sd]?\s+(?:\w+\s+){1,3}to\s+(?:reside|live)\s+in\s+and\s+work\s+in\s+(?:the\s+)?(?:continental\s+)?)" + _US),
    re.compile(r"(?<![Ff]or )\bUS[- ](?i:based\s+(?:applicants|candidates)\s+only)\b"),  # "For US based candidates only - the salary is" restricts nothing
    re.compile(r"(?i:\bnot\s+considering\s+candidates\s+who\s+are\s+unable\s+to\s+(?:work\s+and\s+)?reside\s+)" + _IN_US),
)
# A remote role limited to US residents ("This is a remote role based in the USA", "candidates located anywhere in the continental US"):
# the same demand in the ad's own wording (owner decision 2026-12-05). "Customers worldwide" and the like restrict and open nothing.
_THE_US = rf"(?i:(?:the\s+)?(?:(?:continental|contiguous)\s+)?){_US}"
_ROLE = r"(?:role|position|job|opportunity)"
_US_REMOTE = (
    re.compile(rf"(?i:\bremote\s+{_ROLE}\s+(?:that\s+is\s+)?(?:based|located)\s+(?:with)?in\s+){_THE_US}"),
    re.compile(rf"\bUS[- ](?i:based,?\s+(?:fully[- ])?remote\s+{_ROLE}\b)"),
    re.compile(rf"(?i:\b{_ROLE}\s+is\s+(?:fully\s+|100%\s+)?remote\s+(?:with)?in\s+){_THE_US}"),
    re.compile(r"(?i:\b(?:remote|candidates?|applicants?|work(?:ing)?\s+from|located|based|live|living|reside|hir(?:e|ing))\b[^.;]{0,60}?"
               r"\banywhere\s+(?:with)?in\s+)" + _THE_US),
)
# "For remote roles based in the US the salary is", "if this is a remote role": about a case, not about who may apply.
_NOT_THIS_ROLE = re.compile(r"\b(?:for|if|whether)\b[^.;]{0,40}$", re.I)
_PAY_NOTE = re.compile(r"\b(?:salary|compensation|pay\s+(?:range|scale|transparency))\b|\$\s?\d", re.I)
_SOME_ROLES = re.compile(r"\bfor\s+(?:most|some|certain|many)\s+(?:positions|roles)\b", re.I)  # a hedge about other jobs, not this one
_AND_ELSEWHERE = re.compile(r"^\s*(?:[,(]\s*)?(?:(?:and|&|\+)\s*(?:the\s+)?(?=[A-Z])|or\s+anywhere\b)")
# "... in the US or Canada": the US is not the only place allowed.
_OR_ELSEWHERE = re.compile(r"^\s*(?:,\s*)?(?:or\b|and/or\b|/)\s*(?!be\b|have\b|able\b|willing\b)", re.I)

# --- an explicit state or right-to-work restriction (second round, decision 4) -------------------------------------------------
_STATE_LIST = re.compile(
    r"\bmust\s+(?:currently\s+)?(?:reside|live|be\s+(?:located|based))\b[^.;]{0,60}?\b(?:(?:one\s+of\s+)?the\s+(?:following|listed)\s+states|"
    r"(?:one\s+of\s+)?the\s+states\s+listed)\b", re.I)
_RIGHT = (r"(?:(?:legally\s+)?(?:authori[sz]ed|eligible|permitted|entitled)\s+to\s+work|(?:legal\s+)?right\s+to\s+work|"
          r"work\s+(?:permit|authori[sz]ation))")
# "Only" or "will not be considered" makes it a restriction; a right to work merely asked for stays Unconfirmed (first round, decision 7).
_ONLY_WITH_RIGHT = (
    re.compile(rf"\bonly\s+(?:be\s+)?(?:consider(?:ing|ed)?|employ|hire|accept)\b(?!\s+visa)[^.;]{{0,80}}?\b{_RIGHT}", re.I),
    re.compile(rf"\bonly\s+(?:candidates|applicants|applications)\b[^.;]{{0,80}}?\b{_RIGHT}\b[^.;]{{0,80}}?\bconsidered\b", re.I),
    re.compile(rf"\bwithout\b[^.;]{{0,40}}?\b{_RIGHT}\b[^.;]{{0,60}}?\b(?:will|can)\s*not\s+be\s+considered\b", re.I),
)
_WORK_IN = re.compile(r"\bto\s+work\s+in\s+(?:the\s+)?([A-Z][A-Za-z]*(?:\s+[A-Z][A-Za-z]*){0,2})")


def _statements(description) -> list[str]:
    """The ad's sentences and bullets, with "U.S." kept whole (a split there would cut the demand in two)."""
    text = re.sub(r"\bU\.\s?S\.(?:\s?A\.)?", "US", re.sub(r"\*+|_{2,}|\\", " ", _plain(description)))
    return [s for s in (" ".join(p.split()) for p in _SENTENCES.split(text)) if 8 <= len(s) <= 600]


def _lives_in_us(prefs: dict) -> bool:
    return str(prefs.get("country") or "").upper() in ("US", "USA", "UNITED STATES") or any(covers(r, "US") for r in wa._holds(prefs))


def us_residence_demand(job: dict, prefs: dict) -> str | None:
    """The sentence that says a candidate must already be in the US, or None. Dormant with no right to work in the profile."""
    if not wa._holds(prefs) or _lives_in_us(prefs):
        return None
    for sentence in _statements(job.get("description")):
        if re.search(r"relocat", sentence, re.I):  # moving there is offered: not "already"
            continue
        for pattern in _MUST_BE_IN_US:
            hit = pattern.search(sentence)
            if hit and not _OR_ELSEWHERE.search(sentence[hit.end():]):
                return sentence
        if _PAY_NOTE.search(sentence) or SOFTENING.search(sentence) or _SOME_ROLES.search(sentence):
            continue
        for pattern in _US_REMOTE:
            hit = pattern.search(sentence)
            rest = sentence[hit.end():] if hit else ""
            if hit and not (_NOT_THIS_ROLE.search(sentence[:hit.start()]) or _OR_ELSEWHERE.search(rest) or _AND_ELSEWHERE.search(rest)):
                return sentence
    return None

# --- a nationality or residence the ad states outright, outside the US (owner standing rule 2026-12-06, edge cases decided by Code) -------------------
# "must be a German citizen", "UK CITIZENSHIP REQUIRED", "Sole UK Nationals only", "requiring UK residency": a clearly stated mandatory requirement the candidate
# does not meet. The profile holds right-to-work places, no citizenship, and a right to work is not proof of citizenship (owner 2026-12-06: the earlier proxy
# "a held right stands for it" was inert on every stored ad and is gone); with no right to work in the profile the rule is dormant (as `us_residence_demand`). An alternative ("German or EU citizen", "or hold the right to work"), a preference, a negation and a
# relocation offer leave the ad Unconfirmed. US status is the clearance rule's.
_NATIONS = {
    "british": "GB", "uk": "GB", "english": "GB", "scottish": "GB", "irish": "IE", "german": "DE", "french": "FR", "dutch": "NL", "norwegian": "NO",
    "swedish": "SE", "danish": "DK", "finnish": "FI", "australian": "AU", "canadian": "CA", "swiss": "CH", "italian": "IT", "spanish": "ES",
    "polish": "PL", "belgian": "BE", "austrian": "AT", "indian": "IN", "new zealand": "NZ", "singaporean": "SG", "japanese": "JP", "eu": "EU",
    "european union": "EU",
}
_PLACES = {
    "uk": "GB", "u.k.": "GB", "united kingdom": "GB", "britain": "GB", "great britain": "GB", "england": "GB", "scotland": "GB", "ireland": "IE", "germany": "DE",
    "france": "FR", "netherlands": "NL", "norway": "NO", "sweden": "SE", "denmark": "DK", "finland": "FI", "australia": "AU", "canada": "CA",
    "switzerland": "CH", "italy": "IT", "spain": "ES", "poland": "PL", "belgium": "BE", "austria": "AT", "india": "IN", "new zealand": "NZ",
    "singapore": "SG", "japan": "JP", "the eu": "EU", "eu": "EU", "european union": "EU",
}
_NAT = "(?P<nat>" + "|".join(sorted(map(re.escape, _NATIONS), key=len, reverse=True)) + ")"
_PLACE = "(?P<place>" + "|".join(sorted(map(re.escape, _PLACES), key=len, reverse=True)) + ")"
_NATIONALITY_DEMAND = (
    re.compile(rf"\b(?:must|has\s+to|have\s+to|needs?\s+to|required\s+to|will\s+need\s+to)\s+(?:also\s+)?(?:be|hold|have)\s+(?:an?\s+|the\s+)?(?:sole\s+)?"
               rf"{_NAT}\s+(?:citizens?|nationals?|citizenship|nationality)\b", re.I),
    re.compile(rf"\b{_NAT}\s+(?:citizenship|nationality)\s*(?:is\s+|:\s*|[\u2013\u2014-]\s*)?(?:required|mandatory)\b(?!\s*(?:for\s+this\s+\w+\s*)?:\s*no\b)", re.I),
    re.compile(rf"\b(?:sole\s+)?{_NAT}\s+nationals?\s+only\b", re.I),
    re.compile(rf"\b(?:requires?|requiring)\s+(?:you|candidates?|applicants?)\s+to\s+be\s+(?:an?\s+)?(?:sole\s+)?{_NAT}\s+(?:citizens?|nationals?)\b", re.I),
)
_NATIONALITY_LINE = re.compile(rf"^\W*(?:be|you\s+are|you\s+hold)\s+(?:an?\s+)?(?:sole\s+)?{_NAT}\s+(?:citizens?|nationals?)\b", re.I)  # a bullet under a mandatory heading
_RESIDENCE_DEMAND = (
    re.compile(rf"\b(?:requir\w+|must\s+(?:have|hold|be)|needs?)\b[^.;]{{0,40}}?\b{_PLACE}\s+residen(?:cy|t)s?\b", re.I),
    re.compile(rf"\b{_PLACE}\s+residency\s+(?:is\s+)?(?:required|mandatory)\b", re.I),
    re.compile(rf"\bmust\s+(?:currently\s+|already\s+)?(?:be\s+(?:a\s+)?resident|reside|live)\s+(?:in|within)\s+(?:the\s+)?{_PLACE}\b", re.I),
)
_MOVE_OK = re.compile(r"relocat|\b(?:from|by|at|upon|after)\s+(?:the\s+)?(?:start|joining|starting|commenc\w+)", re.I)
_ALTERNATIVE = re.compile(r"^[^.;]{0,50}\b(?:or|and/or)\b", re.I)


def nationality_demand(job: dict, prefs: dict) -> str | None:
    """The sentence that says a candidate must hold a non-US citizenship or residence the profile has no right for, else None."""
    if not wa._holds(prefs):
        return None
    description = job.get("description")
    lines = [line for line, heading in sections(description) if heading]
    for sentence in _statements(description):
        if _PAY_NOTE.search(sentence) or SOFTENING.search(sentence) or _NOT_REQUIRED_NOW.search(sentence):
            continue
        for pattern in (*_NATIONALITY_DEMAND, *_RESIDENCE_DEMAND):
            hit = pattern.search(sentence)
            if not hit or _ALTERNATIVE.search(sentence[hit.end():]):
                continue
            if re.search(r"residen|resid|live", hit.group(0), re.I) and _MOVE_OK.search(sentence):  # moving there is offered or timed from the start: not "already"
                continue
            return sentence
    for line in lines:
        text = " ".join(_plain(line).split())
        hit = _NATIONALITY_LINE.search(re.sub(r"\*+|_{2,}", " ", text))
        if hit and not (SOFTENING.search(text) or _ALTERNATIVE.search(text[hit.end():])):
            return text
    return None


def work_restriction(job: dict, prefs: dict, found: dict | None = None) -> tuple[str, str] | None:
    """(kind, sentence) for an explicit state or right-to-work restriction the candidate does not meet, else None.

    The country of a right-to-work restriction is the one the sentence names, else the job's own; with neither it is not judged.
    A candidate who can work B2B keeps an ad that accepts B2B unblocked, as for a sponsorship refusal (eligibility.py).
    """
    holds = wa._holds(prefs)
    if not holds:
        return None
    description = job.get("description")
    for sentence in _statements(description):
        if _STATE_LIST.search(sentence) and not _lives_in_us(prefs):
            return "state_restriction", sentence
        if any(p.search(sentence) for p in _ONLY_WITH_RIGHT):
            named = _WORK_IN.search(sentence)
            places = resolve_countries(named.group(1)) if named else []
            places = places or (found or wa.resolve_places(job, prefs))["restricted"]
            if not places or any(covers(right, p) for right in holds for p in places):
                continue
            if (prefs.get("workAuthorization") or {}).get("b2bAvailable") and eligibility.b2b_wording(description):
                continue
            return "right_to_work", sentence
    return None


def restrictions(job: dict, prefs: dict, found: dict | None = None) -> list[dict]:
    """The blocking facts of second-round decisions 3 and 4 (owner, 2026-12-04) as [{"kind", "text"}]."""
    out = []
    residence = us_residence_demand(job, prefs)
    if residence:
        out.append({"kind": "us_residence", "text": f"the employer requires a candidate already in the US: \"{residence[:300]}\""})
    nationality = nationality_demand(job, prefs)
    if nationality:
        out.append({"kind": "nationality", "text": f"the ad requires a citizenship or residence you do not hold: \"{nationality[:300]}\""})
    restricted = work_restriction(job, prefs, found)
    if restricted:
        out.append({"kind": restricted[0], "text": f"the ad restricts who may apply and you do not meet it: \"{restricted[1][:300]}\""})
    return out


def blockers(eligible: dict | None, language_names: list[str], location: dict | None, clearance: dict | None = None,
             regional: dict | None = None, restricted: list[dict] | None = None) -> list[dict]:
    """The blocking facts of one ad as [{"kind", "text"}]; [] when none. `regional` is the regional rules' blocker (an exclusion, or an explicit
    refusal of sponsorship outside the profile's work rights, regional_scoring.blocker); a refusal eligibility already reports is not repeated."""
    out = []
    if eligible and eligible["state"] == eligibility.REFUSED:
        out.append({"kind": "sponsorship_refused", "text": eligible["reason"]})
    if language_names:
        out.append({"kind": "language", "text": f"the ad requires {' and '.join(language_names)}, which your profile does not list"})
    if location and location["state"] == OUTSIDE:
        out.append({"kind": "location", "text": location["reason"]})
    if clearance:
        out.append({"kind": "security_clearance", "text": f"the ad requires a security clearance or US status: \"{clearance['quote']}\""})
    if regional and not (regional["kind"] == "region_sponsorship_refused" and any(b["kind"] == "sponsorship_refused" for b in out)):
        out.append(regional)
    return out + list(restricted or [])
