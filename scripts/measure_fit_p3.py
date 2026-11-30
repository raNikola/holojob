#!/usr/bin/env python3
"""Fit P3 test 1 (owner decision 2026-11-30): P3 twice on the flex tier on 50 unlabelled Active ads; the reading's own re-run is the noise reference
(scripts/measure_extraction_variance.py). EVALUATION ONLY: writes only under data/analytics/experiments/<name>/ (600 / 700) and changes no score.
Prints counts, ids and numbers; never ad text, profile text or a quote.

    .venv/bin/python scripts/measure_fit_p3.py freeze                                   # write python/calibration/fit_p3/freeze.json (hashes)
    .venv/bin/python scripts/measure_fit_p3.py sample   --out DIR [--active-json FILE] [--target 30 --adjacent 10 --other 10] [--seed 20261130]
    .venv/bin/python scripts/measure_fit_p3.py estimate --out DIR [--tier flex]          # builds and scans every request; sends nothing
    .venv/bin/python scripts/measure_fit_p3.py run      --out DIR --label run1 --tier flex --max-usd N --confirm    # PAID; owner only
    .venv/bin/python scripts/measure_fit_p3.py report   --out DIR [--variance FILE]      # offline: mapping, pass bars, ledger cost

DIR must be a folder under /srv/holojob/data/analytics/experiments/ (owner: no data copies outside /srv/holojob). A paid run needs --confirm AND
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

ROOT = Path(__file__).resolve().parents[1]
for sub in ("cv_analysis", "llm", "job_scoring"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))
REAL_DATA = Path("/srv/holojob/data")
EXPERIMENTS = REAL_DATA / "analytics" / "experiments"
PROFILE = REAL_DATA / "profile" / "candidate-profile.json"
INTELLIGENCE = REAL_DATA / "intelligence" / "candidate-intelligence.json"
SCORED = REAL_DATA / "jobs" / "scored_jobs.json"
EVAL_DIR = Path.home() / "holojob-eval"
STANDARD = "standard"
# The real Settings, AI ledger (limits) and key store, wherever this runs (a worktree has no data/): a run must never start a ledger of its own.
for _env, _dir in (("HOLOJOB_CONFIG_DIR", "config"), ("HOLOJOB_AI_DIR", "ai"), ("HOLOJOB_SECRETS_DIR", "secrets")):
    os.environ.setdefault(_env, str(REAL_DATA / _dir))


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
    return {r["jobId"]: r for r in json.loads(SCORED.read_text(encoding="utf-8"))["jobs"]}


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
    apps = json.loads((REAL_DATA / "applications" / "applications.json").read_text(encoding="utf-8"))["applications"]
    out |= {(a.get("posting") or {}).get("jobId") for a in apps.values()} - {None}
    state = json.loads((REAL_DATA / "jobs" / "job-state.json").read_text(encoding="utf-8"))["jobs"]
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
def build_requests(out: Path):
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
        prompts[i] = fit_p3.build_prompt("p3", block, ads[i], identity)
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


def cmd_estimate(args) -> int:
    from calibration import fit_p3
    out = experiment_dir(args.out)
    block, _, _, _, prompts, truncated, missing, leaks = build_requests(out)
    selection, _, out_tokens, worst, at_tier = price_of(prompts, args.tier)
    import ai_gate
    totals = ai_gate.totals(None, ai_gate.load_settings())
    chars = sorted(len(p) for p in prompts.values())
    print(json.dumps({"ads": len(prompts), "withoutText": missing, "truncated": truncated, "privacyScanHits": len(leaks),
                      "freezeMismatch": fit_p3.freeze_check(), "profileSha256": block["sha256"], "profileCounts": block["counts"],
                      "promptCharsMedian": chars[len(chars) // 2] if chars else None, "promptCharsMax": chars[-1] if chars else None,
                      "model": f"{selection['provider']}/{selection['model']}", "tier": args.tier,
                      "worstCaseOutputTokensPerCall": out_tokens, "upperBoundUsdPerRunAtStandard": worst, "upperBoundUsdPerRunAtTier": at_tier,
                      "spentToday": totals["today"]["cost"], "spentThisMonth": totals["thisMonth"]["cost"]}, indent=1))
    print("nothing sent. A paid run needs --label, --max-usd N and --confirm.")
    return 0


def cmd_run(args) -> int:
    if not (args.confirm and args.max_usd):
        print("a paid run needs --confirm and --max-usd", file=sys.stderr)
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
    block, profile, _, _, prompts, _, _, leaks = build_requests(out)
    for i in leaks:
        prompts.pop(i, None)
    selection, worst_price, out_tokens, worst, _ = price_of(prompts, args.tier)
    if worst is None and prompts:
        print("stopped: no price for this model; nothing was sent")
        return 1
    path = out / f"replies-{args.label}.json"
    freeze_sha = hashlib.sha256((fit_p3.HERE / "freeze.json").read_bytes()).hexdigest()
    store = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {
        "freezeSha256": freeze_sha, "profileSha256": block["sha256"], "tier": args.tier, "replies": {}}
    if store.get("freezeSha256") != freeze_sha or store.get("profileSha256") != block["sha256"]:
        print("stopped: this replies file was made under another freeze or profile; use a new --label")
        return 1
    todo = [i for i in prompts if i not in store["replies"]]
    if not todo:
        print("nothing to ask")
        return 0
    os.environ[ai_gate.TRIGGER_ENV] = ai_gate.MANUAL
    with ai_gate.context(feature=fit_p3.FEATURE):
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
        mine = {r.get("id") for r in rows if r.get("type") == "call" and r.get("feature") == fit_p3.FEATURE and r.get("decision") == "allowed"
                and datetime.fromisoformat(r["ts"]) >= started}
        return sum(float(r.get("cost") or 0) for r in rows if r.get("type") == "result" and r.get("id") in mine)

    def one(i: str) -> str:
        if stop.is_set():
            return "refused"
        prompt = prompts[i]
        if owner_leaks(prompt, profile):
            stop.set()
            return "refused"
        # the cap holds: billed so far + every call in flight at its worst case at STANDARD rates + this call at its worst case
        w = tokens_of(len(prompt)) * worst_price["inputPerMTok"] / 1e6 + out_tokens * worst_price["outputPerMTok"] / 1e6
        with lock:
            if billed() + spent["inFlight"] + w > args.max_usd:
                stop.set()
                spent["reason"] = f"the next call could pass the ${args.max_usd:.2f} cap"
                return "refused"
            spent["inFlight"] += w
            spent["calls"] += 1
        try:
            with ai_gate.context(feature=fit_p3.FEATURE, job_id=i):
                reply = complete_json(prompt, schema=None, model=selection["model"], provider=selection["provider"], service_tier=args.tier)
        except GuardrailRefused:
            return "refused"
        except FlexUnavailable:  # counted, never retried at standard
            return "flexUnavailable"
        except Exception:
            return "failed"
        finally:
            with lock:
                spent["inFlight"] -= w
        if not fit_p3.valid_reply(reply):
            with lock:
                store.setdefault("invalid", []).append(i)
                fit_p3.write_private_json(path, store)
            return "invalid"
        with lock:
            store["replies"][i] = {"raw": reply, "model": selection["model"]}
            fit_p3.write_private_json(path, store)
        return "ok"

    counts = Counter()
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        for r in pool.map(one, todo):
            counts[r] += 1
    print(json.dumps({"asked": len(todo), **counts, "modelCalls": spent["calls"], "billedUsd": round(billed(), 4),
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
        p = out / f"replies-{label}.json"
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


def main() -> int:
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
    e.add_argument("--tier", choices=("standard", "flex"), default="flex")
    r = sub.add_parser("run")
    r.add_argument("--out", type=Path, required=True)
    r.add_argument("--label", choices=("run1", "run2"), required=True)
    r.add_argument("--tier", choices=("standard", "flex"), default="flex")
    r.add_argument("--max-usd", type=float)
    r.add_argument("--confirm", action="store_true")
    r.add_argument("--workers", type=int, default=4)
    p = sub.add_parser("report")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--variance", type=Path)
    args = ap.parse_args()
    return {"freeze": cmd_freeze, "sample": cmd_sample, "estimate": cmd_estimate, "run": cmd_run, "report": cmd_report}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
