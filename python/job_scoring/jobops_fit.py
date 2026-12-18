#!/usr/bin/env python3
"""The job-ops fit score (owner decision 2026-12-01): job-ops replaces P3 as the basis of the Jobs list's order. Per ad, ONE call with job-ops' original
scoring prompt, unchanged (a verbatim copy in jobops_prompt/, checked against the frozen hash on every paid run; PROVENANCE.md), on the stored ad text
(no re-reading) and the CV summary with the location line, the same input as the benchmark run (python/calibration/bench_fit/inputs.py). The score is
job-ops' own (clamp(round(score))); the model's number orders the list (owner-decided exception to "the model marks facts", scoring.md). Chosen by the
pre-registered benchmark: AUC 0.953 vs P3 coverage 0.700 on 64 owner labels (python/calibration/bench_fit/PREREG.md).

    python python/job_scoring/jobops_fit.py --active-json ACTIVE.json                     # estimate: counts, tokens, USD; sends nothing
    python python/job_scoring/jobops_fit.py --active-json ACTIVE.json --confirm           # the paid run; limits from Settings (runLimitUsd, runLimitAds)
    python python/job_scoring/jobops_fit.py --import-bench FILE [--apply]                 # reuse the paid benchmark replies whose key matches exactly; no call
    python python/job_scoring/jobops_fit.py --rescrape --confirm --scored VIEW ...         # the Re-scrape step (python/run_rescrape.py runs it; see below)

Re-scrape step (owner decision 2026-12-01: job-ops is the single scoring path): `--rescrape` changes only WHICH ads are asked and where the limits come from. Only ads
with no stored answer at all (under their jobId) are asked: this run's new ads (`--group new`, first seen after `--run-start`), then older ads of the Active list
(`--group backlog`, `--active-json`). An ad whose text changed keeps its old score and shows "Stale"; it is never re-paid here. The limits are what the orchestrator
passes from the shared run budget (`--max-usd`, `--max-ads`, `--counted-ids`); a limit is a stop point and the ads left are reported as waiting. The step writes no
Activity record of its own (the Re-scrape record carries it). The prompt, its hash and the CV text are the same as for an owner run.

Which ads: the scored list's open ads (in the Active list when --active-json is given), with ad text, not Blocked, without a CURRENT answer. Current = an
answer stored under the same key: ad text hash + prompt hash (frozen job-ops source and adapter version, and the CV-text hash) + model. A profile, CV,
prompt or model change makes the answer stale: it is still stamped (marked stale) and asked again by the next run.

Limits are stop points (standing rule 1): --max-usd / --max-ads, else Settings runLimitUsd / runLimitAds. Off until Settings allowJobopsFit is on (it sends
candidate data). Tier: Settings fitServiceTier, with fitStandardReask a call flex cannot serve is asked once more at standard inside the same limit. 3
failures in a row, the AI gate, the daily or monthly budget, a missing or changed prompt copy stop the step; it says how many ads wait.

What is sent (privacy-inventory.md, "job-ops fit score"): the ad (title, company, location, description; redacted) and the CV summary with the location
line; never name, contacts, links, notes, scores. Every outgoing prompt is scanned (fail closed); an ad whose raw text holds the owner's identifier is
refused. Raw replies: data/cache/jobops-fit.json (600, last 3 copies). Scoring stamps from the store (`stamp_quietly`), never calls a model.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import signal
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DATA_DIR = Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data")  # tests point it at a temp folder
for sub in ("cv_analysis", "llm", "job_scoring", "job_discovery"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

FEATURE = "jobops-fit"
STORE_NAME = "jobops-fit.json"
FILE_MODE = 0o600
KEEP_BACKUPS = 3
CONSECUTIVE_FAILURES_STOP = 3
CANDIDATE = "job-ops"
# The production prompt identity, pinned (owner 2026-12-01: the prompt and input of the benchmark run). A later benchmark adapter change does not move it;
# the paid run refuses when the repo's copy (jobops_prompt/) no longer has this hash.
SOURCE_HASH = "50d718803986dc1bc58e7379ffd74dcf6632119a2b5eba87f4cafe6e6ae5600a"
ADAPTER_VERSION = 3
FIELDS = ("jobopsScore", "jobopsReason", "jobopsCurrent", "jobopsAt")
STOP_JOBOPS_NOT_ALLOWED = "jobops_not_allowed"  # = run_budget.STOP_JOBOPS_NOT_ALLOWED
WRITE_RECORD = True  # False in a Re-scrape step: the orchestrator's own record carries the step
CANCELLED = threading.Event()  # set by SIGTERM in a Re-scrape step: no new call starts, and the answers already paid for are still stored


# --- keys and store ----------------------------------------------------------------------------------------------------------------------------------
def store_path() -> Path:
    """Beside fit-assessments.json and the engine cache."""
    from match_engine import shadow
    return shadow.CACHE_PATH.with_name(STORE_NAME)


def prompt_hash(cv_sha: str) -> str:
    """The benchmark's prompt hash (bench_fit.adapters.prompt_hash) at the pinned source hash and adapter version."""
    return hashlib.sha256(f"{CANDIDATE}|{SOURCE_HASH}|{ADAPTER_VERSION}|{cv_sha}".encode()).hexdigest()[:32]


def answer_key(ad_hash: str, cv_sha: str, model_key: str) -> str:
    """ad hash + prompt hash (incl. the CV-text hash) + model: the benchmark's reply key, so a paid benchmark reply is found under the same key."""
    return hashlib.sha256(f"{CANDIDATE}|{ad_hash}|{prompt_hash(cv_sha)}|{model_key}".encode()).hexdigest()[:32]


def read_store(path: Path) -> dict:
    """{key: entry}: the file with the journal of paid answers over it. Missing = empty; an unreadable file raises so that nothing is ever written over it."""
    import paid_journal
    doc = {} if paid_journal.master_flag(path) else json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}  # master: the database answers, never the frozen file
    if not isinstance(doc, dict) or not isinstance(doc.get("entries") or {}, dict):
        raise ValueError(f"{path.name} has an unknown shape")
    return paid_journal.overlay(path, doc.get("entries") or {})


def has_answers(path: Path) -> bool:
    import paid_journal
    return paid_journal.has_answers(path)


