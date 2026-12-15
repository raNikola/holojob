#!/usr/bin/env python3
"""Fit 3 role classification of NEW ads: the ads that have stored text and no entry at all in data/cache/fit3.json.

    .venv/bin/python python/job_scoring/classify_new.py                              # estimate only: counts, tokens, USD; sends nothing
    .venv/bin/python python/job_scoring/classify_new.py --confirm                    # the paid run, limited by Settings (runLimitUsd, runLimitAds)
    .venv/bin/python python/job_scoring/classify_new.py --max-usd 0.05 --max-ads 20 --confirm   # explicit flags win over Settings

Why: scoring 1.7 treats a Fit 3 role class "target" as on-track, and that class exists only for an ad classified in a paid run. A new ad has no class,
reads "not available" and falls back to the old track test. This step gives it a class BEFORE scoring (run it after discovery / import, then Re-score).

Which ads (the scoring set: the job list, hand-entered jobs, registered kept ads, and in the backlog pass the ledger-only Strong / Possible ads of the Active list,
owner decision 2026-11-28, `backlog_rows.py`): open, not "not found by this run" (the backlog pass's rows carry the mark that lifts that), text present, and NO entry in
fit3.json under the production prompt (candidate i1). An ad that has an entry whose role did not anchor is asked again at most Settings `classifyRetries` times (default 1;
each retry is counted per class key in fit3-retries.json), then never again: it is only counted ("anchoring failed"). Plain Re-score never calls a model and stays free. The full pipeline and Re-scrape run this file WITH --confirm (package 14, owner
decision 2026-11-23), after discovery / enrichment and before scoring, so the same run scores the new ads with their class. No limit is in code: an omitted
--max-usd / --max-ads is read from Settings (runLimitUsd, runLimitAds); if either is not set, nothing is sent and the output says "run limit not set in Settings".
Re-scrape passes the remainder of its one shared run budget (run_budget.py) and processes this run's ads first, then the backlog, strongest first.
A standalone run is a manual AI task; inside the pipeline the trigger the pipeline set is kept (a pipeline step is an automatic task, so the gate
refuses it while automation is off: that stop is counted like any other).

Limits (stop points, never a silent wait): --max-usd (per-call worst case counted against it) and --max-ads. When one is hit,
or the AI gate refuses, or 3 calls in a row fail, classifying stops; the ads left stay "not available" and the run record and the console say how many.
A provider failure never fails the run (exit 0): the ad stays without an entry and is retried next time.

What is sent per ad: the ad's title and description (e-mail addresses and phone numbers in the ad text masked, redact.mask_ad_contacts) and the closed
lists (role names, competency ids and definitions). NO candidate data, no notes, links or source URL. An ad whose raw text carries the owner's own
identifier is refused, and every outgoing prompt is scanned for the owner's identifiers (fail closed). The reply is stored raw under the classification key
(ad quotes only); code anchors it on every read. Existing entries are never changed, except an unanchored one replaced by its retry.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DATA_DIR = Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data")  # tests point it at a temp folder
for sub in ("cv_analysis", "llm", "job_scoring", "job_discovery"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import ai_gate  # noqa: E402
import ai_selection  # noqa: E402
import backlog_rows  # noqa: E402
import enrich_jobs  # noqa: E402
import job_history  # noqa: E402
import kept_ads  # noqa: E402
import manual_jobs  # noqa: E402
import paid_journal  # noqa: E402
import pasted_descriptions  # noqa: E402
import pipeline_lock  # noqa: E402
import role_class  # noqa: E402
import run_budget
import same_posting  # noqa: E402
import regional_scoring  # noqa: E402
import row_state  # noqa: E402
from atomic_write import write_text_atomic  # noqa: E402
from calibration.prelabel import owner_in_text, owner_leaks  # noqa: E402
from llm_client import GuardrailRefused, LlmUnavailable, complete_json, preflight, service_tier_for  # noqa: E402
from match_engine import fit3  # noqa: E402
from redact import mask_ad_contacts  # noqa: E402

JOBS_PATH = DATA_DIR / "jobs" / "discovered_jobs.json"
PROFILE_PATH = DATA_DIR / "profile" / "candidate-profile.json"
INTELLIGENCE_PATH = DATA_DIR / "intelligence" / "candidate-intelligence.json"
FEATURE = "fit3-classify"
SCORED_PATH = DATA_DIR / "jobs" / "scored_jobs.json"  # read for the order of the work only
CONSECUTIVE_FAILURES_STOP = 3  # the same systemic-failure stop CareerPulse (app/main.py) and JobOps (score-jobs.ts) use
UPPER_CHARS_PER_TOKEN = 3.0
KEEP_BACKUPS = 3
FILE_MODE = 0o600
RETRIES_NAME = "fit3-retries.json"  # beside fit3.json: per classification key, how many times an unusable answer was asked for again


# --- which ads --------------------------------------------------------------------------------------------------------------------------------------
def scoring_rows(jobs_path: Path, manual_path: Path, kept_path: Path) -> list[dict]:
    """The rows a scoring run scores, assembled as run_scoring does (list, hand-entered jobs, registered kept ads); read only."""
    discovered = json.loads(jobs_path.read_text(encoding="utf-8")) if jobs_path.exists() else {"jobs": []}
    jobs = discovered.get("jobs") if isinstance(discovered, dict) else discovered
    jobs = manual_jobs.with_manual(list(jobs or []), manual_jobs.load(manual_path))
    rows = kept_ads.with_kept(jobs, job_history.ledger_path(jobs_path), kept_path)
    # The owner's pasted / employer text is the ad text (package 12/13), as in run_scoring: the class is asked for and keyed on it.
    pasted_descriptions.apply(rows, ads=pasted_descriptions.load(pasted_descriptions.path_for(jobs_path)))
    return rows


def read_store(path: Path) -> tuple[dict, dict]:
    """(whole document, its entries), with the journal of paid answers over the file."""
    doc, entries = _read_file(path)
    paid_journal.overlay(path, entries)  # master: the database's entries replace whatever the frozen file held
    return doc, entries


def _read_file(path: Path) -> tuple[dict, dict]:
    """The file alone. A missing file is empty; an unreadable one raises so that nothing is ever written over it."""
    flag = paid_journal.master_flag(path)
    if flag:  # master: the database holds the whole document, the frozen file is never read
        doc = paid_journal._master().answers_read(path, flag)
        doc.setdefault("version", 1)
    elif not path.exists():
        return {"version": 1, "entries": {}}, {}
    else:
        doc = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(doc, dict) or not isinstance(doc.get("entries") or {}, dict):
        raise ValueError("fit3.json has an unknown shape")
    doc.setdefault("entries", {})
    return doc, doc["entries"]


def retries_path(store_path: Path) -> Path:
    return store_path.with_name(RETRIES_NAME)


def read_retries(path: Path) -> dict:
    """{classification key: {"count": n, "lastAt": iso}}: the unusable answers asked for again. A missing or unreadable file is empty."""
    try:
        found = json.loads(path.read_text(encoding="utf-8")).get("retries")
    except (OSError, ValueError, AttributeError):
        return {}
    return {k: v for k, v in found.items() if isinstance(k, str) and isinstance(v, dict)} if isinstance(found, dict) else {}


def record_retries(path: Path, keys: set[str]) -> None:
    """Count one more retry for each key (an answer came back; if it is unusable again, the Settings number decides whether it is asked a third time). Atomic, mode 600."""
    if not keys:
        return
    retries = read_retries(path)
    stamp = datetime.now(timezone.utc).isoformat()
    for key in keys:
        retries[key] = {"count": int((retries.get(key) or {}).get("count") or 0) + 1, "lastAt": stamp}
    write_text_atomic(path, json.dumps({"version": 1, "retries": retries}, ensure_ascii=False), FILE_MODE)


def share_classes(rows: list[dict], entries: dict, roles: dict, comps: list[dict], pool) -> tuple[dict, set[str]]:
    """({key: entry}, the keys to replace): a class paid for on one copy of a posting is the other copies' class (owner decision 2026-12-06).
    Call inside fit3.production_candidate()."""
    def anchored(entry, row) -> bool:
        return isinstance(entry, dict) and isinstance(entry.get("reply"), dict) and bool(
            fit3.anchor(entry["reply"], row.get("description") or "", roles, comps, row.get("title") or "")["role"].get("class"))

    new, replace = {}, set()
    for row in rows:
        if not (row.get("description") or "").strip():
            continue
        copies = pool.siblings(row)
        if not copies:
            continue
        key = fit3.classification_key(row, roles, comps)
        own = entries.get(key)
        if anchored(own, row):
            continue
        theirs = [e for c in copies if isinstance(e := entries.get(fit3.classification_key(c, roles, comps)), dict) and isinstance(e.get("reply"), dict)]
        good = next((e for e in theirs if anchored(e, row)), None)
        if good:
            new[key] = good
            if own is not None:
                replace.add(key)
        elif own is None and theirs:
            new[key] = theirs[0]
    return new, replace


def plan(rows: list[dict], entries: dict, roles: dict, comps: list[dict], retries: dict | None = None, max_retries: int = 0) -> dict:
    """Group the scoring rows. Call inside fit3.production_candidate(): the key carries the prompt version.

    todo: [(key, row)] one per key: no entry at all, or an entry whose role did not anchor and that may still be asked again (`retry`).
    anchoringFailed: ids that have an entry but no anchored class and are not asked again. retry: the keys of such an entry asked again: fewer than
    `max_retries` retries (Settings classifyRetries) were made for the key (`retries`: the counts of fit3-retries.json), so a second unusable answer ends it.
    Not asked about: a closed ad, a row this run did not find (no model call for those, as everywhere; the backlog pass's rows carry the mark that lifts
    that, `row_state.no_paid_call`), an ad with no text."""
    out = {"todo": [], "anchoringFailed": [], "retry": set(), "noText": 0, "skipped": 0, "classed": 0}
    seen: set[str] = set()
    postings: set[str] = set()
    retries = retries or {}
    for row in rows:
        if row_state.no_paid_call(row):
            out["skipped"] += 1
            continue
        text = row.get("description") or ""
        if not text.strip():
            out["noText"] += 1
            continue
        key = fit3.classification_key(row, roles, comps)
        entry = entries.get(key)
        if isinstance(entry, dict) and isinstance(entry.get("reply"), dict):
            cls = fit3.anchor(entry["reply"], text, roles, comps, row.get("title") or "")["role"].get("class")
            if cls:
                out["classed"] += 1
            elif int((retries.get(key) or {}).get("count") or 0) < max_retries:
                if key not in seen and not same_posting.paid_keys(row) & postings:
                    seen.add(key)
                    postings |= same_posting.paid_keys(row)
                    out["retry"].add(key)
                    out["todo"].append((key, row))
            else:
                out["anchoringFailed"].append(str(row.get("jobId")))
        elif key not in seen and not same_posting.paid_keys(row) & postings:
            seen.add(key)
            postings |= same_posting.paid_keys(row)  # one copy of a posting is asked; the others get its answer
            out["todo"].append((key, row))
    return out


def posting_for_prompt(row: dict) -> tuple[dict, dict]:
    """Only what the prompt may carry: id, title and the ad text with third-party contacts masked. Never a note, link, source URL or company."""
    text, masked = mask_ad_contacts(row.get("description") or "")
    return {"id": str(row.get("jobId") or ""), "title": row.get("title") or "", "description": text}, masked


# --- estimate -----------------------------------------------------------------------------------------------------------------------------------------
def estimate(todo: list[tuple[str, dict]], profile: dict, roles: dict, comps: list[dict], max_ads: int, max_usd: float) -> dict:
    """Builds the prompts (nothing is sent), scans them, prices them. Returns counts, the ads that would go, and the budget lines."""
    selection = ai_selection.read()["selection"] or {}
    name, model = selection.get("provider"), selection.get("model")
    price = ai_gate.classify(name, model, selection.get("baseUrl") or None, tier=service_tier_for(name)) if name and model else {"priceKnown": False}
    refused, send, chars = [], [], []
    for key, row in todo:
        posting, _ = posting_for_prompt(row)
        prompt = fit3.build_prompt(posting, roles, comps)
        # The owner's own identifier in the raw text is never "masked away": the ad is refused. The scan then runs on the masked prompt.
        if owner_in_text(f"{row.get('title') or ''}\n{row.get('description') or ''}", profile) or owner_leaks(prompt, profile):
            refused.append(str(row.get("jobId")))
            continue
        send.append((key, row))
        chars.append(len(prompt))
    beyond = max(0, len(send) - max_ads)
    send, chars = send[:max_ads], chars[:max_ads]
    cost = worst = None
    if price.get("priceKnown"):
        out_tokens = int(enrich_jobs.reasoning_options(model).get("max_completion_tokens") or selection.get("maxTokens") or ai_selection.DEFAULTS["maxTokens"])
        cost = round(sum(chars) / 4 * price["inputPerMTok"] / 1e6, 4)  # input-only floor
        worst = round((sum(chars) / UPPER_CHARS_PER_TOKEN * price["inputPerMTok"] + len(chars) * out_tokens * price["outputPerMTok"]) / 1e6, 4)
    settings = ai_gate.load_settings()
    totals = ai_gate.totals(None, settings)
    return {"send": send, "privacyRefused": refused, "beyondAdLimit": beyond, "provider": name, "model": model, "priceKnown": bool(price.get("priceKnown")),
            "inputOnlyUsd": cost, "worstCaseUsd": worst, "maxUsd": max_usd,
            "budget": {"dailyLimit": settings.get("dailyLimit"), "monthlyLimit": settings.get("monthlyLimit"),
                       "dailySpent": totals["today"]["cost"], "monthlySpent": totals["thisMonth"]["cost"]}}


def describe(groups: dict, est: dict | None, max_ads: int) -> list[str]:
    lines = [f"ads with text and no Fit 3 entry (would be classified): {len(groups['todo'])}",
             f"ads whose entry exists but whose role did not anchor (not called again): {len(groups['anchoringFailed'])}"
             + (f"; asked once more: {len(groups['retry'])}" if groups.get("retry") else ""),
             f"already classified: {groups['classed']}; no text: {groups['noText']}; closed or not found by the last run (no model call): {groups['skipped']}"]
    if est is None:
        return lines
    lines.append(f"model: {est['provider']}/{est['model']}" if est["provider"] else "model: none selected")
    if est["privacyRefused"]:
        lines.append(f"privacy scan: {len(est['privacyRefused'])} ads hit it and are NOT sent (ids: {', '.join(est['privacyRefused'])})")
    if est["beyondAdLimit"]:
        lines.append(f"over the {max_ads}-ad limit, left for the next run: {est['beyondAdLimit']}")
    if not est["priceKnown"]:
        lines.append("estimated cost: unknown (no price for this model)")
    else:
        lines.append(f"estimated cost: input-only floor ${est['inputOnlyUsd']:.4f}, worst case ${est['worstCaseUsd']:.4f} for {len(est['send'])} calls; cap ${est['maxUsd']:.2f}")
    b = est["budget"]
    lines.append(f"budget: today {b['dailySpent']:.4f} of {b['dailyLimit']}; this month {b['monthlySpent']:.4f} of {b['monthlyLimit']}")
    return lines


# --- the paid run ----------------------------------------------------------------------------------------------------------------------------------
class Guard(enrich_jobs.SpendGuard):
    """SpendGuard counts the `enrichment` feature; this run's calls are `fit3-classify`."""

    def spent(self) -> float:
        rows = ai_gate.read_ledger()
        started = {r.get("id") for r in rows if r.get("type") == "call" and r.get("feature") == FEATURE and r.get("decision") == "allowed"
                   and datetime.fromisoformat(r["ts"]) >= self.started_at}
        return sum(float(r.get("cost") or 0) for r in rows if r.get("type") == "result" and r.get("id") in started)


