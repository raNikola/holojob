"""Fit approach 3 (P3): per-criterion ratings from closed lists with ad quotes; code maps them to a category.

Plan: .claude/package-runs/reports/two-stage-selection-plan-20261128.md (Amendment 2 holds the freeze). Owner decisions: docs/DECISIONS.md, "Jobs list
relevance" (2026-11-28 / 2026-11-30). The model marks facts (ratings with quotes); this module decides the category (scoring.md holds: no exception
needed for P3). P1 / P2 prompts are frozen beside it as files for the later comparison; this module has no run path for them.

Production since 2026-11-30 (owner chose P3): python/job_scoring/fit_assess.py asks with the frozen P3 prompt and stamps the category through this module's
mapping. The evaluation runner scripts/measure_fit_p3.py (P1 / P2 / P3, labelled comparison) stays, unused. This module writes no file of its own.

What is sent per ad (privacy-inventory.md, "Fit P3 test"): the ad (title, HTML-stripped description cut at 9000 characters, third-party e-mails and phones
masked) and the structured profile below. Never sent: name, e-mail, phone, links, salary, every location field, work authorization, languages, years of
experience, the CV's work-experience text and summary, education, company names of the candidate's employers, labels, applications, notes.
"""

from __future__ import annotations

import hashlib
import html
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent / "fit_p3"
FEATURE = "fit-p3-experiment"
FEATURES = {"p1": "fit-p1-experiment", "p2": "fit-p2-experiment", "p3": FEATURE}  # one ledger feature per approach: cost and flex per approach
MAX_AD_CHARS = 9000  # the reading's and Fit 3's cut (job_fingerprint.MAX_DESCRIPTION_CHARS)
PROFILE_VERSION = 1
FROZEN = ("categories.md", "mapping.md", "thresholds.json", "shared_input.txt", "prompt_p1.txt", "prompt_p2.txt", "prompt_p3.txt")
CODE_FILE = Path(__file__).resolve()
CATEGORIES = ("Excellent", "Strong", "Possible", "Weak", "Irrelevant")
COLLAPSE = {"Excellent": "Strong", "Strong": "Strong", "Possible": "Possible", "Weak": "Weak", "Irrelevant": "Weak"}
STATUSES = ("shown", "transferable", "missing", "unclear")
TRANSFER = ("direct", "transferable", "none", "unclear")
INTERESTS = ("aligned", "neutral", "conflicting", "unclear")
LEVELS = {"junior": 1, "mid": 2, "senior": 3, "lead": 4, "head": 5}
R_OF_CLASS = {"target": "core", "adjacent": "partial", "other": "different"}
INSUFFICIENT, WEAK_OVERLAP = "insufficient_information", "weak_overlap"


# ------------------------------------------------------------------ freeze
def file_hashes() -> dict[str, str]:
    """sha256 of every frozen file the runner reads, plus the mapping code itself."""
    out = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in FROZEN}
    out["fit_p3.py"] = hashlib.sha256(CODE_FILE.read_bytes()).hexdigest()
    return out


def freeze_check(manifest_path: Path | None = None) -> list[str]:
    """Names whose current hash differs from freeze.json; [] when everything matches. A missing manifest is a mismatch of everything."""
    path = manifest_path or HERE / "freeze.json"
    if not path.exists():
        return ["freeze.json missing"]
    frozen = json.loads(path.read_text(encoding="utf-8")).get("files") or {}
    now = file_hashes()
    return sorted(k for k in set(frozen) | set(now) if frozen.get(k) != now.get(k))


def thresholds() -> dict:
    return json.loads((HERE / "thresholds.json").read_text(encoding="utf-8"))


# ------------------------------------------------------------------ input
def _plain(text) -> str:
    text = re.sub(r"<[^>]+>", " ", html.unescape(str(text or "")))
    return re.sub(r"[ \t]+", " ", re.sub(r"\n{3,}", "\n\n", text)).strip()


def _lines(items) -> list[str]:
    return [_plain(i) for i in items or [] if isinstance(i, str) and _plain(i)]