def merge_into_store(path: Path, new_entries: dict) -> int:
    """Add or replace entries and fold the journal in: atomic, mode 600, the last few copies kept first."""
    import paid_journal
    from atomic_write import make_private_dirs, write_text_atomic
    flag = paid_journal.master_flag(path)
    if flag:  # master: one transaction; the database snapshot before a Recalculate replaces the file copies
        return paid_journal._master().answers_put(path, flag, new_entries)
    journal = paid_journal.path_for(path)
    if not new_entries and not journal.exists():
        return 0
    entries = read_store(path)
    make_private_dirs(path.parent)
    if path.exists():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        write_text_atomic(path.with_name(f"{path.name}.bak-{stamp}"), path.read_text(encoding="utf-8"), FILE_MODE)
        for old in sorted(path.parent.glob(f"{path.name}.bak-*"))[:-KEEP_BACKUPS]:
            old.unlink(missing_ok=True)
    entries.update(new_entries)
    write_text_atomic(path, json.dumps({"version": 1, "entries": entries}, ensure_ascii=False), FILE_MODE)
    paid_journal.clear(journal)  # only after the store holds it all
    return len(new_entries)


def raw_hash(row: dict) -> str:
    """A cheap hash of the row's raw ad fields (no redaction): the stamp's lookup. The answer key itself (`answer_key`) is computed from the redacted
    ad when an answer is stored; an entry carries both, so scoring never redacts the whole corpus (that took ~30 s over 3800 rows)."""
    parts = [str(row.get(k) or "") for k in ("title", "company", "location", "description")]
    return hashlib.sha256("\x1f".join(parts).encode("utf-8")).hexdigest()[:32]


def model_key_of(selection: dict | None) -> str | None:
    selection = selection or {}
    return f"{selection['provider']}/{selection['model']}" if selection.get("provider") and selection.get("model") else None


# --- what scoring stamps -----------------------------------------------------------------------------------------------------------------------------
def _plain_line(value) -> str:
    return " ".join(str(value or "").split())


def profile_sections(profile: dict) -> dict[str, list[str]]:
    """The profile settings the benchmark input lacked (owner 2026-12-06): spoken languages, education, work authorization and the allowed locations, as
    plain lines, read from the app's profile (`basicProfile`, `resume.parsedData.education`). Production-only: `bench_fit/inputs.py` stays the frozen
    benchmark input. Never added: name, e-mail, phone, links, salary, preferred locations, work history text, questionnaire answers, notes."""
    basic = profile.get("basicProfile") or {}
    out: dict[str, list[str]] = {}
    langs = []
    for item in basic.get("languages") or []:
        name = _plain_line(item.get("language")) if isinstance(item, dict) else _plain_line(item)
        level = _plain_line(item.get("proficiency")) if isinstance(item, dict) else ""
        if name:
            langs.append(f"{name} ({level})" if level else name)
    if langs:
        out["Languages"] = langs
    education = [_plain_line(e) for e in ((profile.get("resume") or {}).get("parsedData") or {}).get("education") or [] if isinstance(e, str)]
    if any(education):
        out["Education"] = [e for e in education if e]
    auth = basic.get("workAuthorization") or {}
    lines = []
    for hold in auth.get("holds") or []:
        if isinstance(hold, dict) and _plain_line(hold.get("jurisdiction")):
            basis = _plain_line(hold.get("basis"))
            lines.append(f"right to work in {_plain_line(hold.get('jurisdiction'))}" + (f" ({basis})" if basis else ""))
    if isinstance(auth.get("openToSponsorship"), bool):
        lines.append("open to visa sponsorship" if auth["openToSponsorship"] else "not looking for visa sponsorship")
    if isinstance(auth.get("b2bAvailable"), bool):
        lines.append("available to work as a B2B contractor" if auth["b2bAvailable"] else "not available as a B2B contractor")
    if lines:
        out["Work authorization"] = lines
    allowed = [_plain_line(x) for x in basic.get("allowedLocations") or [] if _plain_line(x)]
    if allowed:
        out["Locations the candidate can work in"] = [", ".join(allowed)]
    return out


def with_profile_sections(cv: dict, profile: dict, identity) -> dict:
    """The benchmark CV plus `profile_sections`, redacted like the rest and leak-checked (fail closed). The hash covers the whole text, so every earlier answer
    is stale once and is asked again only by the owner's own run."""
    from calibration import fit_b
    from redact import find_leaks, redact_cv_text
    extra = {k: [redact_cv_text(x, identity[0], identity[1])[0] for x in v] for k, v in profile_sections(profile).items()}
    if not extra:
        return cv
    text = cv["text"] + "\n" + fit_b.render_summary(extra)
    leaks = find_leaks(text, identity[0], identity[1])
    if leaks:
        raise ValueError("the CV text still holds " + ", ".join(leaks) + "; nothing is built")
    blob = json.dumps({"text": text, "focus": cv["focus"], "skills": cv["skills"], "location": cv["location"]}, ensure_ascii=False, sort_keys=True)
    return {**cv, "text": text, "sha256": hashlib.sha256(blob.encode("utf-8")).hexdigest(),
            "counts": {**cv["counts"], "chars": len(text), "profileSections": {k: len(v) for k, v in extra.items()}}}


class Context:
    """The CV text (built locally, never printed), its hash, the identity for the ad redaction, and the model the answers must be from to be current."""

    def __init__(self, profile: dict, intelligence: dict, model_key: str | None):
        from calibration.bench_fit import inputs
        from redact import identity_of
        self.identity = identity_of(profile)
        self.cv = with_profile_sections(inputs.build_cv(profile, intelligence), profile, self.identity)
        self.model_key = model_key

    def ad(self, row: dict) -> dict:
        from calibration.bench_fit import inputs
        return inputs.ad_of(row, self.identity)

    def key(self, row: dict) -> str | None:
        return answer_key(self.ad(row)["hash"], self.cv["sha256"], self.model_key) if self.model_key else None


