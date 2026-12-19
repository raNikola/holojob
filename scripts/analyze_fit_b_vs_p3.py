#!/usr/bin/env python3
"""Experiment B against the fit assessment (P3), from existing artifacts only (owner brief 2026-11-30, Task B). ANALYSIS ONLY: no model call, no
threshold search, no write to the list, the store, Settings or any production file. Reads the B ratings in ~/holojob-eval/exp-b/ and the stored P3
answers (data/cache/fit-assessments.json, mapped by production fit_p3.categorize). Writes one result file under data/analytics/experiments/<name>/
(600 / 700) and prints ids and numbers only (never ad text, a quote, a must-have line, a B reason or profile text).

    .venv/bin/python scripts/analyze_fit_b_vs_p3.py --out /mnt/storage/apps/holojob/data/analytics/experiments/fit-b-vs-p3-20261130
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import analyze_fit_mapping as afm  # noqa: E402  (sets sys.path and the data env vars)

EXP_B = afm.EVAL_DIR / "exp-b"
P3_ORDER = {"Irrelevant": 0, "Weak": 1, "Possible": 2, "Strong": 3, "Excellent": 4}
POS_GROUPS = ("applied", "saved", "kept", "holdoutV2:apply", "fitCompareLabelled:posApply", "fitCompareLabelled:pos")
NEG_GROUPS = ("rejected", "holdoutV2:skip", "fitCompareLabelled:neg")


def ranks(xs: list[float]) -> list[float]:
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    out = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for k in range(i, j + 1):
            out[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return out


def spearman(a: list[float], b: list[float]) -> float | None:
    """Spearman's rho with average ranks for ties (Pearson on the ranks); None below 3 pairs or with a constant side."""
    if len(a) < 3:
        return None
    ra, rb = ranks(a), ranks(b)
    ma, mb = statistics.fmean(ra), statistics.fmean(rb)
    num = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    den = (sum((x - ma) ** 2 for x in ra) * sum((y - mb) ** 2 for y in rb)) ** 0.5
    return round(num / den, 3) if den else None


def auc(pos: list[float], neg: list[float]) -> float | None:
    """P(a positive outranks a negative), ties count half (Mann-Whitney). None when a side is empty."""
    if not pos or not neg:
        return None
    wins = sum(1.0 if p > n else 0.5 if p == n else 0.0 for p in pos for n in neg)
    return round(wins / (len(pos) * len(neg)), 3)


def describe(xs: list[float]) -> dict:
    if not xs:
        return {"n": 0}
    q = statistics.quantiles(xs, n=4, method="inclusive") if len(xs) > 1 else [xs[0]] * 3
    return {"n": len(xs), "min": min(xs), "q1": q[0], "median": q[1], "q3": q[2], "max": max(xs), "iqr": q[2] - q[0],
            "mean": round(statistics.fmean(xs), 1), "sd": round(statistics.pstdev(xs), 1)}


def b_ratings() -> dict[str, dict]:
    """{run label: {ad id: output}} for every B ratings file on disk."""
    out = {}
    for name in ("dev-run1", "dev-run2", "holdout-v2"):
        path = EXP_B / f"ratings-{name}.json"
        if path.exists():
            out[name] = {i: r["output"] for i, r in afm.load_json(path)["ratings"].items() if isinstance(r, dict) and isinstance(r.get("output"), dict)}
    return out


def b_fields(o: dict) -> dict:
    musts = [m for m in o.get("must_haves") or [] if isinstance(m, dict)]
    st = Counter(m.get("status") for m in musts)
    return {"score": o["score"], "musts": len(musts), "unmet": st["unmet"], "partial": st["partial"], "met": st["met"], "unclearMust": st["unclear"],
            "domain": o.get("domain_experience"), "seniority": o.get("seniority")}


