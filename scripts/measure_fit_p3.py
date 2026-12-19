#!/usr/bin/env python3
"""Fit P3 test 1 (owner decision 2026-11-30): P3 twice on the flex tier on 50 unlabelled Active ads; the reading's own re-run is the noise reference
(scripts/measure_extraction_variance.py). EVALUATION ONLY: writes only under data/analytics/experiments/<name>/ (600 / 700) and changes no score.
Prints counts, ids and numbers; never ad text, profile text or a quote.

    .venv/bin/python scripts/measure_fit_p3.py freeze                                   # write python/calibration/fit_p3/freeze.json (hashes)
    .venv/bin/python scripts/measure_fit_p3.py sample   --out DIR [--active-json FILE] [--target 30 --adjacent 10 --other 10] [--seed 20261130]
    .venv/bin/python scripts/measure_fit_p3.py estimate --out DIR [--tier flex]          # builds and scans every request; sends nothing
    .venv/bin/python scripts/measure_fit_p3.py run      --out DIR --label run1 --tier flex --max-usd N --confirm    # PAID; owner only
    .venv/bin/python scripts/measure_fit_p3.py report   --out DIR [--variance FILE]      # offline: mapping, pass bars, ledger cost

DIR must be a folder under /mnt/storage/apps/holojob/data/analytics/experiments/ (owner: no data copies outside /mnt/storage/apps/holojob). A paid run needs --confirm AND
--max-usd; a call is made only when this run's billed cost (AI ledger) plus every call in flight at its worst case at STANDARD rates plus the call
itself fits the cap (the reading's SpendGuard pattern; a call the provider serves at default is billed at standard);
the AI gate (feature fit-p3-experiment, real ledger) still enforces the owner's daily and monthly limits. A flex 429 / 503 is counted as
"flexUnavailable" and is never retried at standard. The run refuses to start when any frozen file differs from freeze.json.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import random
import re
import subprocess
import sys
import threading
from datetime import datetime, timezone
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
for sub in ("cv_analysis", "llm", "job_scoring"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))
REAL_DATA = Path("/mnt/storage/apps/holojob/data")
EXPERIMENTS = REAL_DATA / "analytics" / "experiments"
PROFILE = REAL_DATA / "profile" / "candidate-profile.json"
INTELLIGENCE = REAL_DATA / "intelligence" / "candidate-intelligence.json"
SCORED = REAL_DATA / "jobs" / "scored_jobs.json"
EVAL_DIR = Path.home() / "holojob-eval"
STANDARD = "standard"
# The real Settings, AI ledger (limits) and key store, wherever this runs (a worktree has no data/): a run must never start a ledger of its own.


def _job_state(data) -> dict:
    """The owner's statuses from the database (stage 7: job-state.json is no longer read)."""
    python_dir = str(Path(__file__).resolve().parents[1] / "python")
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import job_state_repo  # noqa: PLC0415
    return job_state_repo.load(data)


def use_real_settings() -> None:
    """Called by main(), never at import: an import that sets these variables points every later test of the process at the real data/."""
    for env, folder in (("HOLOJOB_CONFIG_DIR", "config"), ("HOLOJOB_AI_DIR", "ai"), ("HOLOJOB_SECRETS_DIR", "secrets")):
        os.environ.setdefault(env, str(REAL_DATA / folder))


def experiment_dir(path: Path) -> Path:
    resolved = path.resolve()
    if EXPERIMENTS.resolve() not in resolved.parents:
        raise SystemExit(f"refused: {path} is not a folder under {EXPERIMENTS}")
    return resolved


def load_inputs():
    from redact import identity_of
    import profile_enrichment
    profile = json.loads(PROFILE.read_text(encoding="utf-8"))
    intelligence = json.loads(INTELLIGENCE.read_text(encoding="utf-8"))
    return profile, intelligence, identity_of(profile), profile_enrichment.load(REAL_DATA / "profile-enrichment.json")


def scored_rows() -> dict[str, dict]:
    return {r["jobId"]: r for r in read_store(SCORED)["jobs"]}


def load_ads(ids: list[str]) -> dict[str, dict]:
    """Ad rows: the scored file (which holds the ledger-only Active rows too), then the ledger, read-only."""
    rows = {i: r for i, r in scored_rows().items() if i in set(ids)}
    missing = [i for i in ids if i not in rows]
    if missing:
        import job_history
        import kept_ads
        ledger = job_history.load(job_history.ledger_path(REAL_DATA / "jobs" / "discovered_jobs.json"), read_only=True)
        for i in missing:
            row = kept_ads.ledger_row(ledger, i)
            if row:
                rows[i] = row
    return rows


# ------------------------------------------------------------------ freeze
def cmd_freeze(args) -> int:
    from calibration import fit_p3
    path = fit_p3.HERE / "freeze.json"
    hashes = fit_p3.file_hashes()
    fit_p3_doc = {"note": "Frozen before any labelled run (owner 2026-11-30). A change before the first labelled run needs a re-freeze with a stated "
                          "reason in the plan; after it, none.", "files": hashes}
    path.write_text(json.dumps(fit_p3_doc, indent=1) + "\n", encoding="utf-8")
    manifest_sha = hashlib.sha256(path.read_bytes()).hexdigest()
    print(json.dumps({"freezeJson": str(path), "sha256": manifest_sha, "files": hashes}, indent=1))
    return 0


# ------------------------------------------------------------------ sample
def labelled_ids() -> set[str]:
    """Every id the owner ever labelled, applied to, saved or rejected, and every id of the earlier evaluation sets: never in an unlabelled sample."""
    out: set[str] = set()
    ran = json.loads((REAL_DATA / "calibration" / "stage-a" / "ran-labels.json").read_text(encoding="utf-8"))["labels"]
    out |= set(ran)
    v1 = (EVAL_DIR / "holdout-ratings-v1-2026-11-17.md").read_text(encoding="utf-8")
    out |= set(re.findall(r"\b[0-9a-f]{16}\b", v1))
    with open(EVAL_DIR / "holdout-v2-owner-confirmed-2026-11-21.csv", encoding="utf-8", newline="") as fh:
        out |= {r["id"] for r in csv.DictReader(fh) if r.get("id")}
    for name in ("dev44-ids.json", "holdout-ids.json", "holdout-ids-18.json", "exp-b/holdout-v2-ids.json", "exp-b/baseline-ids-64.json"):
        p = EVAL_DIR / name
        if p.exists():
            data = json.loads(p.read_text(encoding="utf-8"))
            out |= set(data.get("ids") if isinstance(data, dict) and "ids" in data else data)
    apps = read_store(REAL_DATA / "applications" / "applications.json")["applications"]
    out |= {(a.get("posting") or {}).get("jobId") for a in apps.values()} - {None}
    state = _job_state(REAL_DATA)["jobs"]
    out |= {v.get("jobId") for v in state.values() if v.get("status") != "new" or v.get("keep")}
    return {i for i in out if isinstance(i, str)}