def stamp(rows: list[dict], ctx: Context, entries: dict) -> dict[str, int]:
    """Stamp jobopsScore / jobopsReason / jobopsCurrent / jobopsAt on every row with a stored answer, BEFORE scoring. Current = an answer stored for the same
    raw ad text (`rawHash`) under today's CV hash, prompt hash and model; else the newest answer stored for the same jobId is stamped as stale
    (jobopsCurrent false); else, for an ad re-listed under a new id (owner decision 2026-12-14), the newest answer stored for the same raw ad text under ANY id is stamped
    as stale the same way. The fallback changes only the lookup key: whether an answer is current is decided by the rule above and nothing else (a changed CV, prompt or
    model never makes it current), and changed ad text has another `rawHash`, so it finds nothing. A row without an answer carries none (the list shows it unscored).
    No redaction here: local and fast."""
    by_job: dict[str, dict] = {}
    by_raw: dict[str, dict] = {}  # the newest answer per raw ad text, whatever the id (the fallback for a re-listed ad)
    current_by_raw: dict[str, dict] = {}
    want_prompt = prompt_hash(ctx.cv["sha256"])
    for entry in entries.values():
        if not (isinstance(entry, dict) and isinstance(entry.get("score"), int)):
            continue
        if entry.get("jobId"):
            prev = by_job.get(entry["jobId"])
            if prev is None or str(entry.get("at") or "") > str(prev.get("at") or ""):
                by_job[entry["jobId"]] = entry
        if entry.get("rawHash"):
            prev = by_raw.get(entry["rawHash"])
            if prev is None or str(entry.get("at") or "") > str(prev.get("at") or ""):
                by_raw[entry["rawHash"]] = entry
        if (ctx.model_key and entry.get("rawHash") and entry.get("model") == ctx.model_key and entry.get("cvSha") == ctx.cv["sha256"]
                and entry.get("promptHash") == want_prompt):
            current_by_raw[entry["rawHash"]] = entry
    counts = {"current": 0, "stale": 0, "none": 0}
    for row in rows:
        for key in FIELDS:
            row.pop(key, None)
        if not (row.get("description") or "").strip():
            counts["none"] += 1
            continue
        raw = raw_hash(row)
        entry = current_by_raw.get(raw)
        current = entry is not None
        if not current:
            entry = by_job.get(str(row.get("jobId"))) or by_raw.get(raw)
        if not isinstance(entry, dict):
            counts["none"] += 1
            continue
        counts["current" if current else "stale"] += 1
        row.update({"jobopsScore": entry["score"], "jobopsReason": entry.get("reason") or "", "jobopsCurrent": current, "jobopsAt": entry.get("at")})
    return counts


PROFILE_PATH = DATA_DIR / "profile" / "candidate-profile.json"


def stamp_quietly(rows: list[dict], intelligence: dict, profile: dict | None = None) -> dict | None:
    """The stamp for every scoring path, before scoring. Local: no model call. Nothing is read when the store does not exist; a missing profile, a
    profile the leak check refuses or an unreadable store stamps nothing (said on stderr) and never stops scoring."""
    path = store_path()
    if not has_answers(path):
        return None
    try:
        import ai_selection
        if profile is None and PROFILE_PATH.exists():
            profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
        if not profile:
            return None
        try:
            model_key = model_key_of(ai_selection.read()["selection"])
        except Exception:  # noqa: BLE001  no selection: every answer is stamped as stale
            model_key = None
        counts = stamp(rows, Context(profile, intelligence or {}, model_key), read_store(path))
        print(f"job-ops fit: {counts}", file=sys.stderr)
        return counts
    except Exception as exc:  # noqa: BLE001
        print(f"job-ops fit: not stamped ({type(exc).__name__}); scoring goes on without the job-ops score", file=sys.stderr)
        return None


# --- the prompt (the repo's copy, checked) --------------------------------------------------------------------------------------------------------
# job-ops' original scoring prompt, copied verbatim into jobops_prompt/ (owner decision 2026-12-01: the step must not depend on ~/holojob-eval and must run
# in the container). The copy holds exactly the source lines the frozen hash covers (bench_fit.adapters.SOURCES["job-ops"]); PROVENANCE.md says where
# they came from. Every paid run recomputes the hash over the copy with the benchmark's own formula and sends nothing when it differs from SOURCE_HASH.
PROMPT_DIR = HERE / "jobops_prompt"


def _manifest() -> dict:
    return json.loads((PROMPT_DIR / "manifest.json").read_text(encoding="utf-8"))


def copied_lines(rel: str, first: int, last: int) -> list[str]:
    """Lines `first`..`last` (1-based, inclusive) of source file `rel`, from the copied extract that holds them."""
    for extract in _manifest()["extracts"]:
        if extract["source"] == rel and extract["first"] <= first and last <= extract["last"]:
            lines = (PROMPT_DIR / extract["file"]).read_text(encoding="utf-8").split("\n")
            return lines[first - extract["first"]:last - extract["first"] + 1]
    raise KeyError(f"{rel}:{first}-{last} is not in the copied job-ops prompt")


def copied_hash() -> str:
    """The benchmark's source hash (bench_fit.adapters.source_hashes) computed over the copy."""
    h = hashlib.sha256()
    for extract in _manifest()["extracts"]:
        rel, a, b = extract["source"], extract["first"], extract["last"]
        h.update(f"{rel}:{a}-{b}\n".encode())
        h.update("\n".join(copied_lines(rel, a, b)).encode("utf-8"))
    return h.hexdigest()


def prompt_problem() -> str | None:
    """None when the repo's copy is the frozen job-ops prompt; else why the paid run must not send."""
    from calibration.bench_fit import adapters
    try:
        copied = [(e["source"], e["first"], e["last"]) for e in _manifest()["extracts"]]
        found = copied_hash()
    except (OSError, ValueError, KeyError):
        return f"the job-ops prompt copy under {PROMPT_DIR.name}/ is missing or unreadable"
    if copied != [tuple(x) for x in adapters.SOURCES[CANDIDATE]]:
        return "the job-ops prompt copy does not hold the frozen source ranges"
    return None if found == SOURCE_HASH else "the job-ops prompt copy differs from the frozen one"


def request_for(ctx: Context, row: dict) -> dict:
    from calibration.bench_fit import adapters
    return adapters.jobops_request(ctx.cv, ctx.ad(row), read=copied_lines)


def score_of(text: str):
    from calibration.bench_fit import adapters
    return adapters.jobops_score(text)


