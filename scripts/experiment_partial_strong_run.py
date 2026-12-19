"""The paid and the reporting stages of `experiment_partial_strong.py` (owner brief 2026-11-28).

No new behaviour: every step is the pipeline's own `main()` (classification `classify_new.main`, reading `enrich_jobs.main`, engine fill
`engine_missing.main`, the scoring `run_scoring.py`), called with the flags Re-scrape gives it. Only the candidate source is narrowed to the chunk's ids, by
replacing, for the length of one call, the function that lists the rows (`classify_new.scoring_rows`, `backlog_rows.for_group`, `run_budget.in_group`); the
gate, the guard, the budget checks, the store merges and the summary line are the real ones.

Prints counts and USD only (the stage files hold the ids, mode 600, git-ignored).
"""

from __future__ import annotations

import contextlib
import io
import json
import math
import os
import random
import statistics
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import experiment_partial_strong as base
from experiment_partial_strong import DATA, JOBS, ROOT, SCORED, band_of, stage_dir
import ai_gate
import backlog_rows
import run_budget
from atomic_write import write_private_text

FEATURE = {"classification": "fit3-classify", "reading": "enrichment", "engine": "evidence-matcher"}
STOP_ALL = {"failures", "gate", "daily", "monthly", "call_cap"}  # systemic: no re-score, report
SCORING = ROOT / "python" / "job_scoring" / "run_scoring.py"
PYTHON = "/mnt/storage/apps/holojob/.venv/bin/python"


def need_real_data() -> None:
    if (ROOT / "data").resolve() != DATA.resolve():
        sys.exit(f"stop: {ROOT / 'data'} is not the real data folder; link it first (the steps resolve their paths from the code root)")


def load_stage(tag: str) -> tuple[dict, dict]:
    folder = stage_dir(tag)
    return json.loads((folder / "snapshot.json").read_text(encoding="utf-8")), json.loads((folder / "sample.json").read_text(encoding="utf-8"))


def expected_costs(rows: list[dict]) -> dict:
    """Per step: how many ads it would take, from the missing steps of the rows, and the USD at the ledger's per-ad median and 90th percentile."""
    import simulate_backlog_rule_a as sim  # noqa: PLC0415

    costs = sim.per_ad_costs()
    n_class = sum(1 for r in rows if not r["classified"])
    # an unclassified Strong ad turns out Target / Adjacent in nearly every case (569 of 571 classified Active Strong ads are); counted as certain: an upper bound
    n_read = n_class + sum(1 for r in rows if r["classified"] and not r["read"])
    n_engine = len(rows)  # every ad is a candidate; the engine skips ads that turn out Weak / Blocked or with nothing to ask, so this is an upper bound
    counts = {"classification": n_class, "reading": n_read, "engine": n_engine}
    out = {}
    for step, n in counts.items():
        series = costs.get(FEATURE[step]) or [0.0]
        out[step] = {"ads": n, "median": round(n * statistics.median(series), 4), "p90": round(n * sim.p90(series), 4),
                     "perAdMedian": round(statistics.median(series), 5), "perAdP90": round(sim.p90(series), 5)}
    out["total"] = {"median": round(sum(v["median"] for v in out.values()), 4), "p90": round(sum(v["p90"] for v in out.values()), 4)}
    return out


def by_id(snap: dict) -> dict[str, dict]:
    return {r["id"]: r for r in snap["strong"]}


# --- calling a step in process ---------------------------------------------------------------------------------------------------------------------
def call(fn, argv: list[str]) -> tuple[int, str]:
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = fn(argv)
    return code or 0, out.getvalue()


@contextlib.contextmanager
def narrowed(chunk: set[str], ledger_only: list[str]):
    """For one step call: the job-list rows are those of the chunk, the ledger-only rows are those of the chunk, and the engine's group test is chunk membership."""
    import classify_new  # noqa: PLC0415

    saved = (classify_new.scoring_rows, backlog_rows.for_group, run_budget.in_group)
    classify_new.scoring_rows = lambda *a, **k: [r for r in saved[0](*a, **k) if str(r.get("jobId")) in chunk]
    backlog_rows.for_group = lambda group, jobs, ids_path: backlog_rows.rows(jobs, set(ledger_only))
    run_budget.in_group = lambda job, group, prior, run_start: str(job.get("jobId")) in chunk
    try:
        yield
    finally:
        classify_new.scoring_rows, backlog_rows.for_group, run_budget.in_group = saved


