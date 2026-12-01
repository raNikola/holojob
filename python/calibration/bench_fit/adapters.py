"""Benchmark fit prompts, verbatim (owner brief 2026-12-01). EVALUATION ONLY: nothing in python/job_scoring or the pipeline imports this.

Each candidate's prompt is READ at run time from the read-only benchmark clone (~/holojob-eval/benchmarks, never copied) at the file and lines in
SOURCES, and the extract's sha256 must equal the one frozen in freeze.json. The adapter only fills the solution's own slots with the ad text and the
canonical CV text and parses the reply with the solution's own rule (transcribed below, file and line named). No prompt text is edited.

Python sources (CareerPulse, jobapply) are read with `ast` (nothing from the clone is imported or executed); TypeScript template literals are cut
between their backticks and asserted to hold no escape or substitution other than the ones the adapter fills.
"""

from __future__ import annotations

import ast
import hashlib
import json
import math
import os
import re
from pathlib import Path

ADAPTER_VERSION = 3  # 2: candidate-location slots filled; 3: the same location line also in the shared CV text (owner 2026-12-01)
FEATURE = "bench-fit-experiment"
BENCH = Path(os.environ.get("HOLOJOB_BENCH_DIR") or Path.home() / "holojob-eval" / "benchmarks")
CANDIDATES = ("job-ops", "careerpulse", "jobsync", "jobapply")

# (file under BENCH, first line, last line), 1-based inclusive: the prompt and the code that turns the reply into the score.
SOURCES: dict[str, list[tuple[str, int, int]]] = {
    "job-ops": [
        ("job-ops/shared/src/prompt-template-definitions.ts", 108, 123),   # scoringPromptTemplate.defaultTemplate
        ("job-ops/orchestrator/src/server/services/scorer.ts", 57, 184),   # SCORING_SCHEMA + SCORING_OUTPUT_INSTRUCTIONS
        ("job-ops/orchestrator/src/server/services/scorer.ts", 329, 341),  # score validation, clamp(round)
        ("job-ops/orchestrator/src/server/services/scorer.ts", 484, 511),  # buildScoringPrompt
        ("job-ops/orchestrator/src/server/services/job-fact-patches.ts", 5, 25),  # PATCHABLE_JOB_FIELDS
        ("job-ops/orchestrator/src/server/services/llm/utils/json.ts", 3, 31),    # parseJsonContent
        ("job-ops/orchestrator/src/server/services/scorer.ts", 599, 602),  # sanitizeBasics: label, headline, summary, location
    ],
    "careerpulse": [
        ("CareerPulse/app/matcher.py", 9, 93),     # ROLE_TAXONOMY + SCORING_PROMPT
        ("CareerPulse/app/matcher.py", 150, 195),  # _format_candidate_focus + score_job
    ],
    "jobsync": [
        ("jobsync/src/lib/ai/prompts/automation-match/system.ts", 9, 35),
        ("jobsync/src/lib/ai/prompts/automation-match/user.ts", 11, 26),
        ("jobsync/src/lib/ai/prompts/dateNote.ts", 9, 14),
        ("jobsync/src/lib/scraper/automation-run/match.ts", 43, 57),
        ("jobsync/src/lib/ai/jobMatch/parse.ts", 14, 45),
    ],
    "jobapply": [
        ("jobapply/jobapply/agents/fit_scorer.py", 12, 34),
        ("jobapply/jobapply/models.py", 134, 140),
        ("jobapply/jobapply/profile.py", 180, 194),  # _render_header: the Location line of the profile text
    ],
}

# Fixed date for jobsync's buildDateNote (dateNote.ts:9-14): the pre-registration date, so the request does not change from day to day.
JOBSYNC_NOW = (2026, 12, "December")


def _read(rel: str) -> str:
    return (BENCH / rel).read_text(encoding="utf-8")


def _lines(rel: str, first: int, last: int) -> list[str]:
    return _read(rel).splitlines()[first - 1:last]


def source_hashes() -> dict[str, str]:
    """{candidate: sha256 of its SOURCES extracts}; freeze.json holds the frozen values, a run refuses on any change."""
    out = {}
    for cand, parts in SOURCES.items():
        h = hashlib.sha256()
        for rel, a, b in parts:
            h.update(f"{rel}:{a}-{b}\n".encode())
            h.update("\n".join(_lines(rel, a, b)).encode("utf-8"))
        out[cand] = h.hexdigest()
    return out