def active_groups(path: Path | None) -> dict[str, str]:
    if path:
        pairs = json.loads(path.read_text(encoding="utf-8"))
    else:
        done = subprocess.run([str(ROOT / "scripts" / "node-sandbox"), "node", "scripts/list-active-groups.js"], cwd=ROOT,
                              capture_output=True, text=True, timeout=600)
        if done.returncode != 0:
            raise SystemExit("could not build the Active list; run scripts/list-active-groups.js and pass --active-json")
        pairs = json.loads(done.stdout)
    return dict(map(tuple, pairs))


def cmd_sample(args) -> int:
    """Stratified by the stored Fit 3 class (owner 2026-11-30): target and adjacent from the Active tiers Strong / Possible / Weak; off-track
    (class other) from every eligible ad, Active (any group, Blocked included) or not, because they are rare and professional fit ignores eligibility.
    Eligible: unlabelled, not hand-entered, stored reading facts, a stored Fit 3 class, ad text. Stops when a stratum has fewer ads than asked."""
    out = experiment_dir(args.out)
    groups = active_groups(args.active_json)
    rows = scored_rows()
    import job_history
    ledger = job_history.load(job_history.ledger_path(REAL_DATA / "jobs" / "discovered_jobs.json"), read_only=True).get("jobs") or {}
    excluded = labelled_ids()

    def eligible(i: str) -> bool:
        r = rows[i]
        return (i not in excluded and not i.startswith("manual-") and r.get("roleClass") in ("target", "adjacent", "other")
                and bool((ledger.get(i) or {}).get("llmFacts")) and bool((r.get("description") or "").strip()))

    tiers = ("strong", "possible", "weak")
    want = {"target": args.target, "adjacent": args.adjacent, "other": args.other}
    pools = {cls: sorted(i for i in rows if eligible(i) and rows[i]["roleClass"] == cls and (cls == "other" or groups.get(i) in tiers))
             for cls in want}
    short = {cls: (len(pools[cls]), n) for cls, n in want.items() if len(pools[cls]) < n}
    if short:
        print(json.dumps({"stopped": "a stratum has fewer eligible ads than asked; nothing written", "short": short}))
        return 1
    rng = random.Random(args.seed)
    picked = sorted(i for cls in ("target", "adjacent", "other") for i in rng.sample(pools[cls], want[cls]))
    from calibration import fit_p3
    sha = hashlib.sha256("\n".join(picked).encode("utf-8")).hexdigest()
    strata = {i: rows[i]["roleClass"] for i in picked}
    fit_p3.write_private_json(out / "ids.json", {"ids": picked, "seed": args.seed, "sha256": sha, "strata": strata,
                                                 "pool": {k: len(v) for k, v in pools.items()}})
    print(json.dumps({"pool": {k: len(v) for k, v in pools.items()}, "picked": len(picked), "seed": args.seed, "idsSha256": sha,
                      "byClass": Counter(strata.values()),
                      "byPlace": Counter(f"{strata[i]}:{groups.get(i, 'notActive')}" for i in picked),
                      "ledgerOnly": sum(1 for i in picked if rows[i].get("notFoundThisRun")), "file": str(out / "ids.json")}))
    return 0


# ------------------------------------------------------------------ requests
def replies_path(out: Path, which: str, label: str) -> Path:
    """replies-<prompt>-<label>.json; test 1's P3 files kept their earlier name replies-<label>.json and are still read."""
    new = out / f"replies-{which}-{label}.json"
    old = out / f"replies-{label}.json"
    return old if which == "p3" and old.exists() and not new.exists() else new


def build_requests(out: Path, which: str = "p3"):
    from calibration import fit_p3
    from calibration.prelabel import owner_leaks
    profile, intelligence, identity, enrichment = load_inputs()
    block = fit_p3.build_profile(profile, intelligence, identity, enrichment)
    ids = json.loads((out / "ids.json").read_text(encoding="utf-8"))["ids"]
    ads = load_ads(ids)
    prompts, truncated, leaks = {}, 0, []
    for i in ids:
        if i not in ads or not (ads[i].get("description") or "").strip():
            continue
        prompts[i] = fit_p3.build_prompt(which, block, ads[i], identity)
        truncated += fit_p3.ad_text(ads[i])[2]
        if owner_leaks(prompts[i], profile):
            leaks.append(i)
    return block, profile, intelligence, ads, prompts, truncated, [i for i in ids if i not in prompts], leaks


def price_of(prompts: dict, tier: str):
    """Worst case per call at STANDARD rates whatever tier is requested (a call served at default is billed at standard)."""
    import ai_gate
    from ai_selection import require
    from llm_client import reasoning_options
    from calibration.engine_sample import tokens_of
    selection = require()
    provider, model = selection["provider"], selection["model"]
    worst = ai_gate.classify(provider, model, selection.get("baseUrl") or None, tier=STANDARD)
    expected = ai_gate.classify(provider, model, selection.get("baseUrl") or None, tier=tier)
    out_tokens = (reasoning_options(model).get("max_completion_tokens") if provider == "openai" else None) or 1200

    def total(price):
        if not (price.get("priceKnown") and prompts):
            return None
        return round(sum(tokens_of(len(p)) * price["inputPerMTok"] / 1e6 + out_tokens * price["outputPerMTok"] / 1e6 for p in prompts.values()), 4)

    return selection, worst, out_tokens, total(worst), total(expected)