def p3_for(ids: list[str]) -> tuple[dict[str, dict], dict]:
    """{ad id: P3 view} for the B ads that have a stored P3 answer, mapped by production code. Rows come from the scored list first, then the
    job-history ledger (measure_fit_b.load_ads), so an ad that left the list still finds its answer when the store has its key."""
    import fit_assess
    from calibration import fit_mapping_variants as fmv
    from calibration import fit_p3
    from measure_fit_b import load_ads
    ctx = fit_assess.load_context(afm.REAL_DATA / "profile" / "candidate-profile.json", afm.REAL_DATA / "intelligence" / "candidate-intelligence.json",
                                  afm.REAL_DATA / "profile-enrichment.json")
    entries = fit_assess.read_store(afm.STORE)
    rows = load_ads(ids)
    in_list = {r["jobId"] for r in afm.scored_rows()}
    t0 = fit_p3.thresholds()
    out, why = {}, Counter()
    for i in ids:
        row = rows.get(i)
        if row is None:
            why["no ad row (list or ledger)"] += 1
            continue
        if not (row.get("description") or "").strip():
            why["no description"] += 1
            continue
        entry = entries.get(fit_assess.ad_key(row))
        if not isinstance(entry, dict) or not isinstance(entry.get("reply"), dict):
            why["no stored P3 answer" + (" (in list)" if i in in_list else " (not in list)")] += 1
            continue
        second = row.get("roleClass") if row.get("roleClass") in fit_assess.ROLE_CLASSES and row.get("roleClassSource") != "fit" else None
        title, description, _ = fit_p3.ad_text(row)
        r = fit_p3.ratings(entry["reply"], description, title, ctx.block, ctx.level, ctx.industries)
        cat = fmv.categorize(r, second, fmv.BASELINE, t0)
        cov = cat["coverage"]
        out[i] = {"category": cat["category"], "rule": cat["rule"] or cat["reason"], "coverage": cov["coverage"], "core": cov["core"],
                  "missingCore": cov["missing"], "unclearCore": cov["unclear"], "R": r["R"], "T": r["T"], "S": r["S"], "D": r["D"], "I": r["I"],
                  "inList": i in in_list, "stamped": row.get("fitCategory")}
        why["P3 answer"] += 1
    return out, dict(why)


