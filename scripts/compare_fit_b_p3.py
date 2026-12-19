#!/usr/bin/env python3
"""Task C (owner brief 2026-11-30): the pre-registered B vs P3 comparison. Criteria and sets: python/calibration/fit_b_vs_p3/ (PREREG.md, sets.json,
their sha256 in PREREG.sha256). ANALYSIS ONLY: no model call, no write to the list, the fit store, Settings or any production file. The paid steps
(B runs, P3 on the holdout ads) are owner-run with measure_fit_b.py / fit_assess.py; this script only freezes the sets and evaluates the result.
Prints ids and numbers only (never ad text, a quote, a must-have line, a B reason or profile text).

    .venv/bin/python scripts/compare_fit_b_p3.py freeze                 # once, before any paid call: sets.json + the private frozen labels
    .venv/bin/python scripts/compare_fit_b_p3.py status                 # which sets have B / P3 answers now (free, read only)
    .venv/bin/python scripts/compare_fit_b_p3.py report --out /mnt/storage/apps/holojob/data/analytics/experiments/fit-b-vs-p3-taskC

The outcome is one of "justifies further study", "does not justify further study", "insufficient data" (PREREG.md section 5). It never states
that B is better than P3 and never decides a replacement.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import analyze_fit_b_vs_p3 as ab  # noqa: E402  (sets sys.path and the data env vars through analyze_fit_mapping)
import analyze_fit_mapping as afm  # noqa: E402

PREREG_DIR = ROOT / "python" / "calibration" / "fit_b_vs_p3"
SETS = PREREG_DIR / "sets.json"
EXP_B = afm.EVAL_DIR / "exp-b"
PRIVATE = afm.EVAL_DIR / "exp-b-vs-p3"          # frozen labels (ids -> polarity), mode 600; outside the repo
LABELS = PRIVATE / "labels-frozen.json"
# P3 on the holdout-v2 ads without a stored answer: the P3 experiment runner (measure_fit_p3.py, the same frozen prompt and profile block as
# production fit_assess) writes replies only here, never to the fit store, so the Active list is untouched. fit_assess itself makes no paid call
# for these ads: they are closed or not found (row_state.no_paid_call).
P3_HOLDOUT_DIR = afm.EXPERIMENTS / "fit-b-vs-p3-holdout-p3"
B_SUMMARY = "54f05cf3cd53"
B_MODEL = "openai/gpt-6-luna"
P3_ORDER = ab.P3_ORDER

# Thresholds of PREREG.md section 4 (fixed before any paid call)
STABILITY_MIN = 0.90
STABILITY_MIN_ADS = 40
MIN_PER_CLASS = 6
B_AUC_MIN = 0.70


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_private(path: Path, data) -> None:
    from calibration.fit_p3 import write_private_json
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    write_private_json(path, data)


def b_runs() -> dict[str, dict]:
    """{label: {ad id: output}} of every B ratings file made from the frozen summary with the frozen model; other files are listed and skipped."""
    out, skipped = {}, {}
    for path in sorted(EXP_B.glob("ratings-*.json")):
        data = afm.load_json(path)
        label = path.stem.removeprefix("ratings-")
        ok = {i: r["output"] for i, r in data.get("ratings", {}).items()
              if isinstance(r, dict) and isinstance(r.get("output"), dict) and B_MODEL.endswith("/" + str(r.get("model")))}
        if not str(data.get("summarySha256", "")).startswith(B_SUMMARY):
            skipped[label] = "other summary"
            continue
        out[label] = ok
    return out | ({"_skipped": skipped} if skipped else {})


def polarity() -> dict[str, str]:
    """pos / neg of every id from the owner's signals as they are now (analyze_fit_b_vs_p3 groups); frozen by `freeze`."""
    groups = afm.controls()
    pos = set().union(*(groups.get(g, set()) for g in ab.POS_GROUPS))
    neg = set().union(*(groups.get(g, set()) for g in ab.NEG_GROUPS)) - pos
    return {**{i: "pos" for i in pos}, **{i: "neg" for i in neg}}