def run(send: list[tuple[str, dict]], profile: dict, roles: dict, comps: list[dict], guard: Guard, provider, model, *, complete=complete_json,
        on_answer=None) -> dict:
    """One gated call per ad, in order; `on_answer(key, row, entry)` saves each answer before the next call.
    Returns {"entries": {key: entry}, "failed": {...}, "stopped": reason | None, "left": n, "calls": n}."""
    entries, failed, calls, consecutive, stopped = {}, {}, 0, 0, None
    for index, (key, row) in enumerate(send):
        posting, _ = posting_for_prompt(row)
        # Masking would hide the owner's own phone or e-mail from the scan below: the raw text is checked here too, and such an ad is not sent.
        if owner_in_text(f"{row.get('title') or ''}\n{row.get('description') or ''}", profile):
            failed["privacyRefused"] = failed.get("privacyRefused", 0) + 1
            continue

        def gated(prompt, schema=None, model=None, provider=None, _row=row):
            if owner_leaks(prompt, profile):  # last check on the very text that leaves
                raise GuardrailRefused("privacy scan hit on an outgoing request")
            worst = guard.reserve(prompt)
            try:
                return complete(prompt, schema=schema, model=model, provider=provider)
            finally:
                guard.release(worst)

        try:
            calls += 1
            reply = fit3.classify(posting, confirmed=True, provider=provider, model=model, complete=gated, roles=roles, comps=comps)
        except GuardrailRefused as exc:
            calls -= 1
            if "privacy" in str(exc):
                failed["privacyRefused"] = failed.get("privacyRefused", 0) + 1
                continue
            stopped = f"stopped: {exc}"  # the cap, or a daily / monthly limit of the AI gate: a stop point, nothing waits
            return {"entries": entries, "failed": failed, "stopped": stopped, "left": len(send) - index, "calls": calls}
        except Exception as exc:  # a provider or reply failure is counted; the ad stays unclassified and is retried next time
            name = type(exc).__name__
            failed[name] = failed.get(name, 0) + 1
            consecutive += 1
            if consecutive >= CONSECUTIVE_FAILURES_STOP:
                stopped = f"stopped: {consecutive} calls in a row failed"
                return {"entries": entries, "failed": failed, "stopped": stopped, "left": len(send) - index - 1, "calls": calls}
            continue
        consecutive = 0
        entries[key] = {"reply": reply, "answers": None}
        if on_answer:
            try:
                on_answer(key, row, entries[key])
            except OSError:  # nothing more is bought that could not be kept
                return {"entries": entries, "failed": failed, "stopped": "stopped: a paid answer could not be written to disk",
                        "left": len(send) - index - 1, "calls": calls}
    return {"entries": entries, "failed": failed, "stopped": stopped, "left": 0, "calls": calls}