def histogram(xs: list[float], width: int = 5) -> dict[str, int]:
    c = Counter(int(x // width) * width for x in xs)
    return {f"{k}-{k + width - 1}": c[k] for k in range(int(min(xs) // width) * width, int(max(xs)) + 1, width)} if xs else {}


def gaps(xs: list[float], top: int = 5) -> list[dict]:
    s = sorted(set(xs))
    g = sorted(((b - a, a, b) for a, b in zip(s, s[1:])), reverse=True)[:top]
    return [{"gap": d, "between": [a, b], "below": sum(1 for x in xs if x <= a), "above": sum(1 for x in xs if x >= b)} for d, a, b in g]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    out_dir = afm.experiment_dir(args.out)
    runs = b_ratings()
    sets = {"dev44": set(runs.get("dev-run1", {})) | set(runs.get("dev-run2", {})), "holdoutV2": set(runs.get("holdout-v2", {}))}
    # one B score per ad: dev run1 (the run the noise check calls run1) and the holdout run; dev run2 only for stability
    primary = {**runs.get("dev-run1", {}), **runs.get("holdout-v2", {})}
    fields = {i: b_fields(o) for i, o in primary.items()}
    res: dict = {"inventory": {}, "stability": {}, "differentiation": {}, "ownerSignals": {}, "structure": {}}

    inv = res["inventory"]
    inv["files"] = {k: len(v) for k, v in runs.items()}
    inv["distinctAds"] = len(primary)
    inv["setOverlap"] = len(sets["dev44"] & sets["holdoutV2"])
    for name, ids in sets.items():
        f = [fields[i] for i in ids if i in fields]
        inv[name] = {"ads": len(f), "mustHavesPerAd": dict(Counter(x["musts"] for x in f)), "unmetPerAd": dict(Counter(x["unmet"] for x in f)),
                     "domainExperience": dict(Counter(x["domain"] for x in f)), "seniority": dict(Counter(x["seniority"] for x in f))}

    r1, r2 = runs.get("dev-run1", {}), runs.get("dev-run2", {})
    both = sorted(set(r1) & set(r2))
    if both:
        a, b = [r1[i]["score"] for i in both], [r2[i]["score"] for i in both]
        d = [abs(x - y) for x, y in zip(a, b)]
        f1, f2 = {i: b_fields(r1[i]) for i in both}, {i: b_fields(r2[i]) for i in both}
        res["stability"] = {"ads": len(both), "spearmanRun1Run2": spearman(a, b), "meanAbsDiff": round(statistics.fmean(d), 2), "maxAbsDiff": max(d),
                            "absDiffHistogram": dict(sorted(Counter(min(x // 5 * 5, 30) for x in d).items())),
                            "sameDomain": sum(f1[i]["domain"] == f2[i]["domain"] for i in both),
                            "sameSeniority": sum(f1[i]["seniority"] == f2[i]["seniority"] for i in both),
                            "sameUnmetCount": sum(f1[i]["unmet"] == f2[i]["unmet"] for i in both),
                            "sameMustCount": sum(f1[i]["musts"] == f2[i]["musts"] for i in both)}

    p3, why = p3_for(sorted(primary))
    inv["p3Overlap"] = why
    inv["p3OverlapIds"] = {"dev44": sorted(set(p3) & sets["dev44"]), "holdoutV2": sorted(set(p3) & sets["holdoutV2"])}
    both_ids = sorted(p3)

    # 2. differentiation on the ads with both
    bs = [fields[i]["score"] for i in both_ids]
    dif = res["differentiation"]
    dif["n"] = len(both_ids)
    dif["bScore"] = describe(bs)
    dif["bScoreAllB"] = describe([x["score"] for x in fields.values()])
    dif["p3Category"] = dict(Counter(p3[i]["category"] for i in both_ids))
    dif["p3CategoryStoredVsRecomputedMismatch"] = sum(1 for i in both_ids if p3[i]["inList"] and p3[i]["stamped"] != p3[i]["category"])
    covs = [p3[i]["coverage"] for i in both_ids if p3[i]["coverage"] is not None]
    dif["p3Coverage"] = describe(covs)
    dif["p3TopShare"] = round(sum(p3[i]["category"] in ("Excellent", "Strong") for i in both_ids) / len(both_ids), 3) if both_ids else None
    dif["bShareAtOrAbove"] = {str(c): round(sum(x >= c for x in bs) / len(bs), 3) for c in (60, 70, 75, 80, 85)} if bs else {}
    dif["spearmanB_vs_P3category"] = spearman(bs, [P3_ORDER[p3[i]["category"]] for i in both_ids])
    cov_ids = [i for i in both_ids if p3[i]["coverage"] is not None]
    dif["spearmanB_vs_P3coverage"] = spearman([fields[i]["score"] for i in cov_ids], [p3[i]["coverage"] for i in cov_ids])
    dif["bScoreByP3Category"] = {c: describe([fields[i]["score"] for i in both_ids if p3[i]["category"] == c]) for c in P3_ORDER
                                 if any(p3[i]["category"] == c for i in both_ids)}
    # where P3's criterion is flat, does B's matching field vary?
    dif["crossTab"] = {
        "P3 S x B seniority": dict(Counter(f"{p3[i]['S']} | {fields[i]['seniority']}" for i in both_ids)),
        "P3 D x B domain": dict(Counter(f"{p3[i]['D']} | {fields[i]['domain']}" for i in both_ids)),
        "P3 T x B domain": dict(Counter(f"{p3[i]['T']} | {fields[i]['domain']}" for i in both_ids)),
        "P3 missingCore x B unmet": dict(Counter(f"{p3[i]['missingCore']} | {fields[i]['unmet']}" for i in both_ids)),
    }
    dif["p3CriterionFlatness"] = {k: dict(Counter(str(p3[i][k]) for i in both_ids)) for k in ("R", "T", "S", "D", "I", "missingCore")}
    dif["bFieldSpread"] = {k: dict(Counter(str(fields[i][k]) for i in both_ids)) for k in ("seniority", "domain", "unmet", "musts")}
    dif["bScoreByBField"] = {k: {str(v): describe([fields[i]["score"] for i in both_ids if fields[i][k] == v]) for v in sorted({fields[i][k] for i in both_ids}, key=str)}
                             for k in ("seniority", "domain", "unmet")}

    # 3. owner signals
    groups = afm.controls()
    gains = {**afm.load_json(EXP_B / "labels-prefreeze.json")["gains"], **afm.load_json(EXP_B / "labels-holdout-v2.json")["gains"]}
    pos = set().union(*(groups.get(g, set()) for g in POS_GROUPS))
    neg = set().union(*(groups.get(g, set()) for g in NEG_GROUPS)) - pos
    table = []
    for i in sorted(primary):
        sig = sorted(g for g, ids in groups.items() if i in ids)
        if sig or gains.get(i) is not None:
            table.append({"id": i, "signals": sig, "bGain": gains.get(i), "B": fields[i]["score"], "P3": p3[i]["category"] if i in p3 else None,
                          "polarity": "pos" if i in pos else "neg" if i in neg else None})
    sig = res["ownerSignals"]
    sig["table"] = table
    sig["groupCountsAmongBAds"] = {g: len(ids & set(primary)) for g, ids in sorted(groups.items()) if ids & set(primary)}
    pb = [fields[i]["score"] for i in primary if i in pos]
    nb = [fields[i]["score"] for i in primary if i in neg]
    sig["allBAds"] = {"posN": len(pb), "negN": len(nb), "aucB": auc(pb, nb), "posB": describe(pb), "negB": describe(nb)}
    pp = [i for i in both_ids if i in pos]
    nn = [i for i in both_ids if i in neg]
    sig["bothBAndP3"] = {"posN": len(pp), "negN": len(nn),
                         "aucB": auc([fields[i]["score"] for i in pp], [fields[i]["score"] for i in nn]),
                         "aucP3category": auc([P3_ORDER[p3[i]["category"]] for i in pp], [P3_ORDER[p3[i]["category"]] for i in nn]),
                         "aucP3coverage": auc([p3[i]["coverage"] or 0 for i in pp], [p3[i]["coverage"] or 0 for i in nn]),
                         "posP3": dict(Counter(p3[i]["category"] for i in pp)), "negP3": dict(Counter(p3[i]["category"] for i in nn))}
    # B's own graded labels (dev overall 0..3, holdout apply 3 / maybe 1.5 / skip 0), every B ad with a gain
    lab = [i for i in primary if gains.get(i) is not None]
    sig["bLabels"] = {"n": len(lab), "spearmanB_vs_gain": spearman([fields[i]["score"] for i in lab], [gains[i] for i in lab]),
                      "withP3": len([i for i in lab if i in p3]),
                      "spearmanB_vs_gain_withP3": spearman([fields[i]["score"] for i in lab if i in p3], [gains[i] for i in lab if i in p3]),
                      "spearmanP3_vs_gain": spearman([P3_ORDER[p3[i]["category"]] for i in lab if i in p3], [gains[i] for i in lab if i in p3])}

    # 4. structure of B's own scores (description, never a proposal)
    allb = [x["score"] for x in fields.values()]
    res["structure"] = {"n": len(allb), "histogram5": histogram(allb), "distinctValues": len(set(allb)), "valueCounts": dict(sorted(Counter(allb).items())),
                        "largestGaps": gaps(allb)}

    from calibration.fit_p3 import write_private_json
    write_private_json(out_dir / "report.json", res)
    print(json.dumps(res, indent=1, default=str))
    print(f"written: {out_dir / 'report.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