def reason_of(text: str) -> str:
    """job-ops' `reason` (1-2 sentences), read like its parser reads the score; empty when absent."""
    import re
    cand = re.sub(r"```", "", re.sub(r"```(?:json|JSON)?\s*", "", text)).strip()
    a, b = cand.find("{"), cand.rfind("}")
    try:
        reason = json.loads(cand[a:b + 1] if a != -1 and b > a else cand).get("reason")
    except (ValueError, AttributeError):
        return ""
    return reason.strip()[:600] if isinstance(reason, str) else ""


# --- which ads ---------------------------------------------------------------------------------------------------------------------------------------
def stored_job_ids(entries: dict) -> set[str]:
    """The ads that carry a stored answer, current or stale."""
    return {str(e.get("jobId")) for e in entries.values() if isinstance(e, dict)}


def share_answers(rows: list[dict], entries: dict, ctx: Context, pool) -> dict:
    """{key: entry} for the ads whose posting already has a paid answer under another jobId (owner decision 2026-12-06: never paid twice).

    A current answer is copied as current; with only a stale one, an ad that has none of its own gets it, still stale."""
    if not ctx.model_key:
        return {}
    want = prompt_hash(ctx.cv["sha256"])
    current: dict[str, dict] = {}
    by_job: dict[str, dict] = {}
    for entry in entries.values():
        if not (isinstance(entry, dict) and isinstance(entry.get("score"), int)):
            continue
        job_id = str(entry.get("jobId"))
        if job_id not in by_job or str(entry.get("at") or "") > str(by_job[job_id].get("at") or ""):
            by_job[job_id] = entry
        if entry.get("rawHash") and entry.get("model") == ctx.model_key and entry.get("cvSha") == ctx.cv["sha256"] and entry.get("promptHash") == want:
            current[entry["rawHash"]] = entry
    out: dict[str, dict] = {}
    for row in rows:
        if not (row.get("description") or "").strip() or raw_hash(row) in current:
            continue
        copies = pool.siblings(row)
        if not copies:
            continue
        job_id = str(row.get("jobId"))
        live = next((current[h] for h in map(raw_hash, copies) if h in current), None)
        if live:
            key = ctx.key(row)
            if key not in entries:
                out[key] = {**live, "jobId": job_id, "adHash": ctx.ad(row)["hash"], "rawHash": raw_hash(row), "source": "samePosting"}
        elif job_id not in by_job:
            old = max((by_job[i] for c in copies if (i := str(c.get("jobId"))) in by_job), key=lambda e: str(e.get("at") or ""), default=None)
            if old:
                out[f"samePosting:{job_id}"] = {**old, "jobId": job_id, "source": "samePosting"}
    return out


def plan(rows: list[dict], entries: dict, ctx: Context, active_ids: set[str] | None, *, rescrape: bool = False, group: str | None = None,
         run_start: str | None = None, protected: set[str] | None = None, only_scored: bool = False,
         include_ids: set[str] | None = None) -> dict:
    """todo: [(key, row)] one per key, without a current answer. Counted apart: current, closed, Blocked, no text, outside Active.

    `rescrape`: only ads with no stored answer under their jobId are asked (a stale answer is kept and never re-paid here, counted as `staleKept`), and only
    the ads of `group` (new = first seen after `run_start`, backlog = the older ones; None = both). `only_scored` (the owner's one re-score after the input
    changed, 2026-12-06): only ads that already hold an answer under their jobId, counted apart as `noAnswer` otherwise. `include_ids`: ads asked even when
    closed, Blocked or outside Active (the owner's labelled ads, so a before / after comparison covers every one of them); an ad with no text is still left out."""
    import run_budget
    import same_posting
    out = {"todo": [], "current": 0, "stale": 0, "closed": 0, "blocked": 0, "noText": 0, "notActive": 0, "staleKept": 0, "otherGroup": 0, "samePosting": 0, "noAnswer": 0}
    seen: set[str] = set()
    postings: set[str] = set()
    stored_jobs = {e.get("jobId") for e in entries.values() if isinstance(e, dict)}
    for row in rows:
        job_id = str(row.get("jobId"))
        if rescrape and group and not run_budget.in_group(row, group, {}, run_start, protected):
            out["otherGroup"] += 1
            continue
        forced = job_id in (include_ids or ())
        if active_ids is not None and job_id not in active_ids and not forced:
            out["notActive"] += 1
            continue
        if row.get("isClosed") and not forced:
            out["closed"] += 1
            continue
        if (row.get("blockedBy") or row.get("applyRecommendation") == "Blocked") and not forced:
            out["blocked"] += 1
            continue
        if not (row.get("description") or "").strip():
            out["noText"] += 1
            continue
        key = ctx.key(row)
        if key in entries:
            out["current"] += 1
            continue
        if only_scored and job_id not in stored_jobs:
            out["noAnswer"] += 1
            continue
        if rescrape and job_id in stored_jobs:
            out["staleKept"] += 1
            continue
        mine = same_posting.paid_keys(row)
        if key in seen or mine & postings:
            out["samePosting"] += 1  # one copy of a posting is asked; the others get its answer
            continue
        seen.add(key)
        postings |= mine
        out["stale"] += 1 if job_id in stored_jobs else 0
        out["todo"].append((key, row))
    return out


# --- the paid run ------------------------------------------------------------------------------------------------------------------------------------
def guard_for(cap: float, provider: str, model: str):
    import enrich_jobs

    class Guard(enrich_jobs.SpendGuard):
        """SpendGuard counts `enrichment`; this run's calls are the job-ops fit score's."""

        def spent(self) -> float:
            import ai_gate
            rows = ai_gate.read_ledger()
            started = {r.get("id") for r in rows if r.get("type") == "call" and r.get("feature") == FEATURE
                       and r.get("decision") == "allowed" and datetime.fromisoformat(r["ts"]) >= self.started_at}
            return sum(float(r.get("cost") or 0) for r in rows if r.get("type") == "result" and r.get("id") in started)

    base = enrich_jobs.make_guard(cap, provider, model)  # priced at the Settings tier's rates: the worst case of a standard re-ask is covered
    return Guard(base.cap, base.price, base.max_output)


