#!/usr/bin/env python3
"""Free, read-only measurement for Eligibility & Relevance (non-English ads, contract type, unknown location, two Blocking-third-round items).

No model call, no provider, no network, no write, no copy of data: the real files are opened in place. Output: counts, shares and at most
three ad ids per group; no title, text, company, note or contact value is ever printed.

Groups (the same ads the Jobs screen shows, from the server's own list code):
  window     the Recommended window (Settings matchTarget ads, Saved and Keep excluded)
  active     the whole Active list
  saved, keep, applied   the owner's own picks (counts only, no ids)

Readers reused (nothing re-implemented where one exists):
  gates.language_text_readable      cross-check of the language heuristic
  gates.must_language_quotes + eligibility.quote_in_text   "carries a language-demand quote"
  eligibility.b2b_wording           B2B / contractor wording
  blocking.location_state, work_authorization.resolve_places, location_text.read_location   location state and its cause
  dedupe_jobs.posting_key           copies of one posting
Free heuristics (named in the report; limits there): stopword language detection, contract-type wording regexes, region and country
restriction cues, generic profile headings.

  .venv/bin/python scripts/measure_eligibility.py [--lists-json FILE] [--markdown]
  (FILE: the output of scripts/measure-eligibility-lists.js, instead of running it through scripts/node-sandbox)
"""

from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/srv/holojob/data")
for sub in ("python/job_scoring", "python/job_discovery", "python"):
    if str(ROOT / sub) not in sys.path:
        sys.path.insert(0, str(ROOT / sub))

import blocking  # noqa: E402
import eligibility  # noqa: E402
import geography  # noqa: E402
import work_authorization as wa  # noqa: E402
import dedupe_jobs  # noqa: E402
from match_engine import gates  # noqa: E402
from text_utils import normalize_text  # noqa: E402

GROUPS = ("window", "active", "saved", "keep", "applied")
BANDS = {"high": "Match 90+", "main": "Match 65-89"}  # every other band (low, unclear, blocked, not matched) is "other"
EXAMPLES = 3