def measured_cost(feature: str) -> dict:
    """Median billed cost per answered call of a feature, by the tier that served it (real ledger figures; None when never run)."""
    import ai_gate
    rows = ai_gate.read_ledger()
    calls = {r["id"]: r for r in rows if r.get("type") == "call" and r.get("feature") == feature}
    res = [r for r in rows if r.get("type") == "result" and r.get("id") in calls and r.get("ok") is not False and isinstance(r.get("cost"), (int, float))]
    out = {}
    for tier in ("flex", "default"):
        v = sorted(r["cost"] for r in res if r.get("serviceTierActual") == tier)
        out[tier] = {"calls": len(v), "median": v[len(v) // 2] if v else None}
    return out


def cmd_estimate(args) -> int:
    from calibration import fit_p3
    out = experiment_dir(args.out)
    block, _, _, _, prompts, truncated, missing, leaks = build_requests(out, args.prompt)
    selection, _, out_tokens, worst, at_tier = price_of(prompts, args.tier)
    import ai_gate
    totals = ai_gate.totals(None, ai_gate.load_settings())
    chars = sorted(len(p) for p in prompts.values())
    print(json.dumps({"prompt": args.prompt, "ads": len(prompts), "withoutText": missing, "truncated": truncated, "privacyScanHits": len(leaks),
                      "freezeMismatch": fit_p3.freeze_check(), "profileSha256": block["sha256"], "profileCounts": block["counts"],
                      "promptCharsMedian": chars[len(chars) // 2] if chars else None, "promptCharsMax": chars[-1] if chars else None,
                      "model": f"{selection['provider']}/{selection['model']}", "tier": args.tier,
                      "worstCaseOutputTokensPerCall": out_tokens, "upperBoundUsdPerRunAtStandard": worst, "upperBoundUsdPerRunAtTier": at_tier,
                      "measuredCostPerCall": {k: measured_cost(v) for k, v in fit_p3.FEATURES.items()},
                      "spentToday": totals["today"]["cost"], "spentThisMonth": totals["thisMonth"]["cost"]}, indent=1))
    print("nothing sent. A paid run needs --prompt, --label, --max-usd N and --confirm.")
    return 0


def cmd_run(args) -> int:
    # P3 is retired (owner decision 2026-12-01: job-ops replaces P3; no paid P3 call anywhere). The stored replies stay; nothing is sent.
    print("P3 is retired (owner decision 2026-12-01): no paid P3 run; nothing was sent", file=sys.stderr)
    return 2
    import ai_gate
    from calibration import fit_p3
    from calibration.engine_sample import tokens_of
    from calibration.prelabel import owner_leaks
    from llm_client import FlexUnavailable, GuardrailRefused, complete_json, preflight
    out = experiment_dir(args.out)
    mismatch = fit_p3.freeze_check()
    if mismatch:
        print("stopped: frozen files differ from freeze.json: " + ", ".join(mismatch) + "; nothing was sent")
        return 1
    feature = fit_p3.FEATURES[args.prompt]
    block, profile, _, _, prompts, _, _, leaks = build_requests(out, args.prompt)
    for i in leaks:
        prompts.pop(i, None)
    selection, worst_price, out_tokens, worst, _ = price_of(prompts, args.tier)
    if worst is None and prompts:
        print("stopped: no price for this model; nothing was sent")
        return 1
    path = replies_path(out, args.prompt, args.label)
    freeze_sha = hashlib.sha256((fit_p3.HERE / "freeze.json").read_bytes()).hexdigest()
    store = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {
        "prompt": args.prompt, "freezeSha256": freeze_sha, "profileSha256": block["sha256"], "tier": args.tier, "replies": {}}
    if store.get("freezeSha256") != freeze_sha or store.get("profileSha256") != block["sha256"]:
        print("stopped: this replies file was made under another freeze or profile; use a new --label")
        return 1
    todo = [i for i in prompts if i not in store["replies"]]
    if not todo:
        print("nothing to ask")
        return 0
    os.environ[ai_gate.TRIGGER_ENV] = ai_gate.MANUAL
    with ai_gate.context(feature=feature):
        decision = preflight(max(len(prompts[i]) for i in todo), selection["provider"], selection["model"], service_tier=args.tier)
    if not decision.allowed:
        ai_gate.record_refused(decision, skipped=len(todo))
        print(f"stopped: AI gate refused: {decision.reason}")
        return 1
    spent, lock, stop = {"inFlight": 0.0, "calls": 0, "reason": None}, threading.Lock(), threading.Event()
    started = datetime.now(timezone.utc)

    def billed() -> float:
        """This run's billed cost so far, from the AI ledger (the reading's SpendGuard pattern)."""
        rows = ai_gate.read_ledger()
        mine = {r.get("id") for r in rows if r.get("type") == "call" and r.get("feature") == feature and r.get("decision") == "allowed"
                and datetime.fromisoformat(r["ts"]) >= started}
        return sum(float(r.get("cost") or 0) for r in rows if r.get("type") == "result" and r.get("id") in mine)

    def ask(i: str, tier: str):
        """One gated call inside the cap: the cap holds billed so far + every call in flight at its worst case at STANDARD rates + this call."""
        prompt = prompts[i]
        w = tokens_of(len(prompt)) * worst_price["inputPerMTok"] / 1e6 + out_tokens * worst_price["outputPerMTok"] / 1e6
        with lock:
            if stop.is_set() or billed() + spent["inFlight"] + w > args.max_usd:
                stop.set()
                spent["reason"] = spent["reason"] or f"the next call could pass the ${args.max_usd:.2f} cap"
                raise GuardrailRefused(spent["reason"])
            spent["inFlight"] += w
            spent["calls"] += 1
        try:
            with ai_gate.context(feature=feature, job_id=i):
                return complete_json(prompt, schema=None, model=selection["model"], provider=selection["provider"], service_tier=tier)
        finally:
            with lock:
                spent["inFlight"] -= w

    def one(i: str) -> str:
        if stop.is_set():
            return "refused"
        if owner_leaks(prompts[i], profile):
            stop.set()
            return "refused"
        outcome = "ok"
        try:
            reply = ask(i, args.tier)
        except GuardrailRefused:
            return "refused"
        except FlexUnavailable:
            if not args.restandard:  # counted, never retried at standard unless asked
                return "flexUnavailable"
            try:  # own proposal for the comparison: one re-ask at standard, counted, inside the same cap
                reply = ask(i, STANDARD)
                outcome = "okAfterStandardReask"
            except GuardrailRefused:
                return "refused"
            except Exception:
                return "standardReaskFailed"
        except Exception:
            return "failed"
        if not fit_p3.valid_reply_for(args.prompt, reply):
            with lock:
                store.setdefault("invalid", []).append(i)
                fit_p3.write_private_json(path, store)
            return "invalid"
        with lock:
            store["replies"][i] = {"raw": reply, "model": selection["model"], "tier": STANDARD if outcome != "ok" else args.tier}
            fit_p3.write_private_json(path, store)
        return outcome

    counts = Counter()
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        for r in pool.map(one, todo):
            counts[r] += 1
    print(json.dumps({"prompt": args.prompt, "asked": len(todo), **counts, "modelCalls": spent["calls"], "billedUsd": round(billed(), 4),
                      "stopped": spent["reason"], "file": str(path)}))
    return 1 if spent["reason"] else 0


# ------------------------------------------------------------------ report (offline)
def ledger_cost(ids: set[str]) -> dict:
    import ai_gate
    from calibration import fit_p3
    rows = ai_gate.read_ledger()
    calls = {r["id"]: r for r in rows if r.get("type") == "call" and r.get("feature") == fit_p3.FEATURE and r.get("jobId") in ids}
    res = [r for r in rows if r.get("type") == "result" and r.get("id") in calls]
    ok = [r for r in res if r.get("ok") is not False and isinstance(r.get("cost"), (int, float))]
    cost = sorted(r["cost"] for r in ok)
    tin = sorted(r["inputTokens"] for r in ok)
    tout = sorted(r["outputTokens"] for r in ok)
    med = lambda v: v[len(v) // 2] if v else None
    return {"results": len(res), "servedTier": dict(Counter(str(r.get("serviceTierActual")) for r in res)),
            "flexUnavailable": sum(1 for r in res if r.get("flexUnavailable")), "costTotal": round(sum(cost), 4),
            "costPerCallMedian": med(cost), "inputTokensMedian": med(tin), "outputTokensMedian": med(tout),
            "cachedInputTokens": sum(r.get("cachedInputTokens") or 0 for r in ok)}


def cohen_kappa(pairs: list[tuple[str, str]]) -> float | None:
    """Agreement beyond chance; None when it cannot be computed (no pairs, or one label only on both sides)."""
    n = len(pairs)
    if not n:
        return None
    po = sum(a == b for a, b in pairs) / n
    left, right = Counter(a for a, _ in pairs), Counter(b for _, b in pairs)
    pe = sum(left[k] * right[k] for k in set(left) | set(right)) / (n * n)
    return None if pe >= 1 else round((po - pe) / (1 - pe), 3)


def cmd_report(args) -> int:
    from calibration import fit_p3
    from match_engine.fit3_industry import candidate_industries
    out = experiment_dir(args.out)
    profile, intelligence, identity, enrichment = load_inputs()
    block = fit_p3.build_profile(profile, intelligence, identity, enrichment)
    ids = json.loads((out / "ids.json").read_text(encoding="utf-8"))["ids"]
    ads, rows = load_ads(ids), scored_rows()
    level = (intelligence.get("candidateSummary") or {}).get("seniorityLevel")
    industries = candidate_industries(intelligence)
    runs = {}
    for label in ("run1", "run2"):
        p = replies_path(out, "p3", label)
        if not p.exists():
            continue
        store = json.loads(p.read_text(encoding="utf-8"))
        per = {}
        for i, entry in store["replies"].items():
            title, description, _ = fit_p3.ad_text(ads[i])
            r = fit_p3.ratings(entry["raw"], description, title, block, level, industries)
            per[i] = {"r": r, "cat": fit_p3.categorize(r, rows.get(i, {}).get("roleClass") if rows.get(i, {}).get("roleClass") in ("target", "adjacent", "other") else None)}
        runs[label] = {"per": per, "invalid": len(store.get("invalid") or [])}
    summary = {}
    for label, run in runs.items():
        per = run["per"]
        quotes_total = sum(v["r"]["modelMarks"] + 2 for v in per.values())  # competency marks + function + title (the anchored quote slots)
        quotes_dropped = sum(v["r"]["dropped"]["unquoted"] + v["r"]["dropped"]["coreDemoted"] + v["r"]["dropped"]["role"] + v["r"]["dropped"]["title"] for v in per.values())
        agree = [v["r"]["class"] == rows.get(i, {}).get("roleClass") for i, v in per.items() if rows.get(i, {}).get("roleClass") in ("target", "adjacent", "other")]
        pairs = [(v["r"]["class"] or "none", rows[i]["roleClass"]) for i, v in per.items() if rows.get(i, {}).get("roleClass") in ("target", "adjacent", "other")]
        summary_kappa = cohen_kappa(pairs)
        summary[label] = {"classKappa": summary_kappa, "valid": len(per), "invalid": run["invalid"], "validShare": round(len(per) / max(1, len(per) + run["invalid"]), 3),
                          "quoteDropShare": round(quotes_dropped / max(1, quotes_total), 3),
                          "classAgreesWithStoredFit3": round(sum(agree) / max(1, len(agree)), 3),
                          "categories": dict(Counter(v["cat"]["category"] for v in per.values())),
                          "possibleReasons": dict(Counter(v["cat"]["reason"] for v in per.values() if v["cat"]["category"] == "Possible")),
                          "weakRules": dict(Counter(v["cat"]["rule"] for v in per.values() if v["cat"]["category"] == "Weak")),
                          "secondOpinion": dict(Counter(v["cat"]["secondOpinion"] for v in per.values() if v["cat"]["secondOpinion"])),
                          "evidenceDropped": sum(v["r"]["dropped"]["evidence"] for v in per.values())}
    stability = None
    if len(runs) == 2:
        a, b = runs["run1"]["per"], runs["run2"]["per"]
        both = sorted(set(a) & set(b))
        same = sum(a[i]["cat"]["collapsed"] == b[i]["cat"]["collapsed"] for i in both)
        swap = sum({a[i]["cat"]["collapsed"], b[i]["cat"]["collapsed"]} == {"Strong", "Weak"} for i in both)
        flip = lambda key: round(sum(a[i]["r"][key] != b[i]["r"][key] for i in both) / max(1, len(both)), 3)
        stability = {"ads": len(both), "sameCollapsed": round(same / max(1, len(both)), 3), "strongWeakSwap": round(swap / max(1, len(both)), 3),
                     "sameFive": round(sum(a[i]["cat"]["category"] == b[i]["cat"]["category"] for i in both) / max(1, len(both)), 3),
                     "flipRate": {k: flip(k) for k in ("R", "T", "I", "S", "D")}}
    reading = None
    if args.variance:
        fields = json.loads(Path(args.variance).read_text(encoding="utf-8"))["report"]["fields"]
        reading = {k: fields[k]["adFlipRate"] for k in ("seniority", "roleTrack", "workMode") if k in fields}
    bars = {}
    if stability:
        bars["G3 sameCollapsed >= 0.85"] = stability["sameCollapsed"] >= 0.85
        bars["G3 strongWeakSwap <= 0.03"] = stability["strongWeakSwap"] <= 0.03
    for label, s in summary.items():
        bars[f"G4 {label} validShare >= 0.95"] = s["validShare"] >= 0.95
        bars[f"G4 {label} quoteDropShare <= 0.25"] = s["quoteDropShare"] <= 0.25
        bars[f"{label} classAgreesWithStoredFit3 >= 0.90"] = s["classAgreesWithStoredFit3"] >= 0.90
    if stability and reading:
        bars["S flip <= reading seniority flip + 0.10"] = stability["flipRate"]["S"] <= reading.get("seniority", 0) + 0.10
        bars["R flip <= reading roleTrack flip + 0.10"] = stability["flipRate"]["R"] <= reading.get("roleTrack", 0) + 0.10
    # Irrelevant path (owner 2026-11-30): P3 "different" against the stored Fit 3 class "other", relative to the stored reading's own role track
    # on the same ads (engineering / design / marketing / sales = off-track). Recall on the off-track stratum, precision of the "different" calls.
    import job_history
    ledger = job_history.load(job_history.ledger_path(REAL_DATA / "jobs" / "discovered_jobs.json"), read_only=True).get("jobs") or {}
    off_tracks = {"engineering", "design", "marketing", "sales"}
    stored = {i: rows.get(i, {}).get("roleClass") for i in ids}
    off = [i for i in ids if stored[i] == "other"]
    reading_off = {i for i in ids if ((ledger.get(i) or {}).get("llmFacts") or {}).get("roleTrack") in off_tracks}
    ref_recall = round(len(reading_off & set(off)) / max(1, len(off)), 3)
    ref_precision = round(len(reading_off & set(off)) / max(1, len(reading_off)), 3) if reading_off else None
    irrelevant = {"offTrackAds": len(off), "readingRecall": ref_recall, "readingPrecision": ref_precision, "runs": {}}
    for label, run in runs.items():
        per = run["per"]
        diff = [i for i, v in per.items() if v["r"]["R"] == "different"]
        recall = round(sum(1 for i in off if i in per and per[i]["r"]["R"] == "different") / max(1, sum(1 for i in off if i in per)), 3)
        precision = round(sum(1 for i in diff if stored[i] == "other") / max(1, len(diff)), 3) if diff else None
        irrelevant["runs"][label] = {"p3Different": len(diff), "recall": recall, "precision": precision,
                                     "finalIrrelevant": sum(1 for v in per.values() if v["cat"]["category"] == "Irrelevant"),
                                     "secondOpinionDisagrees": sum(1 for v in per.values() if v["cat"]["secondOpinion"] == "disagrees")}
        bars[f"IRR {label} recall >= reading recall - 0.10"] = recall >= ref_recall - 0.10
        if precision is not None and ref_precision is not None:
            bars[f"IRR {label} precision >= reading precision - 0.10"] = precision >= ref_precision - 0.10
        kappa = summary[label]["classKappa"]
        bars[f"{label} classKappa >= 0.60"] = kappa is not None and kappa >= 0.60
    print(json.dumps({"freezeMismatch": fit_p3.freeze_check(), "runs": summary, "stability": stability, "readingFlipRates": reading,
                      "irrelevantPath": irrelevant, "bars": bars, "allBarsPass": bool(bars) and all(bars.values()),
                      "ledger": ledger_cost(set(ids))}, indent=1, default=str))
    return 0


# ------------------------------------------------------------------ labelled comparison (owner 2026-11-30): set, sample, evaluation
def label_set() -> dict[str, dict]:
    """{jobId: {polarity, applyLevel, f5, sources}}. Positives: applications (not voided), ran overall 3 / 2, v1 / v2 apply. Negatives: job-state
    rejected, ran overall 0 / 1, v1 / v2 skip. Excluded: Maybe, eligibility-only skips (v1 driver ELIG, v2 eligibility "barrier stated"; exp-b-plan
    section 4), an ad that is both. Unlabelled ads are never negatives. F5 set: dev44 + the guard (dev level 3, v1 apply, every application created by
    2026-11-19, voided included), as w5_16_eval.py rebuilt it."""
    ran = {j: int(v["overall"]) for j, v in json.loads((REAL_DATA / "calibration" / "stage-a" / "ran-labels.json").read_text(encoding="utf-8"))["labels"].items()
           if isinstance(v.get("overall"), int)}
    v1 = {}
    for line in (EVAL_DIR / "holdout-ratings-v1-2026-11-17.md").read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 5 and cells[0].isdigit() and re.fullmatch(r"[0-9a-f]{16}", cells[2]):
            v1[cells[2]] = (cells[1].lower(), cells[4].strip().upper())
    with open(EVAL_DIR / "holdout-v2-owner-confirmed-2026-11-21.csv", encoding="utf-8", newline="") as fh:
        v2 = {r["id"]: (r["fit verdict"].strip().lower(), r["eligibility"].strip().lower()) for r in csv.DictReader(fh)
              if re.fullmatch(r"[0-9a-f]{16}", r.get("id") or "")}
    apps = read_store(REAL_DATA / "applications" / "applications.json")["applications"]
    applied, early = set(), set()
    for a in apps.values():
        job = (a.get("posting") or {}).get("jobId")
        if not job:
            continue
        if str(a.get("createdAt", ""))[:10] <= "2026-11-19":
            early.add(job)
        kinds = [e.get("type") for e in a.get("events") or [] if e.get("type") in ("application_voided", "application_restored")]
        if not (kinds and kinds[-1] == "application_voided"):
            applied.add(job)
    state = _job_state(REAL_DATA)["jobs"]
    rejected = {v.get("jobId") for v in state.values() if v.get("status") == "rejected"}
    pos, neg = {}, {}
    for i in applied:
        pos.setdefault(i, set()).add("applied")
    for i, lvl in ran.items():
        (pos if lvl >= 2 else neg).setdefault(i, set()).add(f"ran{lvl}")
    for i, (verdict, driver) in v1.items():
        if verdict == "apply":
            pos.setdefault(i, set()).add("v1apply")
        elif verdict == "skip" and driver != "ELIG":
            neg.setdefault(i, set()).add("v1skip")
    for i, (verdict, elig) in v2.items():
        if verdict == "apply":
            pos.setdefault(i, set()).add("v2apply")
        elif verdict == "skip" and not elig.startswith("barrier"):
            neg.setdefault(i, set()).add("v2skip")
    for i in rejected:
        neg.setdefault(i, set()).add("rejected")
    rows = scored_rows()
    dev44 = [i for i in json.loads((EVAL_DIR / "dev44-ids.json").read_text(encoding="utf-8")) if i in ran]
    guard = {i for i in dev44 if ran[i] == 3} | {i for i, (v, _) in v1.items() if v == "apply"} | {i for i in early if i in rows}
    f5 = set(dev44) | guard
    out = {}
    for i in (set(pos) | set(neg)) - (set(pos) & set(neg)):
        polarity = "pos" if i in pos else "neg"
        sources = sorted(pos.get(i) or neg.get(i))
        out[i] = {"polarity": polarity, "applyLevel": polarity == "pos" and bool({"applied", "ran3", "v1apply", "v2apply"} & set(sources)),
                  "f5": i in f5, "sources": sources}
    return out


def cmd_labelled(args) -> int:
    out = experiment_dir(args.out)
    from calibration import fit_p3
    labels = label_set()
    ads = load_ads(list(labels))
    usable = sorted(i for i in labels if i in ads and (ads[i].get("description") or "").strip())
    sha = hashlib.sha256("\n".join(usable).encode("utf-8")).hexdigest()
    fit_p3.write_private_json(out / "ids.json", {"ids": usable, "sha256": sha, "labels": {i: labels[i] for i in usable}})
    c = Counter((labels[i]["polarity"], labels[i]["applyLevel"], labels[i]["f5"]) for i in usable)
    print(json.dumps({"labelled": len(labels), "withText": len(usable), "idsSha256": sha,
                      "positives": sum(v for (p, _, _), v in c.items() if p == "pos"), "applyLevel": sum(v for (p, a, _), v in c.items() if a),
                      "negatives": sum(v for (p, _, _), v in c.items() if p == "neg"),
                      "inF5": {"pos": sum(v for (p, _, f), v in c.items() if p == "pos" and f), "neg": sum(v for (p, _, f), v in c.items() if p == "neg" and f)},
                      "outsideF5": {"pos": sum(v for (p, _, f), v in c.items() if p == "pos" and not f), "neg": sum(v for (p, _, f), v in c.items() if p == "neg" and not f)},
                      "file": str(out / "ids.json")}))
    return 0


def cmd_sample_active(args) -> int:
    """A random unlabelled sample of Active ads in the tiers Strong / Possible / Weak with ad text: only to measure the Strong / Excellent share."""
    out = experiment_dir(args.out)
    from calibration import fit_p3
    groups = active_groups(args.active_json)
    rows = scored_rows()
    excluded = labelled_ids()
    pool = sorted(i for i, g in groups.items() if g in ("strong", "possible", "weak") and i in rows and i not in excluded
                  and not i.startswith("manual-") and (rows[i].get("description") or "").strip())
    picked = sorted(random.Random(args.seed).sample(pool, min(args.n, len(pool))))
    sha = hashlib.sha256("\n".join(picked).encode("utf-8")).hexdigest()
    fit_p3.write_private_json(out / "ids.json", {"ids": picked, "seed": args.seed, "sha256": sha, "pool": len(pool), "activeTotal": len(groups)})
    print(json.dumps({"pool": len(pool), "activeTotal": len(groups), "picked": len(picked), "seed": args.seed, "idsSha256": sha,
                      "byTier": Counter(groups[i] for i in picked), "byStoredClass": Counter(str(rows[i].get("roleClass")) for i in picked),
                      "file": str(out / "ids.json")}))
    return 0


def categories_of(out: Path, which: str, label: str, block, ads, rows, level, industries) -> dict[str, dict] | None:
    from calibration import fit_p3
    path = replies_path(out, which, label)
    if not path.exists():
        return None
    store = json.loads(path.read_text(encoding="utf-8"))
    res = {}
    for i, entry in store["replies"].items():
        title, description, _ = fit_p3.ad_text(ads[i])
        second = rows.get(i, {}).get("roleClass") if rows.get(i, {}).get("roleClass") in ("target", "adjacent", "other") else None
        if which == "p3":
            r = fit_p3.ratings(entry["raw"], description, title, block, level, industries)
            cat = fit_p3.categorize(r, second)
            cat["quoteDrop"] = (r["dropped"]["unquoted"] + r["dropped"]["coreDemoted"] + r["dropped"]["role"] + r["dropped"]["title"], r["modelMarks"] + 2)
        else:
            cat = fit_p3.categorize_simple(which, entry["raw"], description, second)
            cat["quoteDrop"] = (cat["quotesGiven"] - cat["quotesVerified"], max(1, cat["quotesGiven"]))
        cat["tier"] = entry.get("tier")
        res[i] = cat
    return {"cats": res, "invalid": len(store.get("invalid") or [])}


RANK = {"Strong": 2, "Possible": 1, "Weak": 0}


def tie_auc(rank: dict[str, int], pos: list[str], neg: list[str]) -> float | None:
    pairs = [(p, n) for p in pos if p in rank for n in neg if n in rank]
    if not pairs:
        return None
    return round(sum(1.0 if rank[p] > rank[n] else 0.5 if rank[p] == rank[n] else 0.0 for p, n in pairs) / len(pairs), 4)


def baseline_tier(row: dict) -> str:
    """Today's three tiers (scoring 1.7, 70 / 55); Blocked rows placed by their score (fit ignores eligibility); no score -> Possible."""
    s = row.get("matchScore")
    return "Possible" if s is None else "Strong" if s >= 70 else "Possible" if s >= 55 else "Weak"


def flex_figures(feature: str, ids: set[str], since: str | None) -> dict:
    """Per approach, from the AI ledger: flex calls (answered / unavailable, cost) and standard re-asks (answered, cost), separately."""
    import ai_gate
    rows = ai_gate.read_ledger()
    calls = {r["id"]: r for r in rows if r.get("type") == "call" and r.get("feature") == feature and r.get("jobId") in ids
             and r.get("decision") == "allowed" and (since is None or r["ts"] >= since)}
    res = {r["id"]: r for r in rows if r.get("type") == "result" and r.get("id") in calls}
    out = {}
    for tier in ("flex", "standard"):
        mine = [res[k] for k, c in calls.items() if c.get("serviceTierRequested") == tier and k in res]
        ok = [r for r in mine if r.get("ok") is not False]
        cost = sorted(float(r.get("cost") or 0) for r in ok)
        out[tier] = {"requested": len(mine), "answered": len(ok), "unavailable": sum(1 for r in mine if r.get("flexUnavailable")),
                     "successRate": round(len(ok) / len(mine), 3) if mine else None, "costTotal": round(sum(cost), 4),
                     "costPerAnsweredMedian": cost[len(cost) // 2] if cost else None}
    return out


def cmd_compare(args) -> int:
    """Offline evaluation of the labelled comparison by the plan's pre-registered rule (section 4, Amendments 1-3)."""
    from calibration import fit_p3
    from match_engine.fit3_industry import candidate_industries
    out = experiment_dir(args.out)
    doc = json.loads((out / "ids.json").read_text(encoding="utf-8"))
    labels = doc["labels"]
    profile, intelligence, identity, enrichment = load_inputs()
    block = fit_p3.build_profile(profile, intelligence, identity, enrichment)
    ads, rows = load_ads(doc["ids"]), scored_rows()
    level = (intelligence.get("candidateSummary") or {}).get("seniorityLevel")
    industries = candidate_industries(intelligence)
    pos = [i for i in doc["ids"] if labels[i]["polarity"] == "pos"]
    neg = [i for i in doc["ids"] if labels[i]["polarity"] == "neg"]
    apply_level = [i for i in pos if labels[i]["applyLevel"]]
    base = {i: RANK[baseline_tier(rows.get(i, {}))] for i in doc["ids"]}
    m_base = tie_auc(base, pos, neg)
    result = {"baseline": {"M": m_base, "inF5": tie_auc(base, [i for i in pos if labels[i]["f5"]], [i for i in neg if labels[i]["f5"]]),
                           "outsideF5": tie_auc(base, [i for i in pos if not labels[i]["f5"]], [i for i in neg if not labels[i]["f5"]])},
              "sets": {"pos": len(pos), "applyLevel": len(apply_level), "neg": len(neg),
                       "inF5": sum(1 for i in doc["ids"] if labels[i]["f5"]), "outsideF5": sum(1 for i in doc["ids"] if not labels[i]["f5"])},
              "approaches": {}}
    passing = []
    for which in ("p1", "p2", "p3"):
        runs = {lab: categories_of(out, which, lab, block, ads, rows, level, industries) for lab in ("run1", "run2")}
        if not runs["run1"]:
            continue
        a = runs["run1"]["cats"]
        rank1 = {i: RANK[c["collapsed"]] for i, c in a.items()}
        m1 = tie_auc(rank1, pos, neg)
        entry = {"M_run1": m1, "valid_run1": len(a), "invalid_run1": runs["run1"]["invalid"],
                 "M_inF5": tie_auc(rank1, [i for i in pos if labels[i]["f5"]], [i for i in neg if labels[i]["f5"]]),
                 "M_outsideF5": tie_auc(rank1, [i for i in pos if not labels[i]["f5"]], [i for i in neg if not labels[i]["f5"]]),
                 "categories_run1": dict(Counter(c["category"] for c in a.values())),
                 "strongOrExcellentShare_run1": round(sum(1 for c in a.values() if c["collapsed"] == "Strong") / max(1, len(a)), 3),
                 "byLabel_run1": {k: dict(Counter(a[i]["collapsed"] for i in ids if i in a)) for k, ids in (("pos", pos), ("neg", neg), ("applyLevel", apply_level))},
                 "secondOpinion_run1": dict(Counter(c["secondOpinion"] for c in a.values() if c["secondOpinion"])),
                 "answeredAfterStandardReask_run1": sum(1 for c in a.values() if c.get("tier") == STANDARD)}
        drops = [c["quoteDrop"] for c in a.values()]
        entry["quoteDropShare_run1"] = round(sum(d for d, _ in drops) / max(1, sum(n for _, n in drops)), 3)
        total = len(a) + runs["run1"]["invalid"]
        gates = {"G1 no Apply-level positive in Weak": all(a[i]["collapsed"] != "Weak" for i in apply_level if i in a),
                 "G4 validShare >= 0.95": len(a) / max(1, len(doc["ids"])) >= 0.95,
                 "G4 P3 quoteDropShare <= 0.25": which != "p3" or entry["quoteDropShare_run1"] <= 0.25}
        m_margin = 0.06
        if runs["run2"]:
            b = runs["run2"]["cats"]
            m2 = tie_auc({i: RANK[c["collapsed"]] for i, c in b.items()}, pos, neg)
            both = sorted(set(a) & set(b))
            same = sum(a[i]["collapsed"] == b[i]["collapsed"] for i in both) / max(1, len(both))
            swap = sum({a[i]["collapsed"], b[i]["collapsed"]} == {"Strong", "Weak"} for i in both) / max(1, len(both))
            sd = abs((m1 or 0) - (m2 or 0)) / math.sqrt(2)
            m_margin = max(0.06, 2 * sd)
            entry.update({"M_run2": m2, "SD": round(sd, 4), "stability": {"ads": len(both), "sameCollapsed": round(same, 3), "strongWeakSwap": round(swap, 3)}})
            gates["G3 sameCollapsed >= 0.85"] = same >= 0.85
            gates["G3 strongWeakSwap <= 0.03"] = swap <= 0.03
        else:
            gates["G3 run2 present"] = False
        entry["margin_m"] = round(m_margin, 4)
        gates["G2 M_run1 >= M_baseline - m"] = m1 is not None and m_base is not None and m1 >= m_base - m_margin
        entry["gates"] = gates
        entry["passes"] = all(gates.values())
        entry["flex"] = flex_figures(fit_p3.FEATURES[which], set(doc["ids"]), args.since)
        result["approaches"][which] = entry
        if entry["passes"]:
            passing.append(which)
    # decision rule (plan section 4): highest M_run1 among passing; within m of the best -> P3, then the cheaper
    choice = None
    if passing:
        best = max(passing, key=lambda w: result["approaches"][w]["M_run1"])
        close = [w for w in passing if result["approaches"][best]["M_run1"] - result["approaches"][w]["M_run1"] <= result["approaches"][best]["margin_m"]]
        choice = "p3" if "p3" in close else min(close, key=lambda w: (result["approaches"][w]["flex"]["flex"]["costTotal"]
                                                                       + result["approaches"][w]["flex"]["standard"]["costTotal"]))
    result["decision"] = {"passing": passing, "chosen": choice, "rule": "highest M_run1 among passing; within m of the best: P3, then the cheaper; none: failed, production stays on 1.7"}
    result["freezeMismatch"] = fit_p3.freeze_check()
    print(json.dumps(result, indent=1, default=str))
    return 0


def cmd_share(args) -> int:
    """The optional Active sample: Strong / Excellent share per approach (one run each), projected on today's Active size."""
    from calibration import fit_p3
    from match_engine.fit3_industry import candidate_industries
    out = experiment_dir(args.out)
    doc = json.loads((out / "ids.json").read_text(encoding="utf-8"))
    profile, intelligence, identity, enrichment = load_inputs()
    block = fit_p3.build_profile(profile, intelligence, identity, enrichment)
    ads, rows = load_ads(doc["ids"]), scored_rows()
    level = (intelligence.get("candidateSummary") or {}).get("seniorityLevel")
    industries = candidate_industries(intelligence)
    res = {}
    for which in ("p1", "p2", "p3"):
        got = categories_of(out, which, "run1", block, ads, rows, level, industries)
        if not got:
            continue
        cats = got["cats"]
        n, k = len(cats), sum(1 for c in cats.values() if c["collapsed"] == "Strong")
        p = k / n if n else 0
        z = 1.96
        centre, half = (p + z * z / (2 * n)) / (1 + z * z / n), z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n) if n else 0
        res[which] = {"answered": n, "categories": dict(Counter(c["category"] for c in cats.values())), "strongOrExcellentShare": round(p, 3),
                      "wilson95": [round(centre - half, 3), round(centre + half, 3)], "poolForProjection": doc.get("pool"),
                      "projectedStrongOrExcellent": [round((centre - half) * doc.get("pool", 0)), round((centre + half) * doc.get("pool", 0))],
                      "flex": flex_figures(fit_p3.FEATURES[which], set(doc["ids"]), args.since)}
    print(json.dumps({"goal": "Strong 50-150 (max 200)", "approaches": res}, indent=1))
    return 0


def main() -> int:
    use_real_settings()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("freeze")
    s = sub.add_parser("sample")
    s.add_argument("--out", type=Path, required=True)
    s.add_argument("--active-json", type=Path)
    s.add_argument("--target", type=int, default=30)
    s.add_argument("--adjacent", type=int, default=10)
    s.add_argument("--other", type=int, default=10)
    s.add_argument("--seed", type=int, default=20261130)
    e = sub.add_parser("estimate")
    e.add_argument("--out", type=Path, required=True)
    e.add_argument("--prompt", choices=("p1", "p2", "p3"), default="p3")
    e.add_argument("--tier", choices=("standard", "flex"), default="flex")
    r = sub.add_parser("run")
    r.add_argument("--out", type=Path, required=True)
    r.add_argument("--prompt", choices=("p1", "p2", "p3"), default="p3")
    r.add_argument("--label", choices=("run1", "run2"), required=True)
    r.add_argument("--tier", choices=("standard", "flex"), default="flex")
    r.add_argument("--restandard", action="store_true", help="a flex-unavailable call is re-asked ONCE at standard, counted, inside the same cap")
    r.add_argument("--max-usd", type=float)
    r.add_argument("--confirm", action="store_true")
    r.add_argument("--workers", type=int, default=4)
    p = sub.add_parser("report")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--variance", type=Path)
    lab = sub.add_parser("labelled")
    lab.add_argument("--out", type=Path, required=True)
    sa = sub.add_parser("sample-active")
    sa.add_argument("--out", type=Path, required=True)
    sa.add_argument("--active-json", type=Path)
    sa.add_argument("--n", type=int, default=100)
    sa.add_argument("--seed", type=int, default=20261201)
    c = sub.add_parser("compare")
    c.add_argument("--out", type=Path, required=True)
    c.add_argument("--since", default=None, help="ISO time: ledger rows from this time on only (the comparison's own runs)")
    sh = sub.add_parser("share")
    sh.add_argument("--out", type=Path, required=True)
    sh.add_argument("--since", default=None)
    args = ap.parse_args()
    return {"freeze": cmd_freeze, "sample": cmd_sample, "estimate": cmd_estimate, "run": cmd_run, "report": cmd_report,
            "labelled": cmd_labelled, "sample-active": cmd_sample_active, "compare": cmd_compare, "share": cmd_share}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
