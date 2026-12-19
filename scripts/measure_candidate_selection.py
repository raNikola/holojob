#!/usr/bin/env python3
"""List-cleanup brief, item 1: which ads were candidates of each paid step in a Re-scrape, and why the rest of the Active list was not.

Read only. No model call, no network, no write, no copy of data: the real files are opened in place and only counts, ad ids and rule names
are printed (no text, no field values). The Active list is the screen's own code (`scripts/list-active-groups.js`, as in `measure_list_tiers.py`).

The selection rules are not re-implemented where the code exposes them: classification is `classify_new.plan` (called on one ad at a time) and
`run_budget.in_group`; reading is the same helpers `enrich_jobs` uses (`pasted_descriptions.effective`, `row_state.not_found`,
`outside_allowed_before_enrichment`, `run_budget.is_blocked`) with the class test of `_plan_rescrape` (it has no per-ad function; those few lines are
mirrored here and marked). The engine fill plan (`ShadowEngine.plan`) read a scratch scoring that no longer exists, so the engine is NOT replayed:
it is taken from the run record and from the answers now on the rows, and marked as such.

State of the run, as the steps saw it (Re-scrape starts the passes new, existing, backlog in that order; `scored_jobs.json` is written only by the last step):
  prior view   the scored list's pre-re-score backup of the run's last step (= `scored_jobs.json` all through the run)
  class store  at the start of the run and after the "new" classification pass: the pre-merge copies `fit3.json.bak-pre-classify-<ts>`; at the end: `fit3.json`
  run start    the run record's `startedAt` (what `--run-start` carried)
A replay is checked against the run record (`paid.groups`): where it differs, the difference is printed, not adjusted away.

Usage: .venv/bin/python scripts/measure_candidate_selection.py [--run RUN.json] [--active-json FILE]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
os.environ.setdefault("HOLOJOB_AI_DIR", str(DATA / "ai"))
sys.path.insert(0, str(ROOT / "scripts"))
for sub in ("cv_analysis", "llm", "job_scoring", "job_discovery"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import classify_new  # noqa: E402
import enrich_jobs  # noqa: E402
import measure_list_tiers as tiers  # noqa: E402
import pasted_descriptions  # noqa: E402
import row_state  # noqa: E402
import run_budget  # noqa: E402
from match_engine import fit3  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

JOBS = DATA / "jobs" / "discovered_jobs.json"
SCORED = DATA / "jobs" / "scored_jobs.json"
MANUAL = DATA / "jobs" / "manual_jobs.json"
KEPT = DATA / "jobs" / "rescored_kept.json"
INTELLIGENCE = DATA / "intelligence" / "candidate-intelligence.json"
CACHE = DATA / "cache"
AUTO = DATA / "backups" / "auto" / "scored_jobs.json"
RUN = DATA / "analytics" / "runs" / "20261127T212521Z-1925cb2eea03.json"
STORE_START = CACHE / "fit3.json.bak-pre-classify-20261127T214035Z"      # before the first merge of the run
STORE_AFTER_NEW = CACHE / "fit3.json.bak-pre-classify-20261127T220912Z"  # after the "new" pass, before the backlog pass
STORE_END = CACHE / "fit3.json"

RULES = [
    ("classification", "all", "classify_new.py plan(): no model call for a closed ad, a row this run did not find, an ad with an empty text, an ad whose class store "
                             "entry anchors (or whose entry exists but anchors no class: never asked again), or a second ad with the same key (one call per key). "
                             "Rows offered: scoring_rows() = the job list + hand-entered + registered kept ads, NOT the ledger rows run_scoring adds."),
    ("classification", "new", "plan() todo AND run_budget.in_group(new): firstSeen >= the run's startedAt"),
    ("classification", "backlog", "plan() todo AND in_group(backlog): any ad not new; then run_budget.trim(runLimitAds) and the USD stop (strongest first)"),
    ("classification", "existing", "no pass: existing is for Strong/Possible ads already classified"),
    ("reading", "all", "enrich_jobs.py _plan_rescrape(): unread (llmFacts fingerprint, ledger facts), found by this run, not outside the allowed locations, "
                       "role class target or adjacent (role_class.label on the store as it is at that moment), not a block settled without reading; "
                       "then trim(runLimitAds) and the USD stop (this run's ads first, then Strong, Possible, not scored, Weak, Blocked)"),
    ("reading", "new", "in_group(new)"),
    ("reading", "existing", "in_group(existing): not new AND tier_rank(prior scored row) in (Strong, Possible)"),
    ("reading", "backlog", "in_group(backlog): not new, any tier"),
    ("engine fill", "all", "only if Settings allowEngineFill; engine_missing.py build(rescrape=True): rows of the scratch scoring with tier Strong or Possible, "
                           "then ShadowEngine.plan(): open, found by this run, llmFacts requirements present (so READ), no cached answer, no confirmed cheap-gate fail; "
                           "trim and the USD stop"),
    ("engine fill", "new / existing / backlog", "in_group on the scratch rows (tier now, not the prior one): new = firstSeen after run start; existing = not new, Strong/Possible; backlog = not new"),
]


def load(path: Path):
    return read_store(path)


def store_entries(path: Path) -> dict:
    return (load(path) or {}).get("entries") or {}


def sample(ids, n=3):
    ids = sorted(ids)
    return ", ".join(ids[:n]) + (" ..." if len(ids) > n else "")


def table(title, rows):
    print(f"\n{title}")
    for count, reason, ids in rows:
        print(f"  {count:5}  {reason}" + (f"   e.g. {sample(ids)}" if ids else ""))


def by_reason(pairs):
    out = defaultdict(list)
    for job_id, reason in pairs:
        out[reason].append(job_id)
    return [(len(v), k, v) for k, v in sorted(out.items(), key=lambda kv: -len(kv[1]))]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", type=Path, default=RUN)
    ap.add_argument("--active-json")
    ap.add_argument("--prior", type=Path, default=None, help="the scored list as it was during the run (default: the newest pre-re-score backup)")
    args = ap.parse_args()

    record = load(args.run)
    run_start = record["startedAt"]
    recorded = (record.get("paid") or {}).get("groups") or {}
    prior_path = args.prior or sorted(AUTO.glob("*-pre-rescore.json"))[-1]
    prior = run_budget.prior_view(prior_path)
    scored = {str(r["jobId"]): r for r in load(SCORED)["jobs"]}
    active = tiers.active_groups(args.active_json)
    active_group = {i: g for i, g in active}
    prefs = (load(INTELLIGENCE).get("jobFitPreferences")) or {}

    jobs_doc = load(JOBS)
    view = jobs_doc["jobs"] if isinstance(jobs_doc, dict) else jobs_doc
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(JOBS))
    effective = {str(j["jobId"]): pasted_descriptions.effective(j, overlay) for j in view}
    step_rows = classify_new.scoring_rows(JOBS, MANUAL, KEPT)  # what classification is offered
    step_by_id = {str(r.get("jobId")): r for r in step_rows}

    print("== Rules (file and function)")
    for step, group, rule in RULES:
        print(f"  {step:15} {group:22} {rule}")
    print(f"\nrun {record['runId']} started {run_start[:19]}; prior view: {prior_path.name}; limits {record['paid']['limits']}, "
          f"spent {record['paid']['spentUsd']}, waiting {record['paid']['waiting']}")
    new_ids = {i for i, j in step_by_id.items() if run_budget.first_seen_after(j, run_start)}
    print(f"new ads (firstSeen >= run start) among the {len(step_rows)} rows classification is offered: {len(new_ids)}  (run record: import.new = {record['import']['new']})")
    print(f"ads of the Active list: {len(active)}; in the job list {sum(1 for i in active_group if i in effective)}, "
          f"offered to classification {sum(1 for i in active_group if i in step_by_id)}, ledger-only rows (scored by run_scoring only) "
          f"{sum(1 for i in active_group if i not in step_by_id)}")

    roles_comps = None
    with fit3.production_candidate():
        roles, comps = fit3.load_roles(), fit3.closed_competencies("product")
        s_start, s_mid, s_end = store_entries(STORE_START), store_entries(STORE_AFTER_NEW), store_entries(STORE_END)

        def class_of(job: dict, entries: dict) -> str:
            """The role class of an ad under a class store (fit3.role_labels on a copy, as role_class.label does)."""
            copy = dict(job)
            fit3.role_labels([copy], entries, roles, comps)
            return copy["roleClass"]

        def outcome(row: dict, entries: dict) -> str:
            g = classify_new.plan([row], entries, roles, comps)
            if g["skipped"]:
                return "closed" if row.get("isClosed") else "not found by this run"
            if g["noText"]:
                return "no text"
            if g["classed"]:
                return "classed (a stored answer under the same key)"
            if g["anchoringFailed"]:
                return "anchoring failed (an entry exists, no class anchors; never asked again)"
            return "todo"

        def todo_of(entries: dict, group: str) -> tuple[set, dict]:
            """(ids that classification of `group` would have asked about, outcome per id), duplicate keys removed in file order as plan() does."""
            outs, seen, todo = {}, set(), set()
            for row in step_rows:
                i = str(row.get("jobId"))
                out = outcome(row, entries)
                if out == "todo":
                    key = fit3.classification_key(row, roles, comps)
                    if key in seen:
                        out = "same key as another ad in this pass (one call per key)"
                    else:
                        seen.add(key)
                        if run_budget.in_group(row, group, prior, run_start):
                            todo.add(i)
                        else:
                            out = f"todo, but another group's pass ({'backlog' if group == 'new' else 'new'})"
                outs[i] = out
            return todo, outs

        cls_new, out_new = todo_of(s_start, "new")
        cls_back, out_back = todo_of(s_mid, "backlog")

        # reading replay (mirrors enrich_jobs.enrich() pending loop and _plan_rescrape(); see the module docstring)
        def unread_at_start(i: str) -> bool:
            before = prior.get(i)
            return before is None or ((before.get("llmFacts") or {}).get("_fingerprint") is None)

        def reading_state(i: str, entries: dict, group: str) -> str:
            job = effective[i]
            if not unread_at_start(i):
                return "already read before the run"
            if row_state.not_found(job):
                return "not found by this run (no call)"
            if enrich_jobs.outside_allowed_before_enrichment(job, prefs):
                return "outside the allowed locations (settled without reading)"
            cls = class_of(job, entries)
            before = prior.get(i)
            settled = run_budget.is_blocked(before) and not ((before or {}).get("llmFacts") or {}).get("_fingerprint")  # mirrors _plan_rescrape
            if cls not in ("target", "adjacent") or settled:
                return f"class '{cls}': reading takes Target / Adjacent only" if cls not in ("target", "adjacent") else "blocked in the prior view (settled block)"
            if not run_budget.in_group(job, group, prior, run_start):
                return f"another pass ({'new' if i in new_ids else 'not new'})"
            return "candidate"

        read_new = {i for i in effective if reading_state(i, s_mid, "new") == "candidate"}
        read_exist = {i for i in effective if i not in read_new and reading_state(i, s_mid, "existing") == "candidate"}
        read_back = {i for i in effective if i not in read_new | read_exist and reading_state(i, s_end, "backlog") == "candidate"}

    print("\n== 0. Replay against the run record (candidates per step and group)")
    def rec(group, step):
        return (recorded.get(group, {}).get(step) or {}).get("candidates")
    for label, mine, group, step in (("classification new", len(cls_new), "new", "classification"), ("classification backlog", len(cls_back), "backlog", "classification"),
                                     ("reading new", len(read_new), "new", "reading"), ("reading existing", len(read_exist), "existing", "reading"),
                                     ("reading backlog", len(read_back), "backlog", "reading")):
        print(f"   {label:24} replay {mine:4}   run record {rec(group, step)}")
    for group in ("new", "existing", "backlog"):
        eng = recorded.get(group, {}).get("engine") or {}
        print(f"   engine {group:17} not replayed; run record: candidates {eng.get('candidates')}, done {eng.get('done')}, waiting {eng.get('waiting')}, stopped {eng.get('stopped')}")
    waiting_reading = (recorded.get("backlog", {}).get("reading") or {}).get("waiting")
    unread_back = {i for i in read_back if (scored.get(i) or {}).get("aiEnrichment") == "missing"}
    print(f"   backlog reading still unread now: replay {len(unread_back)}; run record waiting {waiting_reading}")

    # ---- a. Strong, never read -----------------------------------------------------------------------------------------------------------------
    strong = [i for i, g in active if g == "strong"]
    unread = [i for i in strong if (scored.get(i) or {}).get("aiEnrichment") == "missing"]
    print(f"\n== a. Strong ads: {len(strong)}; never read (aiEnrichment missing): {len(unread)}; read: {len(strong) - len(unread)}")

    def why_unread(i: str) -> str:
        row = scored[i]
        cls_now = row.get("roleClass")
        if i not in step_by_id:
            return f"ledger-only row, never offered to a paid step; class now '{cls_now}'"
        if i in read_new | read_exist | read_back:
            return "reading candidate, not read: the USD stop (waiting)" if i in read_back else "reading candidate of an earlier pass, still unread (failed or skipped)"
        job = effective.get(i) or step_by_id[i]
        if cls_now not in ("target", "adjacent"):
            out = out_back.get(i) or out_new.get(i) or outcome(step_by_id[i], s_end)
            if out == "todo":
                out = "classification candidate, not classified (unknown)"
            return f"no class: {out}"
        return "class " + str(cls_now) + "; reading: " + reading_state(i, s_end, "backlog") if i in effective else f"class {cls_now}; not in the job list"
    table("   reasons (first failing rule, in the order the code applies them)", by_reason((i, why_unread(i)) for i in unread))

    # ---- b. Not read (empty / unreadable text) ----------------------------------------------------------------------------------------------------
    not_read = [i for i, g in active if g == "notRead"]
    print(f"\n== b. 'Not read' list group: {len(not_read)}  (listGroupOf: dataStatus not_read = the description is empty or has no readable terms; it does not mean 'not read by the AI')")

    def why_not_read(i: str) -> str:
        job = effective.get(i) or step_by_id.get(i)
        if i not in step_by_id:
            return "ledger-only row, never offered to a paid step"
        text = (step_by_id[i].get("description") or "").strip()
        return f"offered; classification outcome: {out_back.get(i) or out_new.get(i)}" + ("" if not text else " (text present but no readable terms)")
    table("   reasons", by_reason((i, why_not_read(i)) for i in not_read))
    if not_read:
        texts = Counter("empty text" if not (scored[i].get("description") or "").strip() else "text present" for i in not_read if i in scored)
        print(f"   text on the scored row: {dict(texts)}")

    # ---- c. new ads that were not classification candidates ---------------------------------------------------------------------------------------
    new_active = sorted(i for i in new_ids if i in active_group)
    print(f"\n== c. New ads of this run: {len(new_ids)} (on the Active list: {len(new_active)}); classification candidates: {len(cls_new)}; others: {len(new_ids) - len(cls_new)}")
    others = sorted(new_ids - cls_new)
    table("   why not a classification candidate", by_reason((i, out_new.get(i, "?")) for i in others))
    flags = defaultdict(list)
    for i in others:
        row = scored.get(i) or {}
        eng = (row.get("engineCoverage") or {}).get("status")
        flags[(("reading candidate, " if i in read_new else "not a reading candidate (" + reading_state(i, s_mid, "new") + "), ")
               + f"read now: {row.get('aiEnrichment') != 'missing'}; engine status now: {eng}; list group: {active_group.get(i, 'not on Active')}")].append(i)
    table("   reading candidate? engine? (engine candidacy is inferred from the answer now on the row: the engine plan is not replayable)",
          [(len(v), k, v) for k, v in sorted(flags.items(), key=lambda kv: -len(kv[1]))])

    # ---- Strong without a paid step ------------------------------------------------------------------------------------------------------------------
    free = [i for i in strong if scored[i].get("roleClass") == "not available" and scored[i].get("aiEnrichment") == "missing"]
    print(f"\n== Strong reached with no paid step (roleClass 'not available' and aiEnrichment missing): {len(free)} of {len(strong)}")
    dims = defaultdict(list)
    for i in free:
        for k, v in (scored[i].get("scoreBreakdown") or {}).items():
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                dims[k].append(v)
    if dims:
        print("   mean of each scoreBreakdown number on those rows: " + ", ".join(f"{k} {sum(v) / len(v):.1f}" for k, v in sorted(dims.items())))
    print("   engineCoverage status on them: " + str(dict(Counter((scored[i].get("engineCoverage") or {}).get("status") for i in free))))
    print("   (the 'Engine not run' marker shows for status not_evaluated only: fitTier.js isProvisionalTier)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