def step_args(step: str, usd: float, n: int, folder: Path, chunk: set[str], ledger_only: list[str], scratch: Path | None, confirm: bool) -> list[str]:
    ids_file = folder / "chunk-ids.json"
    write_private_text(ids_file, json.dumps(sorted(chunk)))
    ledger_file = folder / "chunk-ledger-ids.json"
    write_private_text(ledger_file, json.dumps(sorted(ledger_only)))
    cap = ["--max-usd", f"{max(usd, 0.0):.6f}", "--max-ads", str(n)]
    if step == "classification":
        return ["--rescrape", *(["--confirm"] if confirm else []), *cap]
    if step == "reading":
        return ["--rescrape", "--manual", "--ids", str(ids_file), *cap] + ([] if confirm else ["--dry-run"])
    return ["--rescrape", *(["--confirm"] if confirm else []), *cap, "--jobs", str(scratch), "--group", "backlog", "--backlog-ids", str(ledger_file)]


def run_step(step: str, usd: float, chunk: set[str], ledger_only: list[str], folder: Path, scratch: Path | None = None, confirm: bool = True) -> dict:
    import classify_new  # noqa: PLC0415
    import enrich_jobs  # noqa: PLC0415
    import engine_missing  # noqa: PLC0415

    os.environ[ai_gate.TRIGGER_ENV] = ai_gate.MANUAL
    argv = step_args(step, usd, max(1, len(chunk)), folder, chunk, ledger_only, scratch, confirm)
    with narrowed(chunk, ledger_only):
        if step == "reading":
            saved_argv, sys.argv = sys.argv, ["enrich_jobs.py", *argv]
            try:
                code, output = call(lambda _: enrich_jobs.main(), [])
            finally:
                sys.argv = saved_argv
            summary = run_budget.parse_summary(output, "reading")
        else:
            main = classify_new.main if step == "classification" else engine_missing.main
            code, output = call(main, argv)
            summary = run_budget.parse_summary(output, step)
    tail = "\n".join(output.strip().splitlines()[-6:])
    return {"step": step, "code": code, "summary": summary, "tail": tail[-900:]}


def scoring_pass(output: Path | None) -> tuple[int, str]:
    env = {**os.environ, "HOLOJOB_ENGINE_SHADOW": "1"}  # as the server runs it (the container's .env sets it)
    cmd = [PYTHON, str(SCORING), *(["--output", str(output)] if output else [])]
    done = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True)
    return done.returncode, (done.stdout + done.stderr)[-600:]


# --- plan ------------------------------------------------------------------------------------------------------------------------------------------
def cmd_plan(args) -> int:
    need_real_data()
    snap, sample = load_stage(args.tag)
    rows = [by_id(snap)[i] for i in sample["ids"]]
    folder = stage_dir(args.tag)
    chunk = {r["id"] for r in rows}
    ledger_only = [r["id"] for r in rows if r["ledgerOnly"]]
    print(f"sample {len(rows)} ads: missing {dict(Counter('+'.join(r['missing']) for r in rows))}; ledger-only {len(ledger_only)}")
    cls = run_step("classification", args.max_usd, chunk, ledger_only, folder, confirm=False)
    rd = run_step("reading", args.max_usd, chunk, ledger_only, folder, confirm=False)
    print("classification (estimate only):\n  " + cls["tail"].replace("\n", "\n  "))
    print("reading (dry run):\n  " + rd["tail"].replace("\n", "\n  "))
    want_class = sum(1 for r in rows if not r["classified"])
    got = (cls["summary"] or {}).get("candidates")
    print(f"check: the snapshot says {want_class} ads lack a class; the classification step offers {got}")
    est = expected_costs(rows)
    print("estimate from the ledger's real per-ad costs (upper-bound counts):")
    for step in FEATURE:
        e = est[step]
        print(f"  {step:<14} {e['ads']:>3} ads x ${e['perAdMedian']} median / ${e['perAdP90']} p90 = ${e['median']} / ${e['p90']}")
    print(f"  total          median ${est['total']['median']}  p90 ${est['total']['p90']}   cap ${args.max_usd}")
    write_private_text(folder / "plan.json", json.dumps({"estimate": est, "classificationCandidates": got}))
    return 0