# ---------------------------------------------------------------- language detection (free heuristic)
_SETS = {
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
_COUNT = Counter(w for words in _SETS.values() for w in words)
_SETS = {k: {w for w in words if _COUNT[w] == 1} for k, words in _SETS.items()}  # a token two languages share says nothing
_TOKEN = re.compile(r"[^\W\d_]+", re.UNICODE)
MIN_TOKENS = 25
MIN_RATIO = 0.10
LANG_LABEL = {"en": "English", "sr": "Serbian/Bosnian/Croatian", "de": "German", "other": "Other (fr, es, it, nl, pl)", "none": "Unclassified (short, empty or no signal)"}


def plain_text(job: dict) -> str:
    return " ".join(re.sub(r"<[^>]+>", " ", html.unescape(job.get("description") or "")).split())


def detect_language(text: str) -> str:
    tokens = _TOKEN.findall(text.lower())
    if len(tokens) < MIN_TOKENS:
        return "none"
    scores = {lang: sum(t in words for t in tokens) / len(tokens) for lang, words in _SETS.items()}
    best = max(scores, key=scores.get)
    if scores[best] < MIN_RATIO:
        return "none"
    return best if best in ("en", "sr", "de") else "other"


# ---------------------------------------------------------------- contract type (free heuristic, text only)
_CONTRACTOR = re.compile(
    r"\b(?:freelanc\w*|independent contractors?|self[- ]employed|1099|contractor (?:position|role|opportunity)|contract(?:ing)? (?:position|role)|"
    r"ugovor o delu|ugovor o djelu|honorar\w*|freiberuf\w*|werkvertrag|samostaln\w+ (?:preduzetnik|delatnost))\b")
_EMPLOYMENT = re.compile(
    r"\b(?:permanent (?:position|role|contract|employment|job)|employment (?:contract|agreement)|contract of employment|full[- ]time employment|"
    r"indefinite[- ]term|festanstellung|unbefristet\w*|arbeitsvertrag|anstellung|ugovor o radu|radni odnos\w*|w-?2 employee|salaried)\b")
CONTRACT_LABEL = {"b2b": "B2B / contractor / freelance only", "employment": "Employment only", "both": "Both", "nothing": "Nothing stated", "notext": "No usable text (under 30 words)"}


def contract_type(job: dict) -> str:
    text = plain_text(job)
    if len(text.split()) < 30:
        return "notext"
    low = text.lower()
    contractor = bool(eligibility.b2b_wording(job.get("description")) or _CONTRACTOR.search(low))
    employed = bool(_EMPLOYMENT.search(low))
    return "both" if contractor and employed else "b2b" if contractor else "employment" if employed else "nothing"


# ---------------------------------------------------------------- location cause (reuses the readers' own results)
_BARE_REMOTE = re.compile(r"^\W*(?:fully\s+|100%\s+)?(?:remote|remote work|work from home|home ?office|wfh|telecommut\w*|virtual)\W*$", re.I)
LOC_LABEL = {
    "bare_remote": 'Bare "Remote" (no place stated)',
    "region": "Region only (EMEA, Europe, EU, Worldwide, ...)",
    "country_remote": "Remote limited to a named country (does not say a hire may live in Serbia)",
    "missing": "Unreadable or missing place (not remote, no country read)",
}
_CUE = re.compile(
    r"(?:must|need to|required to|have to)\s+(?:be\s+)?(?:located|based|resid\w+|living|live)\s+(?:in|within)\b|"
    r"\b(?:located|based|resident|residing|living)\s+(?:in|within)\b|"
    r"\b(?:authori[sz]ed|eligible|permitted|right)\s+to\s+work\s+in\b|\bwork\s+permit\s+for\b|\bresidents?\s+of\b", re.I)
_COUNTRY_NAMES = None


def _country_words():
    global _COUNTRY_NAMES
    if _COUNTRY_NAMES is None:
        table = geography._table()[0]
        names = sorted({k for k in table if len(k) >= 4 or k in ("usa", "uk")}, key=len, reverse=True)
        _COUNTRY_NAMES = (re.compile(r"\b(" + "|".join(re.escape(n) for n in names) + r")\b"), table)
    return _COUNTRY_NAMES


def country_restriction(text: str, allowed: list[str]) -> tuple[bool, bool]:
    """(names a country right after a residence / work-right cue, none of the countries named is inside allowedLocations)."""
    pattern, table = _country_words()
    folded = normalize_text(text)
    found: list[str] = []
    for cue in _CUE.finditer(text):
        window = normalize_text(text[cue.end():cue.end() + 70])
        found += [table[m.group(1)] for m in pattern.finditer(window) if m.group(1) in table]
    if not found:
        return False, False
    outside = not any(geography.covers(a, c) for a in allowed if a != geography.REMOTE for c in found)
    return True, outside


def location_cause(job: dict, prefs: dict, found: dict) -> str:
    loc = found.get("location")
    place = job.get("location") or ""
    if found["restricted"]:
        return "country_remote"
    if (loc and loc.get("names_place")) or wa._REGION_WORDS.search(place):
        return "region"
    if loc:
        return "bare_remote"
    return "missing"


# ---------------------------------------------------------------- Blocking third round, trivial counts
_GENERIC_HEADING = re.compile(
    r"^\W*(?:what you(?:'|’)?ll bring|what you bring|your profile|about you|qualifications|what we(?:'|’)?re looking for|what you need|who you are)\W*$", re.I)


def has_generic_heading(job: dict) -> bool:
    text = re.sub(r"<[^>]+>", "\n", html.unescape(job.get("description") or ""))
    return any(len(line.split()) <= 6 and _GENERIC_HEADING.match(line) for line in text.splitlines() if line.strip())


# ---------------------------------------------------------------- data
def load_lists(path: str | None) -> dict:
    if path:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    done = subprocess.run([str(ROOT / "scripts" / "node-sandbox"), "node", "scripts/measure-eligibility-lists.js"], cwd=ROOT, capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit("could not build the lists (run scripts/measure-eligibility-lists.js and pass --lists-json): " + done.stderr.strip()[:300])
    return json.loads(done.stdout)


def facts_of(job: dict, prefs: dict, intelligence: dict, allowed: list[str]) -> dict:
    description = job.get("description") or ""
    llm = job.get("llmFacts") or {}
    text = plain_text(job)
    out = {"lang": detect_language(text), "unread": not llm}
    out["readable"] = gates.language_text_readable(job)
    quotes = gates.must_language_quotes(llm.get("requirements") or None)
    out["lang_quote"] = any(eligibility.quote_in_text(q, description) for found in quotes.values() for q in found)
    blockers = [b.get("kind") for b in job.get("blockedBy") or [] if isinstance(b, dict)]
    out["blocked"] = bool(blockers) or job.get("applyRecommendation") == "Blocked" or job.get("qualification") == "blocked"
    out["blocked_language"] = "language" in blockers
    out["contract"] = contract_type(job)
    out["contract_field"] = str(job.get("employmentType") or "").lower() in ("contract", "contractor", "freelance")
    found = wa.resolve_places(job, prefs)
    state = blocking.location_state(job, prefs, found)
    out["loc"] = state["state"] if state else None
    stored = (job.get("locationState") or {}).get("state")
    out["loc_differs"] = bool(state and stored and stored != state["state"])
    if out["loc"] == "unknown":
        out["loc_cause"] = location_cause(job, prefs, found)
        if out["loc_cause"] == "region":
            out["restriction"], out["restriction_outside"] = country_restriction(text, allowed)
    out["heading"] = has_generic_heading(job)
    covered = gates.covered_languages(set(gates._spoken({"languages": [str(x) for x in intelligence.get("languages") or []]})))
    out["other_language_named"] = bool(gates._languages_in(normalize_text(description)) - covered) if out["heading"] else False
    return out


class Book:
    """Counts per measure, group and category, plus up to three example ids for the window and the whole Active list."""

    def __init__(self):
        self.n = defaultdict(Counter)  # (measure, category, column) -> {group: n}
        self.ex = defaultdict(list)

    def add(self, measure: str, category: str, column: str, groups: list[str], band: str, ad_id: str):
        for group in groups:
            self.n[(measure, category, column)][group] += 1
            self.n[(measure, category, column)][f"{group}|{band}"] += 1
            if group in ("window", "active") and column == "ads" and len(self.ex[(measure, category, group)]) < EXAMPLES:
                self.ex[(measure, category, group)].append(ad_id)

    def get(self, measure, category, column, key) -> int:
        return self.n[(measure, category, column)][key]


def measure(lists: dict, jobs: dict, prefs: dict, intelligence: dict) -> tuple[Book, dict]:
    allowed = [str(a).upper() for a in prefs.get("allowedLocations") or [] if a]
    book, totals = Book(), Counter()
    active_keys: dict[str, int] = Counter()
    keyed: list[tuple[str, str | None]] = []
    for row in lists["rows"]:
        job = jobs.get(row["id"])
        if job is None:
            totals["missing_row"] += 1
            continue
        groups = [g for g, on in (("window", row.get("recommended")), ("active", row.get("active")), ("saved", row.get("protected") == "saved"),
                                  ("keep", row.get("protected") == "keep"), ("applied", row.get("protected") == "applied")) if on]
        if not groups:
            continue
        band = row.get("band") if row.get("band") in BANDS else "other"
        f = facts_of(job, prefs, intelligence, allowed)
        for g in groups:
            totals[g] += 1
            totals[f"{g}|{band}"] += 1
        add = lambda m, c, col="ads": book.add(m, c, col, groups, band, row["id"])  # noqa: E731
        # 1. language
        lang = f["lang"]
        add("language", lang)
        for col, on in (("unread", f["unread"]), ("lang_quote", f["lang_quote"]), ("blocked", f["blocked"]), ("blocked_language", f["blocked_language"])):
            if on:
                add("language", lang, col)
        if lang == "en" and not f["readable"]:
            add("language", "en", "en_but_reader_says_unreadable")
        if lang in ("sr", "de", "other") and f["readable"]:
            add("language", lang, "non_en_but_reader_says_readable")
        # 2. contract
        c = f["contract"]
        add("contract", c)
        for col, on in (("unread", f["unread"]), ("blocked", f["blocked"]), ("field_contract", f["contract_field"])):
            if on:
                add("contract", c, col)
        # 3. location
        add("location", f["loc"] or "no_setting")
        if f["loc_differs"]:
            add("location", f["loc"], "differs_from_stored")
        if f["loc"] == "unknown":
            cause = f["loc_cause"]
            add("unknown_cause", cause)
            for col, on in (("unread", f["unread"]), ("blocked", f["blocked"])):
                if on:
                    add("unknown_cause", cause, col)
            if cause == "region":
                if f["restriction"]:
                    add("unknown_cause", "region", "country_restriction")
                if f["restriction_outside"]:
                    add("unknown_cause", "region", "country_restriction_outside")
        # 4. trivial counts
        if f["heading"]:
            add("third_round", "generic_heading")
            if f["other_language_named"] and not f["blocked_language"]:
                add("third_round", "generic_heading", "names_uncovered_language")
        if "window" in groups or "active" in groups:
            keyed.append((row["id"], dedupe_jobs.posting_key(job)))
            if row.get("recommended") or row.get("active"):
                active_keys[keyed[-1][1]] += 1 if keyed[-1][1] else 0
    totals["copies_window"], totals["copies_window_extra"] = 0, 0
    window_ids = {r["id"] for r in lists["rows"] if r.get("recommended")}
    for ad_id, key in keyed:
        if ad_id in window_ids and key and active_keys[key] > 1:
            totals["copies_window"] += 1
            totals["copies_window_extra"] += active_keys[key] - 1
            if len(book.ex[("third_round", "copies", "window")]) < EXAMPLES:
                book.ex[("third_round", "copies", "window")].append(ad_id)
    totals["copy_groups_active"] = sum(1 for k, v in active_keys.items() if k and v > 1)
    return book, totals


# ---------------------------------------------------------------- output
def pct(a: int, b: int) -> str:
    return f"{100 * a / b:.1f}%" if b else "-"


def table(title: str, book: Book, totals: Counter, measure_name: str, cats: list[tuple[str, str]], cols: list[tuple[str, str]], md: bool) -> list[str]:
    out = [f"\n{'### ' if md else '== '}{title}"]
    for group in GROUPS:
        if not totals[group]:
            continue
        head = ["Category", "Ads", "Share"] + [label for _, label in cols] + [BANDS["high"], BANDS["main"], "Other bands"]
        out.append(f"\n{'**' if md else ''}{group} (n={totals[group]}){'**' if md else ''}")
        rows = []
        for cat, label in cats:
            n = book.get(measure_name, cat, "ads", group)
            if not n and cat != cats[0][0] and not any(book.get(measure_name, cat, c, group) for c, _ in cols):
                rows.append([label, "0", "-"] + ["0"] * len(cols) + ["0", "0", "0"])
                continue
            row = [label, str(n), pct(n, totals[group])] + [str(book.get(measure_name, cat, c, group)) for c, _ in cols]
            row += [str(book.get(measure_name, cat, "ads", f"{group}|{b}")) for b in ("high", "main", "other")]
            rows.append(row)
        if md:
            out += ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)] + ["| " + " | ".join(r) + " |" for r in rows]
        else:
            out += ["  " + " | ".join(head)] + ["  " + " | ".join(r) for r in rows]
    return out