def run(send: list[tuple[str, dict]], requests: dict[str, dict], ctx: Context, profile: dict, guard, provider: str, model: str, *, tier: str,
        reask: bool, workers: int = 4, complete=None, journal: Path | None = None) -> dict:
    """One gated call per ad; with `journal`, each answer is on disk before the next one is taken (paid_journal). Returns {"entries", "failed", "stopped", "waiting", "calls", "flexUnavailable", "reasked", "reaskedOk"}."""
    from calibration.prelabel import owner_leaks
    from llm_client import FlexUnavailable, GuardrailRefused, complete_chat
    import paid_journal
    complete = complete or complete_chat
    import ai_gate
    lock, stop = threading.Lock(), threading.Event()
    state = {"entries": {}, "failed": {}, "failedKeys": set(), "stopped": None, "calls": 0, "flexUnavailable": 0, "reasked": 0, "reaskedOk": 0,
             "consecutive": 0}

    def call(key: str, job_id: str, use_tier: str) -> str:
        r = requests[key]
        text = (r["system"] or "") + r["user"]
        if owner_leaks(text, profile):  # last check on the very text that leaves
            raise GuardrailRefused("privacy scan hit on an outgoing request")
        worst = guard.reserve(text)
        try:
            with ai_gate.context(feature=FEATURE, job_id=job_id):
                return complete(r["user"], system=r["system"], schema=r["schema"], model=model, provider=provider, service_tier=use_tier)
        finally:
            guard.release(worst)

    def fail(kind: str, key: str) -> None:
        with lock:
            state["failed"][kind] = state["failed"].get(kind, 0) + 1
            state["failedKeys"].add(key)
            state["consecutive"] += 1
            if state["consecutive"] >= CONSECUTIVE_FAILURES_STOP and not state["stopped"]:
                state["stopped"] = f"stopped: {state['consecutive']} calls in a row failed"
                stop.set()

    def one(item: tuple[str, dict]) -> None:
        key, row = item
        if stop.is_set() or CANCELLED.is_set():
            return
        job_id = str(row.get("jobId") or "")
        try:
            with lock:
                state["calls"] += 1
            try:
                text = call(key, job_id, tier)
            except FlexUnavailable:
                with lock:
                    state["flexUnavailable"] += 1
                if not reask:
                    fail("FlexUnavailable", key)
                    return
                with lock:
                    state["reasked"] += 1
                    state["calls"] += 1
                text = call(key, job_id, "standard")
                with lock:
                    state["reaskedOk"] += 1
        except GuardrailRefused as exc:
            with lock:
                state["calls"] -= 1
                if "privacy" in str(exc):
                    state["failed"]["privacyRefused"] = state["failed"].get("privacyRefused", 0) + 1
                    state["failedKeys"].add(key)
                    return
                if not state["stopped"]:
                    state["stopped"] = f"stopped: {exc}"  # the cap or a gate limit: a stop point
                stop.set()
            return
        except Exception as exc:  # a provider or reply failure is counted; the ad keeps no answer and is asked next time
            fail(type(exc).__name__, key)
            return
        score = score_of(text)
        if score is None:
            fail("InvalidReply", key)
            return
        entry = {"score": score, "reason": reason_of(text), "text": text, "model": ctx.model_key, "tier": tier,
                 "at": datetime.now(timezone.utc).isoformat(), "jobId": job_id, "adHash": ctx.ad(row)["hash"], "rawHash": raw_hash(row),
                 "cvSha": ctx.cv["sha256"], "promptHash": prompt_hash(ctx.cv["sha256"]), "source": "run"}
        unsaved = False
        if journal:
            try:
                paid_journal.append(journal, {"key": key, "entry": entry})
            except OSError:
                unsaved = True
        with lock:
            state["consecutive"] = 0
            state["entries"][key] = entry
            if unsaved:  # nothing more is bought that could not be kept
                state["stopped"] = state["stopped"] or "stopped: a paid answer could not be written to disk"
                stop.set()

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        list(pool.map(one, send))
    waiting = sum(1 for key, _ in send if key not in state["entries"] and key not in state["failedKeys"])
    return {"entries": state["entries"], "failed": state["failed"], "stopped": state["stopped"], "waiting": waiting, "calls": state["calls"],
            "flexUnavailable": state["flexUnavailable"], "reasked": state["reasked"], "reaskedOk": state["reaskedOk"]}


# --- import of the paid benchmark replies ------------------------------------------------------------------------------------------------------------
def import_bench(replies: dict, rows_by_id: dict[str, dict], ctx: Context) -> tuple[dict, dict]:
    """(entries to add, counts): a benchmark reply is taken only when its own key equals the production key computed now for the same ad (same ad
    text, CV text, prompt and model) and its prompt hash is the pinned one. No model call."""
    counts = {"replies": 0, "matched": 0, "noRow": 0, "keyDiffers": 0, "promptDiffers": 0, "invalid": 0}
    out = {}
    for key, reply in replies.items():
        counts["replies"] += 1
        row = rows_by_id.get(str(reply.get("adId")))
        if row is None:
            counts["noRow"] += 1
            continue
        if reply.get("promptHash") != prompt_hash(ctx.cv["sha256"]):
            counts["promptDiffers"] += 1
            continue
        if ctx.key(row) != key or reply.get("model") != ctx.model_key:
            counts["keyDiffers"] += 1
            continue
        score = score_of(reply.get("text") or "")
        if score is None:
            counts["invalid"] += 1
            continue
        counts["matched"] += 1
        out[key] = {"score": score, "reason": reason_of(reply["text"]), "text": reply["text"], "model": reply["model"], "tier": "standard",
                    "at": reply.get("at"), "jobId": str(reply["adId"]), "adHash": reply.get("adHash"), "rawHash": raw_hash(row), "cvSha": ctx.cv["sha256"],
                    "promptHash": reply["promptHash"], "source": "benchmark"}
    return out, counts


# --- main -------------------------------------------------------------------------------------------------------------------------------------------
def summary(**fields) -> str:
    import run_budget
    return run_budget.summary_line("jobops-fit", **fields)


def empty(candidates: int, waiting: int, stopped: str | None, counts: dict) -> dict:
    return {"candidates": candidates, "scored": 0, "failed": 0, "privacyRefused": 0, "waiting": waiting, "stopped": stopped,
            "stale": counts.get("stale", 0), "current": counts.get("current", 0), "flexUnavailable": 0, "reasked": 0, "reaskedOk": 0, "spentUsd": 0.0}


