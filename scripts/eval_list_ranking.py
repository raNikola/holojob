#!/usr/bin/env python3
"""Which order puts the strongest Active ads on top (owner brief 2026-12-01, "Jobs list: most relevant first"). OFFLINE: no model call, no write
anywhere (stdout only: ids, counts, AUCs), no production change. Existing signals only: the stored P3 answers (mapped by production code), the role
class, the Blocked gates, the engine answer where present and the old score (matchScore).

    scripts/node-sandbox node scripts/list-active-groups.js --detail > ACTIVE.json      # the live Active list (ids and groups only)
    /mnt/storage/apps/holojob/.venv/bin/python scripts/eval_list_ranking.py --active ACTIVE.json

PRE-REGISTERED (fixed in this file and committed before the first run; nothing below is tuned on the result)

Labels (owner signals, ids only): positives = applied (an application, or status applied_manually) + holdout-v2 "apply" verdicts + fit-compare
labels at apply level; negatives = rejected status + holdout-v2 "skip" verdicts (with or without a stated eligibility barrier) + fit-compare negative
labels. An id in both sets is dropped. Maybe, saved, kept, voided applications and fit-compare "pos" (below apply level) are excluded. A labelled ad needs
an ad row (the scored list, else the history ledger); every candidate is measured on that same set.

Shared structure (product rule, the same for every candidate except the status quo): open assessed ads (a P3 answer with a coverage value) first,
then "different track" ads where a candidate demotes them, then ads without coverage (not read, no P3 answer, or a P3 answer with no resolved core
unit), then Blocked. Closed is ignored here (labelled ads are old; the product puts closed ads last whatever the order).
"Different track" = role class "other" (the Other role badge) or P3's function rating "different".

Candidates (higher = better inside the assessed group; a missing value sorts below every present one in its group):
    A  default          coverage, different track demoted
    B  coverage         coverage alone
    C  category         P3 category, then coverage
    D  status quo       today's order: no-answer group first, then category (Excellent .. Irrelevant), Blocked last; ties inside a category
    E  old score        matchScore
    F  engine           engineShadow.fit
    G  avg(cov, score)  mean of the percentile ranks of coverage and matchScore (ranks over the Active list plus the labelled ads), demoted
    H  avg(cov, engine) same with engineShadow.fit; a missing component is left out of the mean
    I  avg(cov, score, engine)  same with all three

Measures: AUC of positives over negatives on each candidate's position, ties counted 0.5 on the candidate's own value (no date tie-break);
the percentile of each positive in the Active list (share of Active ads ranked below it, ties 0.5; 1 = top). Leave-one-out: for every labelled ad,
the candidate with the best AUC on the others is picked and that ad's percentile is read under it; the AUC of those held-out percentiles is
reported beside the default's.

Margin rule: candidate X replaces the default A only if ALL hold:
    1. AUC(X) - AUC(A) >= 0.05;
    2. the paired bootstrap 95% interval of AUC(X) - AUC(A) (2000 resamples of the labelled ads within each class, seed 20261201) is above 0;
    3. X is the pick in >= 90% of the leave-one-out folds;
    4. the mean percentile of the positives under X is not lower than under A.
Several qualifying: the largest AUC gain. None: the default stays.
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import analyze_fit_mapping as afm  # noqa: E402  (sets sys.path and the data env vars)

DEFAULT = "A"
MARGIN_AUC, LOO_SHARE, BOOT_N, SEED = 0.05, 0.90, 2000, 20261201
CAT_ORDER = {"Irrelevant": 0, "Weak": 1, "Possible": 2, "Strong": 3, "Excellent": 4}
# group bases: higher = nearer the top
TOP, DEMOTED, NO_COVERAGE, BLOCKED = 30.0, 20.0, 10.0, 0.0
MISSING = -0.5  # a missing value inside a group: below every present value (values are in [0, 1])


def labels() -> tuple[set[str], set[str], dict]:
    g = afm.controls()
    pos = g.get("applied", set()) | g.get("holdoutV2:apply", set()) | g.get("fitCompareLabelled:posApply", set())
    neg = g.get("rejected", set()) | g.get("holdoutV2:skip", set()) | g.get("holdoutV2:skip-eligBarrier", set()) | g.get("fitCompareLabelled:neg", set())
    both = pos & neg
    return pos - both, neg - both, {"inBoth": len(both)}


def is_blocked(row: dict) -> bool:
    return bool(row.get("blockedBy")) or row.get("applyRecommendation") == "Blocked"


def signals(rows: dict[str, dict]) -> dict[str, dict]:
    """{id: {cov, cat, different, blocked, score, engine}} from the rows and the stored P3 answers (production mapping)."""
    from calibration import fit_mapping_variants as fmv
    from calibration import fit_p3
    assessed, _, _ = afm.assess_rows(list(rows.values()))
    t0 = fit_p3.thresholds()
    p3 = {}
    for row, r, second, _ in assessed:
        cat = fmv.categorize(r, second, fmv.BASELINE, t0)
        p3[row["jobId"]] = {"cov": fit_p3.coverage(r["C"])["coverage"], "cat": cat["category"], "R": r["R"]}
    out = {}
    for i, row in rows.items():
        p = p3.get(i)
        eng = row.get("engineShadow") if isinstance(row.get("engineShadow"), dict) else None
        score = row.get("matchScore")
        out[i] = {"cov": p["cov"] if p else None, "cat": p["cat"] if p else None,
                  "different": row.get("roleClass") == "other" or (p is not None and p["R"] == "different"),
                  "blocked": is_blocked(row), "score": score / 100 if isinstance(score, (int, float)) else None,
                  "engine": eng["fit"] / 100 if eng and isinstance(eng.get("fit"), (int, float)) else None}
    return out


def pct_ranks(values: dict[str, float | None]) -> dict[str, float | None]:
    """Percentile rank (0..1, ties averaged) of each present value among the present values."""
    present = sorted((v, i) for i, v in values.items() if v is not None)
    out: dict[str, float | None] = {i: None for i in values}
    n = len(present)
    k = 0
    while k < n:
        j = k
        while j + 1 < n and present[j + 1][0] == present[k][0]:
            j += 1
        rank = ((k + j) / 2) / (n - 1) if n > 1 else 0.5
        for m in range(k, j + 1):
            out[present[m][1]] = rank
        k = j + 1
    return out


def candidates(sig: dict[str, dict]) -> dict[str, dict[str, float]]:
    """{candidate: {id: key}} over every id in `sig` (higher = better)."""
    ref = {i: s for i, s in sig.items() if s["cov"] is not None and not s["blocked"]}  # the rank reference: assessed, open
    pr = {k: pct_ranks({i: ref[i][k] for i in ref}) for k in ("cov", "score", "engine")}

    def avg(i, parts):
        xs = [pr[p][i] for p in parts if pr[p].get(i) is not None]
        return sum(xs) / len(xs) if xs else None

    def key(s, i, value, demote):
        if s["blocked"]:
            return BLOCKED
        if s["cov"] is None:
            return NO_COVERAGE
        base = DEMOTED if demote and s["different"] else TOP
        return base + (MISSING if value is None else value)

    def status_quo(s):
        if s["cat"] is None:
            return TOP + 5  # today: the no-answer (Not read) group comes first
        if s["blocked"]:
            return BLOCKED
        return TOP + CAT_ORDER[s["cat"]] / 4

    out: dict[str, dict[str, float]] = {c: {} for c in "ABCDEFGHI"}
    for i, s in sig.items():
        out["A"][i] = key(s, i, s["cov"], True)
        out["B"][i] = key(s, i, s["cov"], False)
        out["C"][i] = key(s, i, None if s["cat"] is None else (CAT_ORDER[s["cat"]] + (s["cov"] or 0)) / 5, False)
        out["D"][i] = status_quo(s)
        out["E"][i] = key(s, i, s["score"], False)
        out["F"][i] = key(s, i, s["engine"], False)
        out["G"][i] = key(s, i, avg(i, ("cov", "score")), True)
        out["H"][i] = key(s, i, avg(i, ("cov", "engine")), True)
        out["I"][i] = key(s, i, avg(i, ("cov", "score", "engine")), True)
    return out


def auc(pos: list[float], neg: list[float]) -> float | None:
    if not pos or not neg:
        return None
    wins = sum(1.0 if p > n else 0.5 if p == n else 0.0 for p in pos for n in neg)
    return wins / (len(pos) * len(neg))


def percentile(value: float, universe: list[float]) -> float:
    below = sum(1 for u in universe if u < value)
    ties = sum(1 for u in universe if u == value)
    return (below + 0.5 * ties) / len(universe)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--active", type=Path, required=True, help="list-active-groups.js --detail output")
    args = ap.parse_args()
    active = {x["id"]: x["group"] for x in json.loads(args.active.read_text(encoding="utf-8")) if x["group"] != "closed"}
    pos, neg, extra = labels()
    from measure_fit_b import load_ads
    rows = load_ads(sorted(set(active) | pos | neg))
    pos, neg = sorted(i for i in pos if i in rows), sorted(i for i in neg if i in rows)
    sig = signals(rows)
    keys = candidates(sig)
    res: dict = {"activeOpen": len(active), "labels": {"pos": len(pos), "neg": len(neg), **extra,
                 "posAssessed": sum(1 for i in pos if sig[i]["cov"] is not None), "negAssessed": sum(1 for i in neg if sig[i]["cov"] is not None),
                 "posBlocked": sum(1 for i in pos if sig[i]["blocked"]), "negBlocked": sum(1 for i in neg if sig[i]["blocked"])}}
    act = [i for i in active if i in sig]
    res["activeSignals"] = {"assessedOpen": sum(1 for i in act if sig[i]["cov"] is not None and not sig[i]["blocked"]),
                            "noCoverageOpen": sum(1 for i in act if sig[i]["cov"] is None and not sig[i]["blocked"]),
                            "answerButNoCoverage": sum(1 for i in act if sig[i]["cat"] is not None and sig[i]["cov"] is None),
                            "blocked": sum(1 for i in act if sig[i]["blocked"]),
                            "differentRoleClassOther": sum(1 for i in act if rows[i].get("roleClass") == "other" and sig[i]["cov"] is not None and not sig[i]["blocked"]),
                            "differentP3": sum(1 for i in act if sig[i]["different"] and rows[i].get("roleClass") != "other" and sig[i]["cov"] is not None and not sig[i]["blocked"]),
                            "withScore": sum(1 for i in act if sig[i]["score"] is not None), "withEngine": sum(1 for i in act if sig[i]["engine"] is not None)}

    def pctl(c, i):
        return percentile(keys[c][i], [keys[c][a] for a in act if a != i])

    pct = {c: {i: pctl(c, i) for i in pos + neg} for c in keys}
    table = {}
    for c in keys:
        table[c] = {"auc": round(auc([keys[c][i] for i in pos], [keys[c][i] for i in neg]), 4),
                    "aucAssessedOnly": auc([keys[c][i] for i in pos if sig[i]["cov"] is not None], [keys[c][i] for i in neg if sig[i]["cov"] is not None]),
                    "posPctMean": round(sum(pct[c][i] for i in pos) / len(pos), 4),
                    "posPctMedian": round(sorted(pct[c][i] for i in pos)[len(pos) // 2], 4),
                    "negPctMean": round(sum(pct[c][i] for i in neg) / len(neg), 4)}
        if table[c]["aucAssessedOnly"] is not None:
            table[c]["aucAssessedOnly"] = round(table[c]["aucAssessedOnly"], 4)
    res["candidates"] = table

    # leave-one-out selection
    labelled = [(i, 1) for i in pos] + [(i, 0) for i in neg]
    picks, held = Counter(), {}
    for i, _ in labelled:
        p = [x for x in pos if x != i]
        n = [x for x in neg if x != i]
        best = max(keys, key=lambda c: (auc([keys[c][x] for x in p], [keys[c][x] for x in n]), c == DEFAULT))
        picks[best] += 1
        held[i] = pct[best][i]
    res["looPicks"] = dict(picks)
    res["looAuc"] = round(auc([held[i] for i in pos], [held[i] for i in neg]), 4)
    res["defaultPctAuc"] = round(auc([pct[DEFAULT][i] for i in pos], [pct[DEFAULT][i] for i in neg]), 4)

    # paired bootstrap of AUC(X) - AUC(A)
    rng = random.Random(SEED)
    diffs: dict[str, list[float]] = {c: [] for c in keys if c != DEFAULT}
    for _ in range(BOOT_N):
        bp = [rng.choice(pos) for _ in pos]
        bn = [rng.choice(neg) for _ in neg]
        a0 = auc([keys[DEFAULT][x] for x in bp], [keys[DEFAULT][x] for x in bn])
        for c in diffs:
            diffs[c].append(auc([keys[c][x] for x in bp], [keys[c][x] for x in bn]) - a0)
    verdict = {}
    for c, d in diffs.items():
        d.sort()
        lo, hi = d[int(0.025 * BOOT_N)], d[int(0.975 * BOOT_N) - 1]
        gain = table[c]["auc"] - table[DEFAULT]["auc"]
        checks = {"gain>=0.05": gain >= MARGIN_AUC, "ciAbove0": lo > 0, "looShare>=0.9": picks[c] / len(labelled) >= LOO_SHARE,
                  "posPctNotLower": table[c]["posPctMean"] >= table[DEFAULT]["posPctMean"]}
        verdict[c] = {"gain": round(gain, 4), "ci95": [round(lo, 4), round(hi, 4)], **checks, "qualifies": all(checks.values())}
    res["vsDefault"] = verdict
    winners = sorted((c for c, v in verdict.items() if v["qualifies"]), key=lambda c: -verdict[c]["gain"])
    res["chosen"] = winners[0] if winners else DEFAULT
    print(json.dumps(res, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