def ad_text(job: dict) -> tuple[str, str, bool]:
    """(title, description, truncated): the public ad text only, contacts masked. No company, location or URL."""
    from redact import mask_ad_contacts
    description = _plain(job.get("description"))
    cut = description[:MAX_AD_CHARS]
    return _plain(job.get("title")), mask_ad_contacts(cut)[0], len(description) > MAX_AD_CHARS


def profile_lines(profile: dict, intelligence: dict, enrichment: dict | None) -> tuple[list[tuple[str, str]], dict[str, str]]:
    """([(id, text)], {boundary id: stance}): the structured profile, one citable line per id. Only the fields the owner allowed (2026-11-28 / 30)."""
    import profile_enrichment
    data = profile_enrichment.normalize(enrichment)
    employers = sorted(data["employers"], key=len, reverse=True)

    def masked(text) -> str:
        text = str(text or "")
        for name in employers:
            text = re.sub(re.escape(name), "[employer]", text, flags=re.IGNORECASE)
        return _plain(text)

    lines: list[tuple[str, str]] = []
    level = _plain((intelligence.get("candidateSummary") or {}).get("seniorityLevel"))
    if level:
        lines.append(("L1", f"LEVEL: {level}"))
    strategy = intelligence.get("roleStrategy") or {}
    for n, (label, key) in enumerate((("primary", "primaryTargetRoles"), ("also open to", "secondaryTargetRoles"), ("stretch", "stretchRoles")), 1):
        roles = _lines(strategy.get(key))
        if roles:
            lines.append((f"R{n}", f"TARGET ROLES ({label}): {', '.join(roles)}"))
    parsed = (profile.get("resume") or {}).get("parsedData") or {}
    for h, entry in enumerate([e for e in parsed.get("experienceDetail") or [] if isinstance(e, dict)], 1):
        head = " - ".join(p for p in (masked(entry.get("title")), f"{_plain(entry.get('start'))} to {_plain(entry.get('end'))}".strip(" to")) if p)
        lines.append((f"H{h}", f"WORK HISTORY: {head}"))
        for b, bullet in enumerate(_lines(entry.get("bullets")), 1):
            lines.append((f"H{h}.{b}", masked(bullet)))
    for c, entry in enumerate([e for e in intelligence.get("historyEntries") or [] if isinstance(e, dict)], 1):
        domains, caps = _lines(entry.get("domains")), _lines(entry.get("capabilities"))
        if domains or caps:
            lines.append((f"C{c}", f"CONFIRMED: {masked(entry.get('role'))}: domains {', '.join(domains) or '-'}; capabilities {', '.join(caps) or '-'}"))
    for d, entry in enumerate(data["domains"], 1):
        lines.append((f"D{d}", f"DOMAIN EXPERIENCE: {masked(entry['title'])}: {masked(entry['text'])}"))
    for e, entry in enumerate(data["history"], 1):
        lines.append((f"E{e}", f"WORK HISTORY DETAIL: {masked(entry['role'])} ({masked(entry['period'])}): {masked(entry['text'])}"))
    stances: dict[str, str] = {}
    for b, entry in enumerate(data["boundaries"], 1):
        bid = f"B{b}"
        stances[bid] = entry["stance"]
        prefix = {"none": "NO CONFIRMED EXPERIENCE", "limited": "LIMITED EXPERIENCE"}.get(entry["stance"], "EXPERIENCE")
        lines.append((bid, f"{prefix}: {masked(entry['text'])}"))
    for s, (group, items) in enumerate(sorted((intelligence.get("skillsMap") or {}).items()), 1):
        items = _lines(items)
        if items:
            lines.append((f"S{s}", f"SKILLS ({group}): {', '.join(items)}"))
    certs = _lines(parsed.get("certifications"))
    if certs:
        lines.append(("S0", f"CERTIFICATIONS: {', '.join(certs)}"))
    prefs = intelligence.get("jobFitPreferences") or {}
    for i, (label, key) in enumerate((("preferred industries", "preferredIndustries"), ("avoided industries", "avoidedIndustries"),
                                      ("preferred company types", "preferredCompanyTypes")), 1):
        values = _lines(prefs.get(key))
        if values:
            lines.append((f"I{i}", f"PROFESSIONAL INTERESTS ({label}): {', '.join(values)}"))
    return lines, stances