def examples(book: Book, measure_name: str, cats: list[tuple[str, str]]) -> list[str]:
    out = ["\nExample ids (at most 3 per group; window and Active only)"]
    for cat, label in cats:
        for group in ("window", "active"):
            ids = book.ex.get((measure_name, cat, group))
            if ids:
                out.append(f"  {measure_name}/{cat}/{group}: {', '.join(ids)}")
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--lists-json")
    ap.add_argument("--markdown", action="store_true", help="tables as Markdown (for docs/redesign/FREE_MEASUREMENTS.md; no ids)")
    args = ap.parse_args(argv)
    lists = load_lists(args.lists_json)
    scored = json.loads((DATA / "jobs" / "scored_jobs.json").read_text(encoding="utf-8"))
    jobs = {str(j.get("jobId")): j for j in scored["jobs"]}
    intelligence = json.loads((DATA / "intelligence" / "candidate-intelligence.json").read_text(encoding="utf-8"))
    prefs = intelligence.get("jobFitPreferences") or {}
    profile = json.loads((DATA / "profile" / "candidate-profile.json").read_text(encoding="utf-8"))
    b2b_flag = ((profile.get("basicProfile") or {}).get("workAuthorization") or {}).get("b2bAvailable")
    book, totals = measure(lists, jobs, prefs, intelligence)
    md = args.markdown
    out = [f"Settings read: {lists['settings']}",
           f"Groups: " + ", ".join(f"{g} {totals[g]}" for g in GROUPS) + (f"; ads without a stored row: {totals['missing_row']}" if totals["missing_row"] else ""),
           f"Profile workAuthorization.b2bAvailable: {b2b_flag!r}; allowedLocations set: {bool(prefs.get('allowedLocations'))}; declared languages: {len(intelligence.get('languages') or [])}"]
    lang_cats = [(k, LANG_LABEL[k]) for k in ("en", "sr", "de", "other", "none")]
    out += table("1. Detected ad language", book, totals, "language", lang_cats,
                 [("unread", "Unread"), ("lang_quote", "Has language quote"), ("blocked", "Blocked (any)"), ("blocked_language", "Blocked by language")], md)
    out.append("\nCross-check against gates.language_text_readable (window / active): English but reader says unreadable "
               f"{book.get('language', 'en', 'en_but_reader_says_unreadable', 'window')} / {book.get('language', 'en', 'en_but_reader_says_unreadable', 'active')}; "
               "non-English but reader says readable " + " / ".join(str(sum(book.get("language", c, "non_en_but_reader_says_readable", g) for c in ("sr", "de", "other"))) for g in ("window", "active")))
    con_cats = [(k, CONTRACT_LABEL[k]) for k in ("b2b", "employment", "both", "nothing", "notext")]
    out += table("2. Contract type stated in the ad text", book, totals, "contract", con_cats,
                 [("unread", "Unread"), ("blocked", "Blocked (any)"), ("field_contract", "Board field says contract")], md)
    loc_cats = [("in", "Location state in"), ("outside", "Location state outside"), ("unknown", "Location state unknown"), ("no_setting", "No allowedLocations setting")]
    out += table("3a. Location state (blocking.location_state, recomputed)", book, totals, "location", loc_cats, [("differs_from_stored", "Differs from stored state")], md)
    cause_cats = [(k, LOC_LABEL[k]) for k in ("bare_remote", "region", "country_remote", "missing")]
    out += table("3b. Unknown location by cause", book, totals, "unknown_cause", cause_cats,
                 [("unread", "Unread"), ("blocked", "Blocked (any)"), ("country_restriction", "Names a country restriction (cue + country)"),
                  ("country_restriction_outside", "... none of them in allowedLocations")], md)
    out += table("4a. Generic profile headings (Blocking third round, open item)", book, totals, "third_round", [("generic_heading", "Ad has a generic profile heading")],
                 [("names_uncovered_language", "... and names a language outside the declared list, not already Blocked by language")], md)
    out.append(f"\n4b. Copies of one posting (dedupe_jobs.posting_key) among the window: {totals['copies_window']} of {totals['window']} window ads share their posting with "
               f"another Active ad ({totals['copies_window_extra']} other Active copies); copy groups in Active: {totals['copy_groups_active']}")
    if not md:
        for name, cats in (("language", lang_cats), ("contract", con_cats), ("unknown_cause", cause_cats)):
            out += examples(book, name, cats)
        out += examples(book, "third_round", [("copies", "copies")])
    print("\n".join(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