# --- run -------------------------------------------------------------------------------------------------------------------------------------------
def cmd_run(args) -> int:
    need_real_data()
    snap, sample = load_stage(args.tag)
    rows_by_id = by_id(snap)
    folder = stage_dir(args.tag)
    order = list(sample["ids"])
    random.Random(sample["seed"] + 1).shuffle(order)  # a cap stop leaves a random subset, not the best-ranked one
    chunks = [order[i:i + args.chunk] for i in range(0, len(order), args.chunk)]
    started = datetime.now(timezone.utc)
    log: dict = {"startedAt": started.isoformat(), "capUsd": args.max_usd, "chunks": [], "stopped": None}
    log_path = folder / "run.json"
    save = lambda: write_private_text(log_path, json.dumps(log))  # noqa: E731

    def spent() -> float:
        return run_budget.usage_since(started)[0]

    for number, ids in enumerate(chunks, start=1):
        chunk = set(ids)
        ledger_only = [i for i in ids if rows_by_id[i]["ledgerOnly"]]
        est = expected_costs([rows_by_id[i] for i in ids])
        left = args.max_usd - spent()
        entry = {"n": number, "ads": len(ids), "estimateMedian": est["total"]["median"], "estimateP90": est["total"]["p90"], "leftBefore": round(left, 4), "steps": []}
        log["chunks"].append(entry)
        if left < est["total"]["median"]:
            log["stopped"] = f"cap: ${left:.4f} left is under the chunk's median estimate ${est['total']['median']}; chunk {number} and later not started"
            entry["notStarted"] = True
            break
        print(f"chunk {number}/{len(chunks)}: {len(ids)} ads, estimate ${est['total']['median']} median / ${est['total']['p90']} p90, ${left:.4f} left", flush=True)
        scratch = folder / f"scratch-{number}.json"
        for step in ("classification", "reading", "engine"):
            if step == "engine":
                code, text = scoring_pass(scratch)
                entry["scoringPrepare"] = {"code": code}
                if code != 0:
                    log["stopped"] = "scratch scoring failed: " + text[-200:]
                    break
            left = args.max_usd - spent()
            if left <= 0:
                log["stopped"] = "cap: nothing left"
                break
            result = run_step(step, left, chunk, ledger_only, folder, scratch if step == "engine" else None)
            summary = result["summary"] or {}
            entry["steps"].append({**{k: summary.get(k) for k in ("candidates", "classified", "read", "filled", "failed", "waiting", "stopped")}, "step": step, "code": result["code"],
                                   "tail": result["tail"] if result["code"] or not result["summary"] else None})
            print(f"  {step}: {entry['steps'][-1]}  spent so far ${spent():.4f}", flush=True)
            save()
            stop = summary.get("stopped")
            if result["code"] or not result["summary"]:
                log["stopped"] = f"{step} did not report cleanly (code {result['code']})"
                break
            if stop:
                log["stopped"] = f"{step} stopped: {stop}"
                break
        if scratch.exists():
            scratch.unlink()
        save()
        if log["stopped"]:
            break
    log["spentUsd"] = round(spent(), 6)
    systemic = any(code in (log["stopped"] or "") for code in STOP_ALL) or "did not report" in (log["stopped"] or "") or "scoring failed" in (log["stopped"] or "")
    log["rescored"] = False
    if not systemic:
        code, text = scoring_pass(None)
        log["rescored"] = code == 0
        log["rescoreTail"] = None if code == 0 else text
    log["finishedAt"] = datetime.now(timezone.utc).isoformat()
    save()
    print(f"run finished: spent ${log['spentUsd']} of ${args.max_usd}; stopped: {log['stopped']}; re-scored: {log['rescored']}")
    return 0


# --- report ----------------------------------------------------------------------------------------------------------------------------------------
def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / d
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, centre - half), min(1.0, centre + half))


def pct(k: int, n: int) -> str:
    lo, hi = wilson(k, n)
    return f"{k}/{n} = {100 * k / n:.0f}% (95% Wilson {100 * lo:.0f}-{100 * hi:.0f}%)" if n else "0/0"


def spread(values: list[float]) -> str:
    return f"median {statistics.median(values):+.1f}, range {min(values):+.1f} to {max(values):+.1f}" if values else "none"


def step_costs(started: datetime) -> dict:
    """{feature: {jobId: USD}} of the allowed calls since `started`, from the AI ledger."""
    rows = ai_gate.read_ledger()
    calls = {}
    for r in rows:
        if r.get("type") == "call" and r.get("decision") == "allowed" and r.get("feature") in FEATURE.values() and r.get("jobId"):
            try:
                if datetime.fromisoformat(r["ts"]) >= started:
                    calls[r["id"]] = (r["feature"], str(r["jobId"]))
            except (KeyError, ValueError):
                continue
    out: dict = defaultdict(lambda: defaultdict(float))
    for r in rows:
        if r.get("type") == "result" and r.get("id") in calls:
            feature, job = calls[r["id"]]
            out[feature][job] += float(r.get("cost") or 0)
    return out