def p3_status(ids: list[str]) -> dict[str, str]:
    """Why each ad has or lacks a current P3 answer, by fit_assess.plan's own rules (read only; no lock, no run record)."""
    import fit_assess
    import run_budget
    from measure_fit_b import load_ads
    ctx = fit_assess.load_context(afm.REAL_DATA / "profile" / "candidate-profile.json", afm.REAL_DATA / "intelligence" / "candidate-intelligence.json",
                                  afm.REAL_DATA / "profile-enrichment.json")
    entries = fit_assess.read_store(afm.STORE)
    prior = run_budget.prior_view(afm.SCORED)
    rows = load_ads(ids)
    out = {}
    for i in ids:
        row = rows.get(i)
        if row is None:
            out[i] = "no ad row"
            continue
        g = fit_assess.plan([row], entries, ctx.block["sha256"], ctx.version, prior)
        out[i] = ("runnable" if g["todo"] else "current answer" if g["current"] else "not read yet" if g["notRead"] else "Blocked" if g["blocked"]
                  else "no text" if g["noText"] else "no paid call" if g["skipped"] else "other")
        if out[i] == "runnable" and g["stale"]:
            out[i] = "runnable (stale answer)"
    return out


def cmd_freeze(_args) -> int:
    if SETS.exists():
        print(f"refused: {SETS} exists; the sets are frozen. A change needs an amendment (PREREG.md).")
        return 1
    dev = sorted(afm.load_json(EXP_B / "ratings-dev-run1.json")["ratings"])
    hold = sorted(afm.load_json(EXP_B / "ratings-holdout-v2.json")["ratings"])
    have_b = set(dev) | set(hold)
    pol = polarity()
    have_p3 = set(ab.p3_for(sorted(set(pol) | set(hold)))[0])
    labelled8 = sorted(i for i in pol if i in have_p3 and i not in have_b)
    t1 = afm.load_json(afm.EXPERIMENTS / "fit-p3-test1" / "ids.json")
    t1 = t1.get("ids") if isinstance(t1, dict) else t1
    test1 = sorted(set(ab.p3_for(sorted(t1))[0]))
    holdout_missing = sorted(set(hold) - have_p3)
    oos = sorted((set(hold) | set(labelled8)) - set(dev))
    labels = {i: pol[i] for i in oos if i in pol}
    sets = {"version": 1, "frozenAt": afm.datetime.now(afm.timezone.utc).isoformat(),
            "dev44": dev, "holdoutV2": hold, "labelledNoB": labelled8, "test1WithP3": test1, "holdoutV2WithoutP3": holdout_missing,
            "outOfSample": oos, "labelsSha256": None,
            "bFrozen": {"summarySha256Prefix": B_SUMMARY, "model": B_MODEL, "scope": "public_cv_plus_confirmed_C"}}
    write_private(LABELS, {"labels": labels})
    write_private(P3_HOLDOUT_DIR / "ids.json", {"ids": holdout_missing, "sha256": hashlib.sha256(json.dumps(holdout_missing).encode()).hexdigest()})
    sets["labelsSha256"] = sha(LABELS)
    SETS.write_text(json.dumps(sets, indent=1) + "\n", encoding="utf-8")
    for name in ("labelledNoB", "test1WithP3", "holdoutV2WithoutP3"):
        (PREREG_DIR / f"ids-{name}.json").write_text(json.dumps(sets[name]) + "\n", encoding="utf-8")
    print(json.dumps({k: len(v) if isinstance(v, list) else v for k, v in sets.items()}, indent=1))
    print("labels:", {"pos": sum(v == "pos" for v in labels.values()), "neg": sum(v == "neg" for v in labels.values()), "unlabelled": len(oos) - len(labels)})
    print("P3 status of holdoutV2WithoutP3:", json.dumps(dict(ab.Counter(p3_status(holdout_missing).values()))))
    return 0