def write_run_record(fields: dict) -> None:
    try:
        import run_log
        record = run_log.new_record(secrets.token_hex(6), "manual")
        record["orchestrator"] = "jobops-fit"
        record["jobopsFit"] = fields
        record["status"] = "partial" if fields["stopped"] or fields["failed"] or fields["waiting"] else "ok"
        record["finishedAt"] = run_log.now_iso()
        if fields["stopped"]:
            run_log.add_issue(record, "warning", f"job-ops fit score stopped ({fields['stopped']}); {fields['waiting']} ads wait.")
        run_log.save(record)
    except Exception as exc:  # noqa: BLE001
        print(f"run record not written: {type(exc).__name__}", file=sys.stderr)


def scored_rows(path: Path) -> list[dict]:
    import scored_store  # noqa: PLC0415 (the master list when the store is in the database)
    doc = scored_store.read(path) if scored_store.exists(path) else {"jobs": []}
    return [r for r in (doc.get("jobs") if isinstance(doc, dict) else doc) or [] if isinstance(r, dict) and r.get("jobId") is not None]


def active_ids_of(path: Path | None) -> set[str] | None:
    """The open Active ads from `scripts/list-active-groups.js --detail` (closed group and the ads the Recommended window leaves out for their state left out), or None without the file (every open scored ad)."""
    if path is None:
        return None
    return {str(x["id"]) for x in json.loads(path.read_text(encoding="utf-8")) if x.get("group") != "closed" and not x.get("windowExcluded")}  # Rejected / closed / expired: the window's own rule (2026-12-14)


def main(argv=None) -> int:
    import run_budget
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--ledger-jobs", type=Path, default=None, help="the discovered jobs file whose ledger holds the other copies of a posting (default: beside --scored)")
    ap.add_argument("--scored", type=Path, default=ROOT / "data" / "jobs" / "scored_jobs.json", help="the scored list: the ads and their Blocked / closed state")
    ap.add_argument("--profile", type=Path, default=PROFILE_PATH)
    ap.add_argument("--intelligence", type=Path, default=ROOT / "data" / "intelligence" / "candidate-intelligence.json")
    ap.add_argument("--active-json", type=Path, default=None, help="`scripts/list-active-groups.js --detail` output: only its open ads are candidates")
    ap.add_argument("--store", type=Path, default=None, help="the answer store (default data/cache/jobops-fit.json)")
    ap.add_argument("--max-usd", type=float, default=None, help="the run's hard stop in US dollars (omitted: Settings runLimitUsd; 0 = used up)")
    ap.add_argument("--max-ads", type=int, default=None, help="at most this many distinct ads (omitted: Settings runLimitAds; 0 = used up)")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--confirm", action="store_true", help="make the paid calls (without it: estimate only)")
    ap.add_argument("--import-bench", type=Path, default=None, help="the benchmark's replies-job-ops.json: import the replies whose key matches (no call)")
    ap.add_argument("--apply", action="store_true", help="with --import-bench: write the matching replies into the store (without it: a dry run)")
    ap.add_argument("--also-ids", type=Path, default=None, help="a JSON list of ad ids asked even when closed, Blocked or not in the scored list (read from the ledger): the labelled ads of a before / after comparison")
    ap.add_argument("--only-scored", action="store_true", help="only ads that already hold a stored answer (the one re-score after the CV input changed): an ad with none is left alone")
    ap.add_argument("--rescrape", action="store_true", help="the Re-scrape step: only ads with no stored answer at all, limits from the run's shared budget, no Activity record of its own")
    ap.add_argument("--emit-fit-ids", type=Path, default=None, help="no call, no lock: write the ids of the open ads whose stored job-ops score is at or above --min-fit-score (the line for classification and reading)")
    ap.add_argument("--min-fit-score", type=int, default=None, help="with --emit-fit-ids: the line (Settings minFitScore when omitted)")
    ap.add_argument("--emit-reading-ids", type=Path, default=None, help="with --emit-fit-ids: also write the ids reading walks down, highest job-ops score first (with --active-json, of the Active list)")
    run_budget.add_args(ap)  # --group, --run-start, --backlog-ids (unused here: the scored view already holds those rows), --counted-ids
    args = ap.parse_args(argv)
    if args.emit_fit_ids:
        return emit_fit_ids(args)
    if args.rescrape:
        global WRITE_RECORD
        WRITE_RECORD = False
        signal.signal(signal.SIGTERM, lambda *_: CANCELLED.set())  # a cancel: finish the calls in flight, store them, start no more
    if (args.max_usd is not None and args.max_usd < 0) or (args.max_ads is not None and args.max_ads < 0):
        print("--max-usd and --max-ads must not be negative", file=sys.stderr)
        return 2
    try:
        return _main(args)
    except Exception as exc:  # noqa: BLE001  the cause is named, not hidden
        print(f"job-ops fit: skipped, {type(exc).__name__}: {str(exc)[:160]}")
        print(summary(**{**empty(0, 0, run_budget.STOP_NOT_SENT, {}), "cause": "error"}))
        return 0


def reading_rank_ids(rows: list[dict], line: int, active_ids: set[str] | None = None) -> list[str]:
    """The order reading walks down (owner spec 2026-12-08): the open ads at or above the line, highest job-ops score first. Equal scores: already read
    first (no new spend), then newest first seen, then jobId. An ad Blocked without having been read is not in it."""
    import run_budget

    def read(row: dict) -> bool:
        return bool((row.get("llmFacts") or {}).get("_fingerprint"))

    ranked = [r for r in rows if isinstance(r.get("jobopsScore"), int) and r["jobopsScore"] >= line and not r.get("isClosed")
              and (read(r) or not run_budget.is_blocked(r)) and (active_ids is None or str(r.get("jobId")) in active_ids)]
    ranked.sort(key=lambda r: str(r.get("jobId")))
    ranked.sort(key=lambda r: str(r.get("firstSeen") or ""), reverse=True)
    ranked.sort(key=lambda r: (-r["jobopsScore"], not read(r)))
    return [str(r.get("jobId")) for r in ranked]


