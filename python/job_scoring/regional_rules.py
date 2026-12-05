"""Regional rules: where an ad's place and work mode put it for this candidate (owner brief 2026-12-02).

Pure and deterministic: no model call, nothing paid, nothing written. It only classifies; it never changes a score and never deletes an ad.
Two stages share one function:

  structured  place and work mode from the board's own fields (location, remote flag, work mode), before any description is fetched.
              An ad it excludes costs no description fetch; an ad it cannot settle without the text is `undecided`.
  text        the same ad with its description: stated relocation or visa sponsorship, an explicit refusal, a residents-only limit.

Outcomes: keep | warn (kept, with a warning) | unconfirmed | blocked | exclude | undecided (structured stage only).
Blocked is only an explicit refusal of sponsorship (the patterns every refusal uses, sponsorship_text.py). "Right to work required" with no refusal is
unconfirmed, never blocked. The candidate's willingness to relocate (profile `relocation`) is not employer support: the ad has to say it.

Region and rights come from the profile's own settings (jobFitPreferences: workAuthorization.holds, relocation); the region table, the mode
behaviours and the unknown-data behaviour are in regional_rules_defaults.json and data/config/regional-rules.json. Nothing here names a person.
Loadable by path from the discovery side (standard library, geography.py and sponsorship_text.py only, both loaded by path).
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
from pathlib import Path

_HERE = Path(__file__).resolve().parent
ROOT = _HERE.parents[1]
DEFAULTS_PATH = _HERE / "regional_rules_defaults.json"


def _sibling(name: str):
    spec = importlib.util.spec_from_file_location(f"_regional_{name}", _HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_geo = _sibling("geography")
_text = _sibling("sponsorship_text")

KEEP, WARN, UNCONFIRMED, BLOCKED, EXCLUDE, UNDECIDED = "keep", "warn", "unconfirmed", "blocked", "exclude", "undecided"
_RANK = {KEEP: 0, WARN: 1, UNCONFIRMED: 2, BLOCKED: 3, EXCLUDE: 4}  # higher = less favourable to the candidate
BEHAVIOURS = {KEEP, EXCLUDE, WARN, UNCONFIRMED, "needs_support", "remote_territory"}
MODES = ("remote", "hybrid", "onsite")
REGIONS = ("serbia", "europe", "us", "other")


def config_path() -> Path:
    override = os.environ.get("HOLOJOB_REGIONAL_RULES")
    return Path(override) if override else ROOT / "data" / "config" / "regional-rules.json"


def load_rules(path: Path | None = None) -> tuple[dict, list[str]]:
    """(rules, problems). A missing or damaged owner file falls back to the defaults; a bad key is ignored and reported."""
    rules = json.loads(DEFAULTS_PATH.read_text(encoding="utf-8"))
    problems: list[str] = []
    target = Path(path) if path else config_path()
    if not target.exists():
        return rules, problems
    try:
        owner = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(owner, dict):
            raise ValueError("not an object")
    except (OSError, ValueError) as exc:
        return rules, [f"regional rules config unreadable ({type(exc).__name__}); defaults used"]
    for key, value in owner.items():
        if key.startswith("_"):
            continue
        if key in ("enabled", "inferOnsiteFromCity", "preFetchExcludeInferred") and isinstance(value, bool):
            rules[key] = value
        elif key == "modes" and isinstance(value, dict):
            for region, row in value.items():
                if region in REGIONS and isinstance(row, dict) and all(m in MODES and b in BEHAVIOURS for m, b in row.items()):
                    rules["modes"][region] = {**rules["modes"].get(region, {}), **row}
                else:
                    problems.append(f"regional rules config: modes.{str(region)[:20]} is invalid; the default is used")
        elif key == "whenUnknown" and isinstance(value, dict):
            place = value.get("place", rules["whenUnknown"]["place"])
            modes = {**rules["whenUnknown"]["mode"], **(value.get("mode") if isinstance(value.get("mode"), dict) else {})}
            if place in BEHAVIOURS and all(r in REGIONS and b in BEHAVIOURS for r, b in modes.items()):
                rules["whenUnknown"] = {"place": place, "mode": modes}
            else:
                problems.append("regional rules config: whenUnknown is invalid; the default is used")
        elif key == "regions" and isinstance(value, dict):
            rules["regions"] = {**rules["regions"], **{k: v for k, v in value.items() if isinstance(v, dict)}}
        else:
            problems.append(f"regional rules config: {str(key)[:30]} ignored")
    return rules, problems


# --- where -----------------------------------------------------------------------------------------------------------------

_US_STATES = frozenset(
    "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split())
_STATE_PART = re.compile(r"^[A-Z]{2}(?:\s+\d{5})?$")
_NOT_A_PLACE = re.compile(r"^(?:remote|worldwide|global|anywhere|hybrid|on-?site|home|nationwide|multiple locations?|various)$", re.I)
# "Palo Alto, CA, USA": between a city and the US, two capitals are a state, not the country with the same code (CA, DE, IL, ...).
_STATE_BEFORE_US = re.compile(r",\s*(?:%s)(?:\s+\d{5})?(?=\s*,\s*(?:USA?|United States(?: of America)?)\b)" % "|".join(sorted(_US_STATES)))


# "City, XX" and nothing else. Where XX is both a US state and a country code (CA, DE, IL, MD, AL, ...) the code alone cannot say which.
_CITY_STATE = re.compile(r"^[^,;|/()]+,\s*(%s)(?:\s+\d{5})?$" % "|".join(sorted(_US_STATES)))


def job_countries(job: dict) -> list[str]:
    """The countries the board's location names, in order. "Austin, TX" gives US (a state code with no country). Else the model's jobCountry."""
    location = _STATE_BEFORE_US.sub("", job.get("location") or "")
    # LinkedIn writes a country by its name, so its "City, XX" is a US state; so is any board's when the ad was read as a US job.
    if _CITY_STATE.match(location.strip()) and (str(job.get("site") or "").lower() == "linkedin"
                                                 or str((job.get("llmFacts") or {}).get("jobCountry") or "").upper() == "US"):
        return ["US"]
    found = _geo.resolve_countries(location)
    if not found:
        parts = [p.strip() for p in re.split(r"[,;|/()]", location) if p.strip()]
        if any(_STATE_PART.match(p) and p.split()[0] in _US_STATES for p in parts[1:]):
            found = ["US"]
    if not found and (job.get("llmFacts") or {}).get("jobCountry"):
        found = [str((job.get("llmFacts") or {}).get("jobCountry")).upper()]
    return found


def has_specific_place(job: dict) -> bool:
    """True when the location names a city or a state, not only a country, a region or a word like Remote."""
    for part in (p.strip() for p in re.split(r"[,;|/()]", job.get("location") or "")):
        if not part or _NOT_A_PLACE.match(part) or _geo.country_of_name(part) or _geo.place_codes(part):
            continue
        if part.isupper() and (part in _geo.country_codes() or (_STATE_PART.match(part) and part.split()[0] in _US_STATES)):
            continue
        return True
    return False


def region_of(country: str | None, rules: dict) -> str:
    if not country:
        return "unknown"
    for name in ("serbia", "us"):
        spec = (rules.get("regions") or {}).get(name) or {}
        if country in [str(c).upper() for c in spec.get("countries") or []]:
            return name
    spec = (rules.get("regions") or {}).get("europe") or {}
    if spec.get("group") and (country in [str(c).upper() for c in spec.get("countries") or []] or _geo.covers(spec["group"], country)):
        return "europe"
    return "other"


# --- what mode ---------------------------------------------------------------------------------------------------------------

_HINT_REMOTE = re.compile(r"\b(?:remote|work\s+from\s+home|wfh|home[- ]?office|fully\s+distributed|telecommut\w+)\b", re.I)
_HINT_HYBRID = re.compile(r"\bhybrid\b", re.I)
_HINT_ONSITE = re.compile(r"\b(?:on-?\s?site|in[- ]office)\b", re.I)


def mode_of(job: dict, rules: dict, remote_fn=None, mode_fn=None) -> tuple[str, str]:
    """(mode, basis): mode remote | hybrid | onsite | unknown; basis stated | inferred | none.

    `remote_fn(job)` and `mode_fn(job)` are the scorer's own readers (dimensions.location_match.is_remote_job / job_work_mode); without them
    only the board's flag, its work mode and the words of the title and location are read. Not remote by any of those, with a city or a
    state as the place, is `onsite` by inference (inferOnsiteFromCity); a location with no place in it stays unknown."""
    stated = str(mode_fn(job) if mode_fn else job.get("workMode") or "").lower()
    hints = f"{job.get('title') or ''} {job.get('location') or ''}"
    if remote_fn is not None:
        remote = bool(remote_fn(job))
    else:
        remote = bool(job.get("isRemote")) or stated == "remote" or bool(_HINT_REMOTE.search(hints))
    if remote:
        return "remote", "stated"
    if stated in ("hybrid",) or _HINT_HYBRID.search(hints):
        return "hybrid", "stated"
    if stated in ("onsite", "on-site", "on_site", "fieldwork") or _HINT_ONSITE.search(hints):
        return "onsite", "stated"
    if rules.get("inferOnsiteFromCity", True) and has_specific_place(job):
        return "onsite", "inferred"
    return "unknown", "none"


# The ad's own sentence about this very role; it overrides an on-site mode that was only inferred from a city (text stage only).
_REMOTE_ROLE = re.compile(
    r"(?<!\bif )(?<!\bwhether )\bthis\s+(?:is\s+an?\s+(?:fully[- ]|100%\s+)?remote\s+(?:role|position|job|opportunity)\b|"
    r"(?:role|position|job)\s+is\s+(?:fully\s+|100%\s+)?remote(?![-\w/]))(?!\s*(?:or\b|and/or\b|/))", re.I)  # "remote or hybrid" and "if this role is remote" say neither


# --- what the text says --------------------------------------------------------------------------------------------------------

_SENT = re.compile(r"\n\s*\n|(?<=[.!?])\s+|\s*\*\s+|\n")
# Before a match: a negation, or a duty of the candidate ("requiring sponsorship", "candidates who need a visa") makes it no offer.
_NEG_BEFORE = re.compile(r"\b(?:no|not|n't|without|unable|cannot|never|neither|nor|requir\w*|need\w*|who\s+(?:will|would))\b[^.;]{0,30}$", re.I)
_SPONSORSHIP_YES = [re.compile(p, re.I) for p in (
    r"\bvisa\s+sponsorship\s+(?:is\s+|will\s+be\s+|can\s+be\s+)?(?:available|provided|offered|supported|possible|included)\b",
    r"\bsponsorship\s+(?:is\s+|will\s+be\s+|can\s+be\s+)?(?:available|offered|provided|possible)\b",
    r"\bwe\s+(?:can\s+|will\s+|do\s+|are\s+(?:able|happy|willing)\s+to\s+|may\s+)?(?:also\s+)?sponsor\w*\s+(?:your\s+|a\s+|the\s+)?(?:work\s+)?(?:visas?|work\s+permits?|work\s+authori[sz]ation|immigration)",
    r"\b(?:we\s+)?(?:offer|offers|provide|provides)\s+(?:\w+\s+){0,2}visa\s+(?:sponsorship|support|assistance)\b",
    r"\b(?:will|can|able\s+to|happy\s+to)\s+(?:also\s+)?(?:help|assist|support)\s+(?:you\s+)?(?:with\s+)?(?:your\s+)?(?:visa|work\s+permit|immigration|blue\s+card)",
    r"\b(?:visa|work\s+permit|blue\s+card)\s+(?:support|assistance|sponsorship)\s+(?:is\s+)?(?:available|provided|offered)\b",
    r"\bsponsor\w*\s+(?:a\s+|your\s+|the\s+)?(?:work\s+)?(?:visas?|work\s+permits?)\b",
    r"\b(?:eligible|eligibility)\s+for\s+(?:\w+\s+){0,3}(?:sponsorship|visa)",
    r"\b(?:immigration|work\s+(?:visa|permit)|h-?1b|employment)\s+(?:sponsorship|support|assistance)\b",
)]
_RELOCATION_YES = [re.compile(p, re.I) for p in (
    r"\brelocation\s+(?:support|assistance|package|bonus|allowance|budget|benefits?|help|services?|stipend|expenses|reimbursement|program)\b",
    r"\brelocation\s+(?:is\s+|will\s+be\s+|can\s+be\s+)?(?:offered|provided|supported|available|covered|possible)\b",
    r"\b(?:we\s+)?(?:offer|offers|provide|provides|cover|covers|support|supports|assist|assists|help|helps)\s+(?:\w+\s+){0,3}relocat\w+",
    r"\brelocat\w+\s+(?:assistance|support|package|help)\b",
    r"\b(?:will|can)\s+(?:also\s+)?(?:help|assist|support)\s+(?:you\s+)?(?:with\s+|in\s+)?(?:your\s+)?relocat\w+",
)]
_RELOCATION_REFUSED = re.compile(
    r"\b(?:no\s+relocation(?:\s+(?:assistance|support|package))?|relocation\s+(?:assistance\s+|support\s+)?(?:is\s+)?not\s+(?:provided|offered|available|supported)|"
    r"(?:do|does|will)\s+not\s+(?:offer|provide|cover)\s+(?:\w+\s+){0,2}relocation|local\s+candidates\s+only)\b", re.I)
_RIGHT_TO_WORK = re.compile(
    r"\b(?:(?:must|need\s+to|required\s+to|should|have\s+to)\s+(?:\w+\s+){0,4}(?:have|hold|possess|show|provide)\s+(?:\w+\s+){0,3}(?:right|authori[sz]ation|eligibility|permit)\s+to\s+work|"
    r"(?:legally\s+)?(?:authori[sz]ed|eligible|permitted|entitled)\s+to\s+work\s+in|existing\s+(?:right|authori[sz]ation)\s+to\s+work|"
    r"work\s+(?:permit|authori[sz]ation|visa)\s+(?:is\s+)?(?:required|needed))\b", re.I)
_US = r"(?:u\.?s\.?a?\.?|united\s+states(?:\s+of\s+america)?)"
_US_ONLY = [re.compile(p, re.I) for p in (
    rf"\b(?:must|need\s+to|required\s+to|have\s+to|should)\s+(?:\w+\s+){{0,3}}(?:reside|live|be\s+(?:located|based|resident|living))\s+(?:\w+\s+){{0,3}}(?:in|within)\s+(?:the\s+)?{_US}",
    rf"\b{_US}[- ](?:based\s+(?:candidates|applicants|only)|residents?\s+only|only|residency\s+required)\b",
    rf"\b(?:open|available|restricted|limited)\s+to\s+(?:\w+\s+){{0,3}}{_US}\s+(?:residents|based|candidates|applicants|citizens)\b",
    rf"\bmust\s+be\s+(?:a\s+)?{_US}\s+(?:citizen|resident|person|national)\b",
    rf"\bauthori[sz]ed\s+to\s+work\s+in\s+(?:the\s+)?{_US}\b",
    rf"\b(?:remote|work\s+from\s+home)\s+(?:within|in)\s+(?:the\s+)?{_US}\s+only\b",
)]
_OPEN_WORLD = re.compile(
    r"\b(?:worldwide|world[- ]wide|anywhere\s+in\s+the\s+world|work\s+from\s+anywhere|globally\s+distributed|"
    r"(?:any|all)\s+(?:countr|time\s*zone)\w*|international\s+candidates|candidates\s+from\s+(?:any|all|around))\b", re.I)


def _sentences(description) -> list[str]:
    plain = re.sub(r"\*+|_{2,}", " ", re.sub(r"<[^>]+>", " ", str(description or "")))
    plain = plain.replace("’", "'")
    return [s for s in (" ".join(p.split()) for p in _SENT.split(plain)) if 8 <= len(s) <= 500]


def _positive(sentence: str, patterns) -> bool:
    if _text.refuses_sponsorship(sentence):
        return False
    return any(not _NEG_BEFORE.search(sentence[:m.start()]) for p in patterns for m in p.finditer(sentence))


def text_signals(description) -> dict:
    """What the ad's own sentences state, as flags (never the sentences): sponsorship, relocation, refusals, right to work, US-only, open to the world.

    `sponsorship` and `relocation` are the employer's own offer; the ad asking the candidate to be willing to relocate is not one."""
    sentences = _sentences(description)
    return {
        "sponsorship": any(_positive(s, _SPONSORSHIP_YES) for s in sentences),
        "relocation": any(_positive(s, _RELOCATION_YES) for s in sentences),
        "sponsorshipRefused": bool(_text.refusal_sentence(description)),
        "relocationRefused": any(_RELOCATION_REFUSED.search(s) for s in sentences),
        "rightToWorkRequired": any(_RIGHT_TO_WORK.search(s) for s in sentences),
        "usOnly": any(p.search(s) for s in sentences for p in _US_ONLY),
        "openWorld": any(_OPEN_WORLD.search(s) for s in sentences),
    }