def cmd_report(args) -> int:
    need_real_data()
    snap, sample = load_stage(args.tag)
    folder = stage_dir(args.tag)
    log = json.loads((folder / "run.json").read_text(encoding="utf-8"))
    started = datetime.fromisoformat(log["startedAt"])
    before = by_id(snap)
    after_snap = base.build_snapshot(base.active_detail(), base.load_scored(), base.list_ids())
    after = by_id(after_snap)
    after_group = {str(a["id"]): a["group"] for a in base.active_detail()}
    touched = [i for chunk in log["chunks"] if not chunk.get("notStarted") for i in []]  # placeholder, replaced below
    order = list(sample["ids"])
    random.Random(sample["seed"] + 1).shuffle(order)
    size = args.chunk
    started_chunks = sum(1 for c in log["chunks"] if not c.get("notStarted"))
    ran = order[:started_chunks * size]
    print(f"run: {started_chunks} of {len(log['chunks'])} chunks started ({len(ran)} of {len(order)} sample ads), spent ${log.get('spentUsd')} of cap ${log['capUsd']}; stopped: {log['stopped']}; re-scored: {log['rescored']}")
    for c in log["chunks"]:
        for s in c["steps"]:
            print(f"  chunk {c['n']} {s['step']}: candidates {s['candidates']}, done {s.get('classified', s.get('read', s.get('filled')))}, failed {s['failed']}, waiting {s['waiting']}, stopped {s['stopped']}")
    del touched
    results = []
    for job_id in ran:
        b, a = before[job_id], after.get(job_id)
        results.append({"id": job_id, "band": b["band"], "ledgerOnly": b["ledgerOnly"], "missing": "+".join(b["missing"]), "before": b,
                        "tier": after_group.get(job_id, "left Active"), "after": a})
    n = len(results)
    stay = [r for r in results if r["tier"] == "strong"]
    print(f"\nafter the run: Strong {pct(len(stay), n)}")
    print("  tier now:", dict(Counter(r["tier"] for r in results)))
    deltas = [r["after"]["score"] - r["before"]["score"] for r in results if r["after"] is not None]
    print(f"  score delta (ads still Strong, from the new snapshot): {spread([r['after']['score'] - r['before']['score'] for r in stay if r['after']])}")
    allscored = base.load_scored()
    moved = [float(allscored[r['id']].get('matchScore') or 0) - r['before']['score'] for r in results if r['id'] in allscored]
    print(f"  score delta (all sample ads, from the scored list): {spread(moved)}")
    del deltas
    for label, key in (("band", lambda r: r["band"]), ("missing steps", lambda r: r["missing"]), ("origin", lambda r: "ledger-only" if r["ledgerOnly"] else "job list")):
        print(f"  by {label}:")
        groups: dict = defaultdict(list)
        for r in results:
            groups[key(r)].append(r)
        for name, rs in sorted(groups.items()):
            kept = sum(1 for r in rs if r["tier"] == "strong")
            moved_rs = [float(allscored[r['id']].get('matchScore') or 0) - r['before']['score'] for r in rs if r['id'] in allscored]
            print(f"    {name:<22} stay Strong {pct(kept, len(rs))}; score delta {spread(moved_rs)}; tiers {dict(Counter(r['tier'] for r in rs))}")
    # rank and percentile in Active (same definition before and after: rank = 1 + ads with a higher score, percentile = share of Active ads with a lower score)
    rk = [(r["after"]["rank"] - r["before"]["rank"], r["after"]["percentile"] - r["before"]["percentile"]) for r in results if r["after"]]
    if rk:
        print(f"  rank change in Active (negative = better): {spread([float(x) for x, _ in rk])}; percentile points: {spread([y for _, y in rk])}")
        print(f"  Active size {snap['activeCount']} -> {after_snap['activeCount']}")
    # control: Strong ads outside the sample
    inside = set(order)
    control = [(i, after[i]["score"] - before[i]["score"]) for i in before if i not in inside and i in after]
    changed = [d for _, d in control if d != 0]
    print(f"  control (Active Strong ads outside the sample, {len(control)}): {len(changed)} changed score; {spread(changed)}")
    # cost
    costs = step_costs(started)
    print("\ncost (ledger, calls since the run began):")
    for step, feature in FEATURE.items():
        per = list(costs[feature].values())
        print(f"  {step:<14} {len(per)} ads, ${sum(per):.4f}" + (f", per ad median ${statistics.median(per):.4f} (max ${max(per):.4f})" if per else ""))
    plan = json.loads((folder / "plan.json").read_text(encoding="utf-8")) if (folder / "plan.json").exists() else None
    if plan:
        print(f"  estimate printed before: median ${plan['estimate']['total']['median']}, p90 ${plan['estimate']['total']['p90']} (for all 60); spent ${log.get('spentUsd')} for {len(ran)} ads")
    write_private_text(folder / "results.json", json.dumps([{k: v for k, v in r.items() if k not in ("before", "after")} | {"scoreBefore": r["before"]["score"],
                       "scoreAfter": (r["after"] or {}).get("score"), "rankBefore": r["before"]["rank"], "rankAfter": (r["after"] or {}).get("rank")} for r in results]))
    return 0