def build_profile(profile: dict, intelligence: dict, identity: tuple[str, list[str]], enrichment: dict | None) -> dict:
    """{"version","text","sha256","ids","stances","counts"}: redacted and leak-checked (raises on a leak: fail closed). Counts only in `counts`."""
    from redact import find_leaks, redact_cv_text
    lines, stances = profile_lines(profile, intelligence, enrichment)
    text, removed = redact_cv_text("\n".join(f"{i}: {t}" for i, t in lines), identity[0], identity[1])
    leaks = find_leaks(text, identity[0], identity[1])
    if leaks:
        raise ValueError("profile still holds " + ", ".join(leaks) + "; nothing is built")
    return {"version": PROFILE_VERSION, "text": text, "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "ids": [i for i, _ in lines], "stances": stances,
            "counts": {"lines": len(lines), "chars": len(text), "redacted": removed,
                       "sections": {p: sum(1 for i, _ in lines if re.match(p + r"\d", i)) for p in ("L", "R", "H", "C", "D", "E", "B", "S", "I")}}}


def lists() -> tuple[dict[str, str], list[dict], dict[str, str]]:
    """(roles name -> class, competencies [{id, definition}], domains id -> label): the closed lists, read from the same files Fit 3 and 1.x read."""
    from match_engine import fit3
    import domain_transfer
    return fit3.load_roles(), fit3.closed_competencies("product"), {k: v["label"] for k, v in domain_transfer.ADJACENCY["domains"].items()}


def build_prompt(which: str, profile_block: dict, job: dict, identity: tuple[str, list[str]] = ("", [])) -> str:
    """The request for prompt p1 / p2 / p3: the prompt file, then the shared input block (same for all three)."""
    from redact import redact_cv_text
    roles, comps, domains = lists()
    title, description, _ = ad_text(job)
    title, description = (redact_cv_text(t, identity[0], identity[1])[0] for t in (title, description))
    shared = (HERE / "shared_input.txt").read_text(encoding="utf-8")
    values = {"{categories}": (HERE / "categories.md").read_text(encoding="utf-8").strip(),
              "{roles}": json.dumps(list(roles), ensure_ascii=False),
              "{competencies}": "\n".join(f"{c['id']}: {c['definition']}" for c in comps),
              "{domains}": "\n".join(f"{k}: {v}" for k, v in domains.items()),
              "{profile}": profile_block["text"], "{title}": title, "{description}": description}
    for key in ("{categories}", "{roles}", "{competencies}", "{domains}", "{profile}", "{title}", "{description}"):  # ad last: no placeholder inside it is replaced
        shared = shared.replace(key, values[key])
    return (HERE / f"prompt_{which}.txt").read_text(encoding="utf-8").format(shared=shared)


def request_key(profile_block: dict, job: dict) -> str:
    title, description, _ = ad_text(job)
    raw = "|".join([json.dumps(file_hashes(), sort_keys=True), profile_block["sha256"], title, description])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


P3_SCHEMA = {"name": "fit_p3_ratings", "schema": {"type": "object", "required": [
    "function", "title", "competencies", "transfer", "interests", "ad_level", "ad_domain"]}}


def valid_reply(raw) -> bool:
    return (isinstance(raw, dict) and isinstance(raw.get("function"), dict) and isinstance(raw.get("competencies"), list)
            and all(isinstance(raw.get(k), dict) for k in ("transfer", "interests", "ad_level", "ad_domain")))


# ------------------------------------------------------------------ anchoring and mapping
def _value(raw: dict, key: str, allowed, description: str) -> tuple[str, str | None]:
    """(value, quote) of one single-valued rating; unclear unless the value is allowed and its quote is found in the ad."""
    from match_engine.normalize import quote_in
    item = raw.get(key) if isinstance(raw.get(key), dict) else {}
    value, quote = item.get("value"), str(item.get("quote") or "").strip()
    if value in allowed and value != "unclear" and quote and quote_in(quote, description):
        return value, quote
    return "unclear", None