def which_patterns(description) -> list[str]:
    """Codes of the support patterns that fire on an ad (`sponsorship:2`, `relocation:0`), never its words. For measuring the detectors."""
    out: list[str] = []
    for sentence in _sentences(description):
        if _text.refuses_sponsorship(sentence):
            continue
        for kind, patterns in (("sponsorship", _SPONSORSHIP_YES), ("relocation", _RELOCATION_YES)):
            for i, pattern in enumerate(patterns):
                if any(not _NEG_BEFORE.search(sentence[:m.start()]) for m in pattern.finditer(sentence)):
                    out.append(f"{kind}:{i}")
    return out


# --- the decision ------------------------------------------------------------------------------------------------------------

def _result(outcome: str, code: str, reason: str, **extra) -> dict:
    return {"outcome": outcome, "code": code, "reason": reason, **extra}


def _holds(prefs: dict) -> list[str]:
    return [str(h.get("jurisdiction")).upper() for h in (prefs.get("workAuthorization") or {}).get("holds") or [] if isinstance(h, dict) and h.get("jurisdiction")]


def _one(country: str | None, job: dict, prefs: dict, rules: dict, mode: str, basis: str, signals: dict | None, holds: list[str]) -> dict:
    region = region_of(country, rules)
    base = {"region": region, "country": country, "mode": mode, "modeBasis": basis}
    if country and any(_geo.covers(right, country) for right in holds):
        return _result(KEEP, "work_right", f"your profile lists a right to work in {country}", **base)
    if region == "unknown":
        behaviour = rules["whenUnknown"]["place"]
        return _result(behaviour if behaviour in _RANK else KEEP, "place_unknown", "the ad names no country, so the regional rules were not applied", **base)
    if mode == "unknown":
        behaviour = rules["whenUnknown"]["mode"].get(region, KEEP)
        if behaviour in ("needs_support", "remote_territory"):
            behaviour = UNCONFIRMED
        return _result(behaviour, "mode_unknown", f"the work mode in {region} is not stated, so the regional rules could not settle it", **base)
    behaviour = rules["modes"].get(region, {}).get(mode, KEEP)
    if behaviour == KEEP:
        return _result(KEEP, "region_keep", f"{mode} roles in {region} are kept", **base)
    if behaviour == EXCLUDE:
        return _result(EXCLUDE, f"{region}_{mode}", f"{region} {mode} roles are excluded", **base)
    if behaviour in (WARN, UNCONFIRMED):
        return _result(behaviour, "region_rule", f"{mode} roles in {region}: {behaviour}", **base)
    if behaviour == "needs_support":
        if (prefs.get("relocation") or "none") == "none":
            return _result(KEEP, "relocation_off", "the profile says no relocation: the existing location rules decide", **base)
        if signals is None:
            return _result(UNDECIDED, "needs_text", "relocation or sponsorship support is read from the ad's text", needsText=True, **base)
        if signals["sponsorshipRefused"]:
            return _result(BLOCKED, "sponsorship_refused", f"{mode} in {country}: the ad refuses visa sponsorship", **base)
        if signals["sponsorship"]:
            return _result(KEEP, "support_stated", f"{mode} in {country}: the ad states visa sponsorship", support="sponsorship", **base)
        if signals["relocation"]:
            return _result(KEEP, "support_stated", f"{mode} in {country}: the ad states relocation support", support="relocation", **base)
        why = "right to work required, no support stated" if signals["rightToWorkRequired"] else "the ad states neither relocation nor visa sponsorship"
        if signals["relocationRefused"]:
            why += "; relocation assistance is declined"
        return _result(UNCONFIRMED, "support_unconfirmed", f"{mode} in {country}: {why}", **base)
    if behaviour == "remote_territory":
        if signals is None:
            facts = (job.get("llmFacts") or {}).get("remoteEligibility")
            if facts:
                codes = [str(c).upper() for c in facts]
                if codes and all(c == country for c in codes):
                    return _result(EXCLUDE, f"{region}_remote_residents", f"remote in {region}, limited to residents there", **base)
                return _result(KEEP, "territory_open", f"remote in {region}, open beyond it", **base)
            return _result(UNDECIDED, "needs_text", "the remote territory is read from the ad's text", needsText=True, **base)
        if signals["usOnly"] and not signals["openWorld"]:
            return _result(EXCLUDE, f"{region}_remote_residents", f"remote in {region}, limited to residents there", **base)
        if signals["openWorld"]:
            return _result(KEEP, "territory_open", f"remote in {region}, open beyond it", **base)
        return _result(WARN, "territory_unknown", f"remote in {region}: the ad does not say who may live where; kept with a warning", **base)
    return _result(KEEP, "region_keep", "", **base)