def cmd_status(_args) -> int:
    sets = afm.load_json(SETS)
    runs = b_runs()
    p3, _ = ab.p3_for(sorted(set(sets["outOfSample"]) | set(sets["test1WithP3"]) | set(sets["labelledNoB"])))
    print(json.dumps({"bRuns": {k: len(v) for k, v in runs.items() if k != "_skipped"}, "bSkipped": runs.get("_skipped", {}),
                      "labelledNoB with B": sum(any(i in r for k, r in runs.items() if k != "_skipped") for i in sets["labelledNoB"]),
                      "holdoutV2WithoutP3 with P3 now": sum(i in p3 for i in sets["holdoutV2WithoutP3"]),
                      "holdoutV2WithoutP3 P3 status": dict(ab.Counter(p3_status(sets["holdoutV2WithoutP3"]).values()))}, indent=1))
    return 0


def p3_answers(ids: list[str]) -> tuple[dict[str, dict], dict]:
    """P3 views: the stored production answer first; for an ad without one, the holdout run's reply (replies-p3-run1.json), mapped by the same
    production code (fit_p3.ratings + categorize, same second-opinion rule). {id: view}, {source: count}."""
    import fit_assess
    from calibration import fit_mapping_variants as fmv
    from calibration import fit_p3
    from measure_fit_b import load_ads
    out, _ = ab.p3_for(ids)
    source = {"store": len(out), "holdoutRun": 0}
    path = P3_HOLDOUT_DIR / "replies-p3-run1.json"
    missing = [i for i in ids if i not in out]
    if not (missing and path.exists()):
        return out, source
    replies = afm.load_json(path)["replies"]
    ctx = fit_assess.load_context(afm.REAL_DATA / "profile" / "candidate-profile.json", afm.REAL_DATA / "intelligence" / "candidate-intelligence.json",
                                  afm.REAL_DATA / "profile-enrichment.json")
    rows = load_ads(missing)
    t0 = fit_p3.thresholds()
    for i in missing:
        entry, row = replies.get(i), rows.get(i)
        if not (isinstance(entry, dict) and isinstance(entry.get("raw"), dict) and row):
            continue
        second = row.get("roleClass") if row.get("roleClass") in fit_assess.ROLE_CLASSES and row.get("roleClassSource") != "fit" else None
        title, description, _ = fit_p3.ad_text(row)
        r = fit_p3.ratings(entry["raw"], description, title, ctx.block, ctx.level, ctx.industries)
        cat = fmv.categorize(r, second, fmv.BASELINE, t0)
        out[i] = {"category": cat["category"], "coverage": cat["coverage"]["coverage"]}
        source["holdoutRun"] += 1
    return out, source


def signals(ids, b, p3) -> dict[str, dict]:
    """{signal: {id: value}}: B score; P3 coverage (None -> 0, PREREG 4.2); P3 category as its order."""
    return {"B": {i: b[i] for i in ids if i in b},
            "P3coverage": {i: (p3[i]["coverage"] or 0.0) for i in ids if i in p3},
            "P3category": {i: P3_ORDER[p3[i]["category"]] for i in ids if i in p3}}


def separation(ids, labels, sig) -> dict:
    out = {}
    for name, vals in sig.items():
        pos = [vals[i] for i in ids if i in vals and labels.get(i) == "pos"]
        neg = [vals[i] for i in ids if i in vals and labels.get(i) == "neg"]
        out[name] = {"posN": len(pos), "negN": len(neg), "auc": ab.auc(pos, neg),
                     "medianPos": statistics.median(pos) if pos else None, "medianNeg": statistics.median(neg) if neg else None}
    return out