def emit_fit_ids(args) -> int:
    """The free "fit line" step of Re-scrape (owner decision 2026-12-02: job-ops first): stamp the stored answers on the scored view (the same current-or-stale
    rule the list uses) and write the ids of the open, not Blocked ads at or above the line. Sends nothing. Without a profile, selection or store it writes no
    file and says so, and the orchestrator then applies no line."""
    import ai_gate
    import run_budget
    from backlog_rows import write_ids
    line = args.min_fit_score if args.min_fit_score is not None else ai_gate.min_fit_score()
    ctx, _profile, _selection = _context(args)
    path = args.store or store_path()
    if ctx is None or ctx.model_key is None or not has_answers(path):
        print("job-ops fit line: no profile, model or stored answers; no line applied")
        print(run_budget.summary_line("fit-line", line=line, applied=False, scored=0, atOrAbove=0))
        return 0
    rows = scored_rows(args.scored)
    stamp(rows, ctx, read_store(path))
    scored = [r for r in rows if isinstance(r.get("jobopsScore"), int)]
    ids = sorted({str(r.get("jobId")) for r in scored if r["jobopsScore"] >= line and not r.get("isClosed") and not run_budget.is_blocked(r)})
    write_ids(args.emit_fit_ids, ids)  # every ad at or above the line: each step intersects it with its own group
    if getattr(args, "emit_reading_ids", None):  # reading's own list, in rank order; classification keeps the whole line
        write_ids(args.emit_reading_ids, reading_rank_ids(rows, line, active_ids_of(args.active_json)))
    # The counts the run record shows are the group's own (Activity labels them per group): the ids file above is not narrowed, the steps do that.
    group, run_start = getattr(args, "group", None), getattr(args, "run_start", None)
    protected = run_budget.read_only_ids(getattr(args, "protected_ids", None))
    prior = run_budget.prior_view(args.scored) if group == "existing" else {}  # the `existing` group is defined by the old tier, which the prior view gives
    mine = lambda r: run_budget.in_group(r, group, prior, run_start, protected)  # noqa: E731
    scored_in = [r for r in scored if mine(r)]
    in_ids = {str(r.get("jobId")) for r in scored_in}
    at_or_above = len(in_ids & set(ids))
    print(f"job-ops fit line {line}: {len(scored_in)} ads carry a score, {at_or_above} open ads at or above it")
    print(run_budget.summary_line("fit-line", line=line, applied=True, scored=len(scored_in), atOrAbove=at_or_above))
    return 0


def _finish(fields: dict) -> int:
    if WRITE_RECORD:
        write_run_record(fields)
    print(summary(**fields))
    return 0


def _context(args) -> tuple[Context | None, dict | None, dict]:
    import ai_selection
    if not (args.profile.exists() and args.intelligence.exists()):
        return None, None, {}
    profile = json.loads(args.profile.read_text(encoding="utf-8"))
    intelligence = json.loads(args.intelligence.read_text(encoding="utf-8"))
    selection = ai_selection.read()["selection"] or {}
    return Context(profile, intelligence, model_key_of(selection)), profile, selection


def _import(args, ctx: Context) -> int:
    path = args.store or store_path()
    bench = json.loads(args.import_bench.read_text(encoding="utf-8"))
    rows = {str(r["jobId"]): r for r in scored_rows(args.scored)}
    # As the benchmark read its ads (measure_fit_b.load_ads): the scored list first, then the job history ledger (read only) for an ad no longer in it.
    missing = {str(r.get("adId")) for r in (bench.get("replies") or {}).values()} - set(rows)
    if missing:
        import job_history
        ledger = job_history.load(job_history.ledger_path(args.scored.with_name("discovered_jobs.json")), read_only=True).get("jobs") or {}
        for i in missing:
            entry = ledger.get(i)
            if isinstance(entry, dict) and isinstance(entry.get("job"), dict):
                rows[i] = {**entry["job"], "jobId": i}
    entries, counts = import_bench(bench.get("replies") or {}, rows, ctx)
    existing = read_store(path)
    counts["alreadyStored"] = sum(1 for k in entries if k in existing)
    if args.apply:
        counts["written"] = merge_into_store(path, {k: v for k, v in entries.items() if k not in existing})
    print(json.dumps({"import": counts, "store": str(path), "applied": bool(args.apply)}))
    if not args.apply:
        print("dry run: nothing written. Add --apply to write the matching replies.")
    return 0