def ratings(raw: dict, description: str, title: str, profile_block: dict, candidate_level: str | None, candidate_industries) -> dict:
    """The reply made safe by code. Returns every criterion and the counts of what anchoring dropped."""
    from match_engine import fit3
    from match_engine.fit3_industry import compare
    roles, comps, domains = lists()
    anchored = fit3.anchor(raw, description, roles, comps, title)
    cls = anchored["role"]["class"]
    statuses = {}
    raw_by_id: dict[str, dict] = {}
    for entry in raw.get("competencies") or []:
        if isinstance(entry, dict) and isinstance(entry.get("id"), str) and entry["id"] not in raw_by_id:
            raw_by_id[entry["id"]] = entry
    ids, stances = set(profile_block["ids"]), profile_block["stances"]
    dropped_evidence = 0
    for unit in anchored["competencies"]:
        entry = raw_by_id.get(unit["id"]) or {}
        status = entry.get("status") if entry.get("status") in STATUSES else "unclear"
        evidence = entry.get("evidence") if isinstance(entry.get("evidence"), str) else None
        if evidence is not None and evidence not in ids:
            evidence = None
        if evidence is not None and stances.get(evidence) == "none":
            status = "contradicted"  # code, never the model: the cited line states the absence
        elif status in ("shown", "transferable") and evidence is None:
            status, dropped_evidence = "unclear", dropped_evidence + 1
        statuses[unit["id"]] = {"mark": unit["mark"], "status": status, "evidence": evidence}
    transfer, transfer_q = _value(raw, "transfer", TRANSFER, description)
    interests, interests_q = _value(raw, "interests", INTERESTS, description)
    ad_level, level_q = _value(raw, "ad_level", tuple(LEVELS) + ("unclear",), description)
    ad_domain, domain_q = _value(raw, "ad_domain", tuple(domains), description)
    cand = LEVELS.get(str(candidate_level or "").strip().lower())
    if ad_level in LEVELS and cand:
        d = cand - LEVELS[ad_level]
        seniority = "match" if d == 0 else ("above1" if d == 1 else "above2") if d > 0 else ("below1" if d == -1 else "below2")
    else:
        seniority = "unclear"
    domain = compare({ad_domain} if ad_domain in domains else set(), candidate_industries)[0] if ad_domain in domains else "unknown"
    return {"R": R_OF_CLASS.get(cls, "unclear"), "functionQuote": anchored["role"]["quote"], "class": cls, "function": anchored["role"]["function"], "C": statuses,
            "T": transfer, "transferQuote": transfer_q, "I": interests, "interestsQuote": interests_q,
            "S": seniority, "levelQuote": level_q, "D": domain, "domainQuote": domain_q,
            "dropped": {**anchored["dropped"], "evidence": dropped_evidence}, "modelMarks": anchored["modelMarks"]}


def coverage(c: dict) -> dict:
    core = [u for u in c.values() if u["mark"] == "core"]
    n = {s: sum(1 for u in core if u["status"] == s) for s in ("shown", "transferable", "contradicted", "missing", "unclear")}
    resolved = n["shown"] + n["transferable"] + n["contradicted"]
    value = (n["shown"] + 0.5 * n["transferable"]) / resolved if resolved else None
    return {"core": len(core), "resolved": resolved, "coverage": value, **n}