def _ts_literal(rel: str, first: int, last: int, opener: str, closer: str, read=None) -> str:
    """The body of a TS template literal: the text after `opener` on line `first` up to `closer` on line `last`. `read(rel, first, last)` gives the
    lines (default: the read-only clone; production passes the copy in python/job_scoring/jobops_prompt/)."""
    lines = (read or _lines)(rel, first, last)
    head = lines[0]
    assert opener in head, (rel, first)
    lines[0] = head[head.index(opener) + len(opener):]
    assert lines[-1].endswith(closer), (rel, last)
    lines[-1] = lines[-1][: -len(closer)]
    text = "\n".join(lines)
    assert "\\" not in text and "`" not in text, f"{rel}: escape or nested literal; extract by hand"
    return text


def _py_constant(rel: str, name: str) -> str:
    for node in ast.parse(_read(rel)).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return ast.literal_eval(node.value)
    raise KeyError(f"{rel}: {name}")


# --- job-ops ------------------------------------------------------------------------------------------------------------------------------

JOBOPS_SCHEMA_FIELDS_FILE = "job-ops/orchestrator/src/server/services/job-fact-patches.ts"


def _jobops_parts(read=None) -> tuple[str, str, list[str]]:
    read = read or _lines
    template = _ts_literal("job-ops/shared/src/prompt-template-definitions.ts", 108, 123, "defaultTemplate: `", "`.trim(),", read).strip()
    fields = re.findall(r'"(\w+)"', "\n".join(read(JOBOPS_SCHEMA_FIELDS_FILE, 6, 24)))
    instr = _ts_literal_with_subst("job-ops/orchestrator/src/server/services/scorer.ts", 159, 184, "SCORING_OUTPUT_INSTRUCTIONS = `", "`.trim();",
                                   {'${PATCHABLE_JOB_FIELDS.join(", ")}': ", ".join(fields)}, read).strip()
    return template, instr, fields


def _ts_literal_with_subst(rel, first, last, opener, closer, subst: dict[str, str], read=None) -> str:
    lines = (read or _lines)(rel, first, last)
    lines[0] = lines[0][lines[0].index(opener) + len(opener):]
    assert lines[-1].endswith(closer)
    lines[-1] = lines[-1][: -len(closer)]
    text = "\n".join(lines)
    for k, v in subst.items():
        assert text.count(k) == 1, k
        text = text.replace(k, v)
    assert "\\" not in text and "`" not in text and "${" not in text, f"{rel}: unhandled escape or substitution"
    return text


def jobops_schema(fields: list[str]) -> dict:
    """SCORING_SCHEMA (scorer.ts:57-157) as the OpenAI provider sends it (providers/openai.ts:28-33: strict true)."""
    arr = lambda n, desc=None: {"type": "array", "maxItems": n, "items": ({"type": "string", "description": desc} if desc else {"type": "string"})}  # noqa: E731
    return {"name": "job_suitability_score", "strict": True, "schema": {
        "type": "object",
        "properties": {
            "score": {"type": "integer", "minimum": 0, "maximum": 100, "description": "Suitability score from 0 to 100"},
            "reason": {"type": "string", "description": "Brief 1-2 sentence explanation of the score"},
            "jobBrief": {"type": "object", "properties": {
                "role_summary": {"type": "string", "description": "One sentence summarizing what the person would do"},
                "they_want": arr(6),
                "specifics": arr(18, "A concise highlight of at most 4 words"),
                "company_offers": arr(5),
                "practical_details": arr(8),
                "missing_or_unclear": arr(5),
                "repeated_signals": arr(5)},
                "required": ["role_summary", "they_want", "specifics", "company_offers", "practical_details", "missing_or_unclear", "repeated_signals"],
                "additionalProperties": False},
            "jobPatches": {"type": "array", "maxItems": len(fields), "items": {"type": "object", "properties": {
                "field": {"type": "string", "enum": list(fields)},
                "value": {"anyOf": [{"type": "string"}, {"type": "number"}, {"type": "boolean"}]},
                "confidence": {"type": "string", "enum": ["high", "medium", "low"]},
                "evidence": {"type": "string"}},
                "required": ["field", "value", "confidence", "evidence"], "additionalProperties": False}},
            "jobWarnings": arr(10)},
        "required": ["score", "reason", "jobBrief", "jobPatches", "jobWarnings"],
        "additionalProperties": False}}