def _main(args) -> int:
    import ai_gate
    import pipeline_lock
    import run_budget
    from calibration.prelabel import owner_in_text
    from llm_client import preflight
    import paid_journal
    ctx, profile, selection = _context(args)
    if ctx is None:
        print("job-ops fit: skipped, no profile or intelligence on disk; nothing was sent")
        return 0 if args.import_bench else _finish({**empty(0, 0, run_budget.STOP_NOT_SENT, {}), "cause": "no_profile"})
    if ctx.model_key is None:
        print("job-ops fit: no AI model selected in Settings; nothing was sent")
        return 0 if args.import_bench else _finish({**empty(0, 0, run_budget.STOP_NOT_SENT, {}), "cause": "no_model"})
    if args.import_bench:
        return _import(args, ctx)
    lock = pipeline_lock.acquire()
    if lock is None:
        print(pipeline_lock.BUSY_MESSAGE, file=sys.stderr)
        return pipeline_lock.EXIT_LOCKED
    try:
        settings = ai_gate.load_settings()
        path = args.store or store_path()
        if args.confirm:
            merge_into_store(path, {})  # the journal of a killed run, folded in first
        entries = read_store(path)
        rows = scored_rows(args.scored)
        include = {str(i) for i in json.loads(args.also_ids.read_text(encoding="utf-8"))} if args.also_ids else set()
        if include - {str(r.get("jobId")) for r in rows}:  # an ad that left the list still has its ledger copy, as the benchmark import reads it
            import job_history
            ledger_jobs = job_history.load(job_history.ledger_path(args.ledger_jobs or args.scored.with_name("discovered_jobs.json")), read_only=True).get("jobs") or {}
            rows = [*rows, *({**e["job"], "jobId": i} for i in sorted(include - {str(r.get("jobId")) for r in rows})
                            if isinstance(e := ledger_jobs.get(i), dict) and isinstance(e.get("job"), dict))]
        import same_posting
        pool = same_posting.pool(rows, args.ledger_jobs or args.scored.with_name("discovered_jobs.json"))
        shared = share_answers(rows, entries, ctx, pool)
        if shared and args.confirm:
            merge_into_store(path, shared)  # free: nothing is sent
        entries = {**entries, **shared}
        groups = plan(rows, entries, ctx, active_ids_of(args.active_json), rescrape=args.rescrape, group=args.group, run_start=args.run_start, only_scored=args.only_scored, include_ids=include,
                      protected=run_budget.read_only_ids(args.protected_ids))
        if args.rescrape:  # the likeliest good ads first (old Fit Score tier), so a small limit is spent where it matters
            prior = run_budget.prior_view(args.scored)
            groups["todo"].sort(key=lambda item: run_budget.tier_rank(prior.get(str(item[1].get("jobId")))))
        print(f"job-ops fit: {len(groups['todo'])} ads without a current answer ({groups['stale']} stale); current {groups['current']}; "
              f"Blocked {groups['blocked']}; closed {groups['closed']}; no text {groups['noText']}; outside Active {groups['notActive']}"
              + (f"; stale kept {groups['staleKept']}; other group {groups['otherGroup']}" if args.rescrape else ""))
        if not groups["todo"]:
            print(summary(**empty(0, 0, None, groups)))
            return 0
        allowed = ai_gate.jobops_fit_allowed(settings)
        limits = run_budget.resolve_limits(args.max_usd, args.max_ads, settings)
        todo = groups["todo"]
        if not limits.stop:
            selected, over_limit = run_budget.trim([str(r.get("jobId")) for _, r in todo], limits.ads, run_budget.read_counted(args.counted_ids))
            chosen = set(selected)
            todo = [item for item in todo if str(item[1].get("jobId")) in chosen]
        else:
            over_limit = []
        refused, send, requests = [], [], {}
        for key, row in todo:
            if owner_in_text(f"{row.get('title') or ''}\n{row.get('description') or ''}", profile):
                refused.append(str(row.get("jobId")))
                continue
            send.append((key, row))
        problem = prompt_problem()
        if problem is None:
            for key, row in send:
                requests[key] = request_for(ctx, row)
        provider, model = selection.get("provider"), selection.get("model")
        tier, reask = ai_gate.fit_service_tier(settings), ai_gate.fit_standard_reask(settings)
        price = ai_gate.classify(provider, model, selection.get("baseUrl") or None, tier="standard")
        chars = sum(len((r["system"] or "") + r["user"]) for r in requests.values())
        known = price.get("priceKnown")
        worst = round((chars / 3.0 * price["inputPerMTok"] + len(requests) * 8000 * price["outputPerMTok"]) / 1e6, 4) if known and requests else None
        print(f"model {ctx.model_key}, tier {tier}{' (one standard re-ask)' if reask else ''}; {len(send)} to send, privacy refused {len(refused)}, "
              f"over the ads limit {len(over_limit)}; worst case at standard ${worst}"
              + (f" against ${limits.usd:.2f}" if not limits.stop else f"; run limit: {limits.stop}"))
        if problem:
            print(f"job-ops fit: {problem}; nothing can be sent")
        if not args.confirm:
            print("nothing sent (estimate). The paid run needs --confirm.")
            return 0
        if not allowed:
            print("job-ops fit: not allowed in Settings (allowJobopsFit; it sends candidate data); nothing was sent")
            return _finish(empty(len(groups["todo"]), len(groups["todo"]), STOP_JOBOPS_NOT_ALLOWED, groups))
        if limits.stop:
            print("job-ops fit: run limit not set in Settings; nothing was sent" if limits.stop == run_budget.STOP_UNSET
                  else f"job-ops fit: stopped, {limits.stop}; nothing was sent")
            return _finish(empty(len(groups["todo"]), len(groups["todo"]), limits.stop, groups))
        if problem or not known or not send:
            return _finish({**empty(len(groups["todo"]), len(groups["todo"]) if (problem or not known) else len(over_limit),
                                    run_budget.STOP_NOT_SENT if (problem or not known) else None, groups), "privacyRefused": len(refused), "refusedIds": refused,
                            **({"cause": "no_prompt" if problem else "no_price"} if (problem or not known) else {})})
        os.environ.setdefault(ai_gate.TRIGGER_ENV, ai_gate.MANUAL)
        guard = guard_for(limits.usd, provider, model)
        with ai_gate.context(feature=FEATURE):
            decision = preflight(max(len((r["system"] or "") + r["user"]) for r in requests.values()), provider, model, service_tier=tier)
        if not decision.allowed:
            ai_gate.record_refused(decision, skipped=len(send))
            result = {"entries": {}, "failed": {}, "stopped": f"stopped: AI gate refused: {decision.reason}", "waiting": len(send), "calls": 0,
                      "flexUnavailable": 0, "reasked": 0, "reaskedOk": 0}
        else:
            result = run(send, requests, ctx, profile, guard, provider, model, tier=tier, reask=reask, workers=args.workers, journal=paid_journal.path_for(path))
        added = merge_into_store(path, result["entries"])  # whatever was paid for is kept, also after a stop
        if result["entries"]:
            merge_into_store(path, share_answers(rows, read_store(path), ctx, pool))
        failed_n = sum(result["failed"].values()) - result["failed"].get("privacyRefused", 0)
        waiting = result["waiting"] + len(over_limit)
        stopped = run_budget.stop_code(result["stopped"]) or (run_budget.STOP_RUN_ADS if over_limit else None)
        fields = {"candidates": len(groups["todo"]), "scored": added, "failed": failed_n,
                  "privacyRefused": len(refused) + result["failed"].get("privacyRefused", 0), "waiting": max(0, waiting), "stopped": stopped,
                  "stale": groups["stale"], "current": groups["current"], "flexUnavailable": result["flexUnavailable"], "reasked": result["reasked"],
                  "reaskedOk": result["reaskedOk"], "spentUsd": round(guard.spent(), 4), "refusedIds": refused}
        print("answers are in jobops-fit.json; run Re-score to apply them" + (f"; {fields['waiting']} ads wait ({stopped})" if fields["waiting"] else ""))
        return _finish(fields)
    finally:
        lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