def categorize(r: dict, second_opinion: str | None, t: dict | None = None) -> dict:
    """{category, collapsed, reason, rule, quotes, secondOpinion, coverage} from anchored ratings. mapping.md is the spec; first rule that matches wins.
    second_opinion: the stored Fit 3 class of the same ad (target / adjacent / other) or None when no stored class exists."""
    t = t or thresholds()
    cov = coverage(r["C"])
    reliable = cov["core"] >= 1 and cov["resolved"] >= t["reliableResolvedShare"] * cov["core"]
    v = cov["coverage"]

    def out(category, reason=None, rule=None, quotes=(), second=None):
        return {"category": category, "collapsed": COLLAPSE[category], "reason": reason, "rule": rule,
                "quotes": [q for q in quotes if q], "secondOpinion": second, "coverage": cov, "reliable": reliable}

    if r["R"] == "different":
        if second_opinion == "other":
            return out("Irrelevant", rule="R=different, second opinion other", quotes=[r["functionQuote"]], second="agrees")
        return out("Possible", INSUFFICIENT, quotes=[r["functionQuote"]], second="pending" if second_opinion is None else "disagrees")
    if r["R"] == "partial" and reliable and v is not None and v < t["weakCoveragePartial"]:
        return out("Weak", rule="W1 adjacent work, low coverage", quotes=[r["functionQuote"]])
    if r["R"] == "core" and reliable and v is not None and v < t["weakCoverageCore"]:
        return out("Weak", rule="W2 target work, core coverage under a third", quotes=[r["functionQuote"]])
    if r["T"] == "none" and r["D"] == "different":
        return out("Weak", rule="W3 no transfer and a different domain", quotes=[r["transferQuote"], r["domainQuote"]])
    # (no W4: a candidate two or more levels above the ad is Possible, owner 2026-11-30)
    if r["I"] == "conflicting":
        return out("Weak", rule="W5 conflict with professional interests", quotes=[r["interestsQuote"]])
    if (r["R"] == "core" and reliable and v >= t["excellentCoverage"] and r["T"] in ("direct", "transferable")
            and r["S"] in ("match", "above1") and r["I"] != "conflicting" and r["D"] != "different"):
        return out("Excellent", rule="E", quotes=[r["functionQuote"]])
    if (r["R"] == "core" and reliable and v >= t["strongCoverage"] and r["T"] != "none"
            and r["S"] in ("below1", "match", "above1", "unclear") and r["I"] != "conflicting"):
        return out("Strong", rule="S", quotes=[r["functionQuote"]])
    if r["R"] == "unclear" or cov["core"] == 0:
        return out("Possible", INSUFFICIENT)
    if not reliable:  # the model judged most core units as absent from the profile -> weak overlap; mostly undecidable -> insufficient
        return out("Possible", WEAK_OVERLAP if cov["missing"] > cov["unclear"] else INSUFFICIENT)
    return out("Possible", WEAK_OVERLAP)


def valid_reply_for(which: str, raw) -> bool:
    """Shape check per prompt; the content is checked by the mapping (quotes in code, never trusted)."""
    if which == "p3":
        return valid_reply(raw)
    if not isinstance(raw, dict) or not isinstance(raw.get("quotes", []), list):
        return False
    if which == "p1":
        return raw.get("category") in CATEGORIES
    score = raw.get("score")
    return which == "p2" and isinstance(score, int) and not isinstance(score, bool) and 0 <= score <= 100


def categorize_simple(which: str, raw: dict, description: str, second_opinion: str | None, t: dict | None = None) -> dict:
    """P1 / P2 by mapping.md (last paragraph): P1 names the category, P2's number maps by p2Thresholds. An Irrelevant needs the same second
    opinion as P3 (the stored Fit 3 class "other"); an Irrelevant or Weak without one quote found verbatim in the ad becomes Possible."""
    from match_engine.normalize import quote_in
    category = raw["category"] if which == "p1" else category_of_number(raw["score"], t)
    quotes = [q for q in raw.get("quotes") or [] if isinstance(q, str) and q.strip()]
    verified = [q for q in quotes if quote_in(q, description)]
    reason, second = None, None
    if category in ("Weak", "Irrelevant") and not verified:
        category, reason = "Possible", INSUFFICIENT
    elif category == "Irrelevant" and second_opinion != "other":
        category, reason, second = "Possible", INSUFFICIENT, "pending" if second_opinion is None else "disagrees"
    elif category == "Irrelevant":
        second = "agrees"
    return {"category": category, "collapsed": COLLAPSE[category], "reason": reason, "rule": None, "quotes": verified,
            "secondOpinion": second, "quotesGiven": len(quotes), "quotesVerified": len(verified)}


def category_of_number(score: int, t: dict | None = None) -> str:
    """P2's fixed thresholds (thresholds.json p2Thresholds)."""
    t = (t or thresholds())["p2Thresholds"]
    for name in ("Excellent", "Strong", "Possible", "Weak"):
        if score >= t[name]:
            return name
    return "Irrelevant"


def write_private_json(path: Path, data) -> None:
    from atomic_write import PRIVATE_FILE_MODE, make_private_dirs, write_text_atomic
    make_private_dirs(path.parent)
    write_text_atomic(path, json.dumps(data, indent=1, ensure_ascii=False), PRIVATE_FILE_MODE)