def merge_into_store(path: Path, new_entries: dict, replace: set[str] | frozenset = frozenset()) -> int:
    """Add entries to fit3.json and fold the journal in: atomic, mode 600, existing entries and top-level keys untouched, except an unanchored entry named
    in `replace` (its retry). A copy of the file is kept first (the last few). Returns how many of `new_entries` the file did not hold."""
    stored = _read_file(path)[1]
    doc, entries = read_store(path)
    added = {k: v for k, v in new_entries.items() if k not in stored or k in replace}
    journal = paid_journal.path_for(path)
    flag = paid_journal.master_flag(path)
    if flag:  # master: one transaction (the database snapshot before a Recalculate replaces the file copies)
        paid_journal._master().answers_put(path, flag, added, extras={"promptVersion": doc.get("promptVersion", fit3.PROMPT_VERSION), "layoutVersion": fit3.LAYOUT_VERSION, "version": doc.get("version", 1)})
        return len(added)
    if not added and not journal.exists():
        return 0
    if path.exists():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        backup = path.with_name(f"{path.name}.bak-pre-classify-{stamp}")
        write_text_atomic(backup, path.read_text(encoding="utf-8"), FILE_MODE)
        for old in sorted(path.parent.glob(f"{path.name}.bak-pre-classify-*"))[:-KEEP_BACKUPS]:
            old.unlink(missing_ok=True)
    doc["entries"] = {**entries, **added}
    doc.setdefault("promptVersion", fit3.PROMPT_VERSION)
    doc["layoutVersion"] = fit3.LAYOUT_VERSION  # informational: not part of the classification key
    write_text_atomic(path, json.dumps(doc, ensure_ascii=False), FILE_MODE)
    paid_journal.clear(journal)  # only after the store holds it all
    return len(added)