def classify(job: dict, prefs: dict, rules: dict | None = None, *, text: bool = False, remote_fn=None, mode_fn=None) -> dict:
    """The outcome of one ad. `text` False is the structured stage (before the description is fetched); True reads the ad's description.

    Always a dict with `outcome`. A profile with no right to work stays dormant (an assumption would cost a job): keep."""
    rules = rules or load_rules()[0]
    dormant = {"region": None, "mode": None, "modeBasis": None, "country": None, "countries": []}
    if not rules.get("enabled", True):
        return _result(KEEP, "rules_off", "regional rules are switched off", **dormant)
    holds = _holds(prefs)
    if not holds:
        return _result(KEEP, "no_work_rights", "work rights are not set in the profile, so the regional rules are dormant", **dormant)
    mode, basis = mode_of(job, rules, remote_fn, mode_fn)
    countries = job_countries(job) or [None]
    description = job.get("description") or ""
    signals = text_signals(description) if text and description.strip() else None
    if basis == "inferred" and not text and not rules.get("preFetchExcludeInferred", True):
        # Before the fetch an inferred mode is not trusted for an exclusion: the text may call the role remote.
        mode, basis = "unknown", "none"
    if basis == "inferred" and text and _REMOTE_ROLE.search(description):
        mode, basis = "remote", "stated"
    results = [_one(c, job, prefs, rules, mode, basis, signals, holds) for c in countries]
    if text and signals is None:
        # Text asked for but the ad has none: whatever needed it is Unconfirmed (never blocked, never excluded on a guess).
        results = [{**r, "outcome": UNCONFIRMED, "code": "no_text", "reason": "the ad has no text to read"} if r["outcome"] == UNDECIDED else r for r in results]
    kept = [r for r in results if r["outcome"] == KEEP]
    if kept:
        return {**kept[0], "countries": countries}
    undecided = [r for r in results if r["outcome"] == UNDECIDED]
    if undecided:
        return {**undecided[0], "countries": countries}
    chosen = min(results, key=lambda r: _RANK[r["outcome"]])
    return {**chosen, "countries": countries}