def _js_json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def jobops_request(cv: dict, ad: dict, read=None) -> dict:
    """`read`: where the source lines come from (default the clone; production: the checked copy, jobops_fit.copied_lines)."""
    template, instr, fields = _jobops_parts(read)
    # sanitizeProfileForPrompt (scorer.ts:514-596): the canonical CV text sits in basics.summary; every section it builds is present, empty.
    basics = {"summary": cv["text"], **({"location": cv["location"]} if cv.get("location") else {})}  # basics.location: the candidate-location slot
    profile = {"basics": basics, **{k: [] for k in ("skills", "experience", "projects", "education", "languages", "awards",
                                                                     "certifications", "publications", "volunteer", "interests")}}
    tokens = {"profileJson": _js_json(profile), "jobTitle": ad["title"], "employer": ad["company"], "location": ad["location"] or "Not specified",
              "salary": "Not specified", "degreeRequired": "Not specified", "disciplines": "Not specified",
              "jobDescription": ad["description"] or "No description available",
              "scoringInstructionsText": "No additional custom scoring instructions."}  # settings.scoringInstructions default "" (settings-registry.ts:606-613)
    rendered = re.sub(r"\{\{\s*([a-zA-Z0-9]+)\s*\}\}", lambda m: str(tokens[m.group(1)]) if m.group(1) in tokens else m.group(0), template)
    # The Job object minus NON_SOURCE_JOB_FIELDS: public ad fields only (a holojob row is never passed: no scores, notes or links).
    job_json = _js_json({"title": ad["title"], "employer": ad["company"], "location": ad["location"] or None, "jobDescription": ad["description"] or None})
    return {"system": None, "user": f"{rendered}\n\nJOB DATA (JSON):\n{job_json}\n\n{instr}", "schema": jobops_schema(fields)}


def jobops_score(text: str):
    """parseJsonContent (utils/json.ts:10-31), then scorer.ts:331-341: a numeric score, clamp(round). Salary penalty off (its default)."""
    cand = re.sub(r"```", "", re.sub(r"```(?:json|JSON)?\s*", "", text)).strip()
    a, b = cand.find("{"), cand.rfind("}")
    if a != -1 and b > a:
        cand = cand[a:b + 1]
    try:
        score = json.loads(cand).get("score")
    except (ValueError, AttributeError):
        return None
    if not isinstance(score, (int, float)) or isinstance(score, bool) or math.isnan(score):
        return None
    return min(100, max(0, math.floor(score + 0.5)))  # Math.round


# --- CareerPulse -------------------------------------------------------------------------------------------------------------------------

def careerpulse_focus_text(focus: dict | None) -> str:
    """_format_candidate_focus (matcher.py:150-176), transcribed."""
    if not focus:
        return "(not provided — infer from resume)"
    lines = []
    titles = [t for t in (focus.get("job_titles") or [])[:5] if isinstance(t, str) and t]
    if titles:
        lines.append(f"Target titles: {', '.join(titles)}")
    if focus.get("seniority"):
        lines.append(f"Seniority: {focus['seniority']}")
    if focus.get("summary"):
        lines.append(f"Summary: {focus['summary']}")
    if focus.get("key_skills"):
        lines.append(f"Key skills: {', '.join(focus['key_skills'][:15])}")
    return "\n".join(lines) if lines else "(not provided — infer from resume)"


def careerpulse_request(cv: dict, ad: dict) -> dict:
    prompt = _py_constant("CareerPulse/app/matcher.py", "SCORING_PROMPT")
    taxonomy = _py_constant("CareerPulse/app/matcher.py", "ROLE_TAXONOMY")
    # score_job (matcher.py:185-195): the job text is the description alone (routers/jobs.py:95, main.py batch: job['description']).
    user = prompt.format(resume=cv["text"], candidate_focus=careerpulse_focus_text(cv["focus"]), role_taxonomy=taxonomy, job_description=ad["description"])
    return {"system": None, "user": user, "schema": None}