def write_run_record(summary: dict) -> None:
    """One Activity record (the run history reads it through an allow-list). A failure to write it never fails the run."""
    try:
        import run_log
        record = run_log.new_record(secrets.token_hex(6), "manual")
        record["orchestrator"] = "classify"
        counts = {**summary, "failedKinds": None}
        record["classification"] = {k: v for k, v in counts.items() if k != "failedKinds"}
        record["status"] = ("failed" if counts["classified"] == 0 and counts["failed"] else "partial" if counts["stopped"] or counts["failed"] or counts["left"] else "ok")
        record["finishedAt"] = run_log.now_iso()
        if counts["stopped"]:
            run_log.add_issue(record, "warning", f"Classification stopped ({counts['stopped']}); {counts['left']} ads left without a class.")
        run_log.save(record)
    except Exception as exc:  # noqa: BLE001
        print(f"run record not written: {type(exc).__name__}", file=sys.stderr)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--jobs", type=Path, default=JOBS_PATH)
    ap.add_argument("--manual", type=Path, default=manual_jobs.MANUAL_PATH)
    ap.add_argument("--kept", type=Path, default=kept_ads.KEPT_PATH)
    ap.add_argument("--profile", type=Path, default=PROFILE_PATH)
    ap.add_argument("--intelligence", type=Path, default=INTELLIGENCE_PATH, help="read for the regional rules only (an excluded ad is not classified)")
    ap.add_argument("--scored", type=Path, default=SCORED_PATH, help="the last scored list, read only to order the work (strongest first)")
    ap.add_argument("--max-usd", type=float, default=None, help="the run's hard stop in US dollars (omitted: Settings runLimitUsd; 0 = used up)")
    ap.add_argument("--max-ads", type=int, default=None, help="at most this many distinct ads (omitted: Settings runLimitAds; 0 = used up)")
    ap.add_argument("--confirm", action="store_true", help="make the paid calls (without it: estimate only)")
    ap.add_argument("--rescrape", action="store_true", help="a step of Re-scrape: it writes the run's one record, this file writes none")
    run_budget.add_args(ap)
    args = ap.parse_args(argv)
    if (args.max_usd is not None and args.max_usd < 0) or (args.max_ads is not None and args.max_ads < 0):
        print("--max-usd and --max-ads must not be negative", file=sys.stderr)
        return 2
    try:
        return _main(args)
    except Exception as exc:  # noqa: BLE001  a step in a pipeline run must never fail it; the cause is named, not hidden
        print(f"classification: skipped, {type(exc).__name__}: {str(exc)[:160]}")
        print(run_budget.summary_line("classification", candidates=0, classified=0, failed=0, privacyRefused=0, left=0, waiting=None, stopped=run_budget.STOP_NOT_SENT,
                                      anchoringFailed=0, spentUsd=0.0))
        return 0