def cmd_report(args) -> int:
    out_dir = afm.experiment_dir(args.out)
    sets = afm.load_json(SETS)
    if LABELS.exists() and sha(LABELS) != sets["labelsSha256"]:
        raise SystemExit("refused: the frozen labels changed since the freeze")
    labels = afm.load_json(LABELS)["labels"]
    runs = b_runs()
    res: dict = {"setsSha256": sha(SETS), "bRuns": {k: len(v) for k, v in runs.items() if k != "_skipped"}, "bSkipped": runs.get("_skipped", {})}

    # 4.1 stability: the two test1 runs
    r1, r2 = runs.get("test1-run1", {}), runs.get("test1-run2", {})
    both = sorted(set(r1) & set(r2) & set(sets["test1WithP3"]))
    rho = ab.spearman([r1[i]["score"] for i in both], [r2[i]["score"] for i in both]) if both else None
    res["stability"] = {"ads": len(both), "spearman": rho, "pass": bool(len(both) >= STABILITY_MIN_ADS and rho is not None and rho >= STABILITY_MIN),
                        "meanAbsDiff": round(statistics.fmean(abs(r1[i]["score"] - r2[i]["score"]) for i in both), 2) if both else None}

    # B score per ad: the holdout-v2 run, the labelled run, test1 run1 (descriptive only)
    b = {}
    for label in ("holdout-v2", "labelled8", "test1-run1"):
        b.update({i: o["score"] for i, o in runs.get(label, {}).items() if i not in b})
    oos = [i for i in sets["outOfSample"] if i in labels]
    p3, res["p3Source"] = p3_answers(sorted(set(oos) | set(sets["test1WithP3"]) | set(sets["dev44"])))
    sig = signals(oos, b, p3)
    common = [i for i in oos if all(i in v for v in sig.values())]
    res["outOfSample"] = {"common": separation(common, labels, sig), "available": separation(oos, labels, sig),
                          "commonIds": common, "label": "direction only (small N)"}

    # in-sample, never evidence of generalisation: dev44 run1
    dev_b = {i: o["score"] for i, o in runs.get("dev-run1", {}).items()}
    dev_labels = {i: v for i, v in polarity().items() if i in set(sets["dev44"])}
    dev_ids = [i for i in sets["dev44"] if i in dev_labels]
    res["inSampleDev44"] = separation(dev_ids, dev_labels, signals(dev_ids, dev_b, p3))

    # descriptive (not a criterion): test1 distributions
    t = [i for i in sets["test1WithP3"] if i in r1 and i in p3]
    res["test1Descriptive"] = {"n": len(t), "B": ab.describe([r1[i]["score"] for i in t]), "P3category": dict(ab.Counter(p3[i]["category"] for i in t)),
                               "spearmanB_vs_P3coverage": ab.spearman([r1[i]["score"] for i in t], [p3[i]["coverage"] or 0.0 for i in t])}

    # 5. outcome
    c = res["outOfSample"]["common"]
    enough = c["B"]["posN"] >= MIN_PER_CLASS and c["B"]["negN"] >= MIN_PER_CLASS and len(both) >= STABILITY_MIN_ADS
    if not enough:
        outcome = "insufficient data"
    else:
        direction = c["B"]["medianPos"] > c["B"]["medianNeg"]
        auc_b = c["B"]["auc"] or 0.0
        ok = res["stability"]["pass"] and direction and auc_b >= B_AUC_MIN and auc_b >= (c["P3category"]["auc"] or 0.0)
        outcome = "justifies further study" if ok else "does not justify further study"
        res["checks"] = {"stability": res["stability"]["pass"], "medianDirection": direction, "bAucAtLeast0.70": auc_b >= B_AUC_MIN,
                         "bAucAtLeastP3category": auc_b >= (c["P3category"]["auc"] or 0.0)}
    res["outcome"] = outcome
    write_private(out_dir / "report.json", res)
    print(json.dumps(res, indent=1, default=str))
    print(f"written: {out_dir / 'report.json'}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("freeze")
    sub.add_parser("status")
    p = sub.add_parser("report")
    p.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    return {"freeze": cmd_freeze, "status": cmd_status, "report": cmd_report}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