def careerpulse_parse(raw: str):
    """parse_json_response (ai_client.py:271-335), transcribed without the truncation repair (a cut reply is refused by the client)."""
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1] if "\n" in raw else raw[3:]
        raw = raw.rsplit("```", 1)[0].strip()
    starts = [i for i in (raw.find("{"), raw.find("[")) if i != -1]
    if not starts:
        return None
    start = min(starts)
    stack, in_string, escape, end = [], False, False, -1
    for i in range(start, len(raw)):
        ch = raw[i]
        if escape:
            escape = False
            continue
        if ch == "\\" and in_string:
            escape = True
            continue
        if ch == '"':
            in_string = not in_string
            continue
        if in_string:
            continue
        if ch in "{[":
            stack.append(ch)
        elif (ch == "}" and stack and stack[-1] == "{") or (ch == "]" and stack and stack[-1] == "["):
            stack.pop()
            if not stack:
                end = i + 1
                break
    if end == -1:
        return None
    try:
        return json.loads(raw[start:end])
    except ValueError:
        return None


def careerpulse_score(text: str):
    """The stored match_score is result.get("score", 0) as the model gave it (routers/jobs.py:98, database.insert_score); no clamp, no cap in code."""
    data = careerpulse_parse(text)
    if not isinstance(data, dict):
        return None
    score = data.get("score", 0)
    return score if isinstance(score, (int, float)) and not isinstance(score, bool) else None


# --- jobsync -----------------------------------------------------------------------------------------------------------------------------

def jobsync_date_note() -> str:
    """buildDateNote (dateNote.ts:9-14) at the fixed JOBSYNC_NOW (UTC, not January)."""
    year, month_no, month_name = JOBSYNC_NOW
    month = f"{month_name} {year}"
    this_year = month if month_no == 1 else f"January through {month}"
    return (f"Today's date is {year:04d}-{month_no:02d}-01 ({month}). Every date up to {month} — including all of {year - 1} and earlier, "
            f"and {this_year} — is in the past.")


def jobsync_request(cv: dict, ad: dict) -> dict:
    system = _ts_literal("jobsync/src/lib/ai/prompts/automation-match/system.ts", 9, 35, "AUTOMATION_JOB_MATCH_SYSTEM_PROMPT = `", "`;")
    user_lines = _lines("jobsync/src/lib/ai/prompts/automation-match/user.ts", 15, 25)
    user_lines[0] = user_lines[0][user_lines[0].index("return `") + len("return `"):]
    assert user_lines[-1].endswith("`;")
    user_lines[-1] = user_lines[-1][:-2]
    user_t = "\n".join(user_lines)
    # jobText (match.ts:43-51): no salary field is sent, so its line is the empty string; removeHtmlTags is done by ad_text.
    job_text = f"\nTitle: {ad['title']}\nCompany: {ad['company']}\nLocation: {ad['location']}\n\n\nDescription:\n{ad['description']}\n".strip()
    values = {"${buildDateNote()}": jobsync_date_note(), "${resumeText}": cv["text"], "${jobDescription}": job_text}
    assert set(re.findall(r"\$\{[^}]*\}", user_t)) == set(values) and "\\" not in user_t and "`" not in user_t
    user = re.sub(r"\$\{(buildDateNote\(\)|resumeText|jobDescription)\}", lambda m: values[m.group(0)], user_t)
    return {"system": system, "user": user, "schema": None}


JOBSYNC_SCORES_RE = re.compile(r"SCORES:\s*match=(\d+)\s+recommendation=(strong|good|partial|weak)", re.IGNORECASE)


def jobsync_score(text: str):
    """parseJobMatch (jobMatch/parse.ts:14-45) after stripThinking: matchScore = clamp(0, 100, match)."""
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    m = re.search(r"<think>", text, flags=re.IGNORECASE)
    if m:
        text = text[:m.start()]
    found = JOBSYNC_SCORES_RE.search(text)
    return max(0, min(100, int(found.group(1)))) if found else None