def _finish(args, summary: dict) -> int:
    """The one summary line (the orchestrator reads it) and, outside Re-scrape, the run's own Activity record."""
    if not args.rescrape:
        write_run_record(summary)
    if getattr(args, "below_line", None) is not None:
        summary = {**summary, "belowLine": args.below_line}
    print(run_budget.summary_line("classification", **{k: v for k, v in summary.items() if k != "failedKinds"}))
    return 0


def _empty_summary(candidates: int, left: int, stopped: str | None, anchoring: int, limits: run_budget.Limits) -> dict:
    return {"candidates": candidates, "classified": 0, "failed": 0, "failedKinds": {}, "privacyRefused": 0, "left": left, "waiting": left,
            "stopped": stopped, "anchoringFailed": anchoring, "spentUsd": 0.0, "capUsd": limits.usd, "maxAds": limits.ads}


def _preferences(path: Path) -> dict:
    """jobFitPreferences of the intelligence file; {} when it cannot be read (the regional rules are then dormant)."""
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("jobFitPreferences") or {}
    except (OSError, ValueError, AttributeError):
        return {}


def _main(args) -> int:
    lock = pipeline_lock.acquire()
    if lock is None:
        print(pipeline_lock.BUSY_MESSAGE, file=sys.stderr)
        return pipeline_lock.EXIT_LOCKED
    try:
        store_path = role_class.store_path()
        if args.confirm:
            merge_into_store(store_path, {})  # the journal of a killed run, folded in first
        _, entries = read_store(store_path)
        with fit3.production_candidate():
            roles, comps = fit3.load_roles(), fit3.closed_competencies("product")
            # the backlog pass also offers the ledger-only ads of the Active list (owner decision 2026-11-28)
            rows = [*scoring_rows(args.jobs, args.manual, args.kept), *backlog_rows.for_group(args.group, args.jobs, args.backlog_ids)]
            first = run_budget.read_only_ids(args.protected_ids) or set()
            rows += backlog_rows.protected_rows(args.group, args.jobs, args.protected_ids, {str(r.get("jobId")) for r in rows})
            if args.group == "protected":  # the owner's ads are asked about even when this run did not find them
                rows = [{**r, row_state.BACKLOG_MARK: True} if str(r.get("jobId")) in first else r for r in rows]
            retry_path = retries_path(store_path)
            pool = same_posting.pool(rows, args.jobs)
            shared, replaced = share_classes(rows, entries, roles, comps, pool)
            if shared and args.confirm:
                merge_into_store(store_path, shared, replaced)  # free: nothing is sent
            entries = {**entries, **shared}
            groups = plan(rows, entries, roles, comps, read_retries(retry_path), ai_gate.classify_retries())
            prefs = _preferences(args.intelligence)
            if prefs:  # the regional rules exclude an ad (US on-site and the like): no paid call is made for it
                groups["todo"] = [item for item in groups["todo"] if not regional_scoring.excluded_before_paid_step(item[1], prefs)]
            limits = run_budget.resolve_limits(args.max_usd, args.max_ads)
            prior = run_budget.prior_view(args.scored)
            if args.group:  # one priority pass of Re-scrape: only its ads are candidates, and only they are counted as waiting
                groups["todo"] = [item for item in groups["todo"] if run_budget.in_group(item[1], args.group, prior, args.run_start, run_budget.read_only_ids(args.protected_ids))]
            only = run_budget.read_only_ids(args.only_ids)  # the fit line (job-ops first): an ad below it is left for a later run, counted apart and never as waiting
            args.below_line = None
            if only is not None:
                kept = [item for item in groups["todo"] if str(item[1].get("jobId")) in only]
                args.below_line = len(groups["todo"]) - len(kept)
                groups["todo"] = kept
            if not groups["todo"]:
                print("\n".join(describe(groups, None, limits.ads)))
                print("classification: nothing to classify")
                print(run_budget.summary_line("classification", candidates=0, classified=0, failed=0, privacyRefused=0, left=0, waiting=0, stopped=None,
                                              anchoringFailed=len(groups["anchoringFailed"]), spentUsd=0.0,
                                              **({"belowLine": args.below_line} if args.below_line is not None else {})))
                return 0
            # This run's ads first, then the backlog; strongest first inside each (a stable sort keeps the file order among equals).
            groups["todo"].sort(key=lambda item: run_budget.order_key(item[1], prior, args.run_start))
            profile = json.loads(args.profile.read_text(encoding="utf-8")) if args.profile.exists() else None
            if not profile:
                print("\n".join(describe(groups, None, limits.ads)))
                print("classification: skipped, no profile on disk, so the privacy scan cannot run; nothing was sent")
                return _finish(args, _empty_summary(len(groups["todo"]), len(groups["todo"]), run_budget.STOP_NOT_SENT, len(groups["anchoringFailed"]), limits))
            if limits.stop:
                print("\n".join(describe(groups, None, limits.ads)))
                print("classification: run limit not set in Settings; nothing was sent" if limits.stop == run_budget.STOP_UNSET
                      else f"classification: stopped, {limits.stop}; nothing was sent")
                return _finish(args, _empty_summary(len(groups["todo"]), len(groups["todo"]), limits.stop, len(groups["anchoringFailed"]), limits))
            ids = [str(row.get("jobId")) for _, row in groups["todo"]]
            selected, over_limit = run_budget.trim(ids, limits.ads, run_budget.read_counted(args.counted_ids))
            chosen = set(selected)
            todo = [item for item in groups["todo"] if str(item[1].get("jobId")) in chosen]
            est = estimate(todo, profile, roles, comps, max(1, len(todo)), limits.usd)
            print("\n".join(describe({**groups, "todo": todo}, est, limits.ads)))
            if over_limit:
                print(f"over the ads limit, left for the next run: {len(over_limit)}")
            if not args.confirm:
                print(f"nothing sent: {len(groups['todo'])} new ads wait for a class. Classify them: "
                      f".venv/bin/python python/job_scoring/classify_new.py --confirm   (limits from Settings; then Re-score)")
                return 0
            if not est["priceKnown"] or not est["send"]:
                print("classification: nothing sent" + ("" if est["priceKnown"] else " (no price for this model)"))
                # No price: every ad waits. Every ad refused by the privacy scan: they are never sent, so none waits for a limit.
                waiting = (len(groups["todo"]) if not est["priceKnown"] else len(over_limit))
                summary = _empty_summary(len(groups["todo"]), waiting, run_budget.STOP_NOT_SENT if not est["priceKnown"] else None, len(groups["anchoringFailed"]), limits)
                return _finish(args, {**summary, "privacyRefused": len(est["privacyRefused"]), "refusedIds": est["privacyRefused"]})
            os.environ.setdefault(ai_gate.TRIGGER_ENV, ai_gate.MANUAL)  # a standalone run is manual; a pipeline step keeps the trigger it was given
            base = enrich_jobs.make_guard(limits.usd, est["provider"], est["model"])
            guard = Guard(base.cap, base.price, base.max_output)
            with ai_gate.context(feature=FEATURE):
                decision = preflight(max(len(fit3.build_prompt(posting_for_prompt(r)[0], roles, comps)) for _, r in est["send"]), est["provider"], est["model"])
            counted: set[str] = set()  # retries already on disk
            if not decision.allowed:
                ai_gate.record_refused(decision, skipped=len(est["send"]))
                result = {"entries": {}, "failed": {}, "stopped": f"stopped: AI gate refused: {decision.reason}", "left": len(est["send"]), "calls": 0}
            else:
                def save(key, row, entry):
                    """The answer, and for a retry its count (the copies of the posting too), on disk before the next call."""
                    paid_journal.append(paid_journal.path_for(store_path), {"key": key, "entry": entry, "replace": key in groups["retry"]})
                    if key in groups["retry"]:
                        keys = {key, *(fit3.classification_key(c, roles, comps) for c in pool.siblings(row))} - counted
                        record_retries(retry_path, keys)
                        counted.update(keys)

                result = run(est["send"], profile, roles, comps, guard, est["provider"], est["model"], on_answer=save)
            asked = groups["retry"] & set(result["entries"])  # an answer came back for an unusable entry: one retry used, whatever the new answer is
            added = merge_into_store(store_path, result["entries"], asked)  # whatever was paid for is kept, also after a stop
            by_key = {key: row for key, row in est["send"]}
            record_retries(retry_path, (asked | {fit3.classification_key(c, roles, comps) for k in asked for c in pool.siblings(by_key[k])}) - counted)
            if result["entries"]:
                shared, replaced = share_classes(rows, read_store(store_path)[1], roles, comps, pool)
                merge_into_store(store_path, shared, replaced)
            waiting = result["left"] + est["beyondAdLimit"] + len(over_limit)
            stopped = run_budget.stop_code(result["stopped"]) or (run_budget.STOP_RUN_ADS if over_limit else None)
            summary = {"candidates": len(groups["todo"]), "classified": added, "failed": sum(result["failed"].values()), "failedKinds": result["failed"],
                       "privacyRefused": len(est["privacyRefused"]), "refusedIds": est["privacyRefused"], "left": waiting, "waiting": waiting,
                       "stopped": stopped, "anchoringFailed": len(groups["anchoringFailed"]), "spentUsd": round(guard.spent(), 4),
                       "capUsd": limits.usd, "maxAds": limits.ads}
            print("classes are in fit3.json; run Re-score to apply them" + (f"; {waiting} ads stay 'not available' ({stopped})" if waiting else ""))
            return _finish(args, summary)
    finally:
        lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