# --- jobapply ----------------------------------------------------------------------------------------------------------------------------

JOBAPPLY_EXPR = ["', '.join(skills) if skills else '(none)'", "job.title", "job.company", "job.location", "jd", "profile_text[:16000]"]


def _jobapply_parts() -> tuple[str, list[str]]:
    """(system text, constant pieces of the HumanMessage f-string around its six expressions), from fit_scorer.py by ast."""
    fn = next(n for n in ast.parse(_read("jobapply/jobapply/agents/fit_scorer.py")).body if isinstance(n, ast.FunctionDef) and n.name == "score_fit")
    calls = {c.func.id: c for c in ast.walk(fn) if isinstance(c, ast.Call) and isinstance(c.func, ast.Name) and c.func.id in ("SystemMessage", "HumanMessage")}
    system = ast.literal_eval(calls["SystemMessage"].keywords[0].value)
    joined = calls["HumanMessage"].keywords[0].value
    assert isinstance(joined, ast.JoinedStr)
    pieces, exprs, cur = [], [], ""
    for v in joined.values:
        if isinstance(v, ast.Constant):
            cur += v.value
        else:
            assert v.conversion == -1 and v.format_spec is None
            pieces.append(cur)
            exprs.append(ast.unparse(v.value))
            cur = ""
    pieces.append(cur)
    assert exprs == JOBAPPLY_EXPR, exprs
    return system, pieces


JOBAPPLY_SCHEMA = {  # FitScore (models.py:134-140) as a json_schema response format (langchain with_structured_output); not strict
    "name": "FitScore", "description": "Structured output from fit-scoring agent.",
    "schema": {"type": "object", "properties": {
        "score": {"type": "number", "minimum": 0.0, "maximum": 1.0},
        "rationale": {"type": "string", "default": ""},
        "missing_keywords": {"type": "array", "items": {"type": "string"}},
        "must_haves_present": {"type": "array", "items": {"type": "string"}}},
        "required": ["score"]}}


def jobapply_request(cv: dict, ad: dict) -> dict:
    system, pieces = _jobapply_parts()
    skills = cv["skills"]
    # profile_to_text (profile.py:276-296) opens with a Header section whose Location line is the candidate-location slot; its Name / Email /
    # Phone / Links lines are never sent (privacy), so the header holds the Location line alone.
    profile_text = (f"## Header\n- **Location:** {cv['location']}\n\n" if cv.get("location") else "") + cv["text"]
    values = [", ".join(skills) if skills else "(none)", ad["title"], ad["company"], ad["location"], (ad["description"] or "")[:12000], profile_text[:16000]]
    user = pieces[0] + "".join(str(v) + p for v, p in zip(values, pieces[1:]))
    return {"system": system, "user": user, "schema": JOBAPPLY_SCHEMA}


def jobapply_score(text: str):
    """FitScore validation: score a number in [0, 1] (pydantic ge/le); else invalid. invoke_structured's repair retries are not made (one call per ad)."""
    try:
        data = json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip()))
    except ValueError:
        return None
    if isinstance(data, list) and len(data) == 1:  # _try_recover: unwrap a single-element list
        data = data[0]
    score = data.get("score") if isinstance(data, dict) else None
    if not isinstance(score, (int, float)) or isinstance(score, bool) or not 0.0 <= score <= 1.0:
        return None
    return float(score)


REQUEST = {"job-ops": jobops_request, "careerpulse": careerpulse_request, "jobsync": jobsync_request, "jobapply": jobapply_request}
SCORE = {"job-ops": jobops_score, "careerpulse": careerpulse_score, "jobsync": jobsync_score, "jobapply": jobapply_score}


def prompt_hash(candidate: str, source_hash: str, cv_sha: str) -> str:
    """The 'prompt' part of the reply key: the frozen source extract, the adapter version and the CV text (the date note is fixed)."""
    return hashlib.sha256(f"{candidate}|{source_hash}|{ADAPTER_VERSION}|{cv_sha}".encode()).hexdigest()[:32]


def reply_key(candidate: str, ad_hash: str, p_hash: str, model: str) -> str:
    return hashlib.sha256(f"{candidate}|{ad_hash}|{p_hash}|{model}".encode()).hexdigest()[:32]
