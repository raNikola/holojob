"""Pre-registered measures of the benchmark fit comparison (PREREG.md). Pure functions; no data access."""

from __future__ import annotations

import math
import random
import statistics

BOOT_N, SEED = 2000, 20261201
PASS_AUC, PASS_MEDIAN_PCT, TOP_SHARE = 0.75, 0.60, 0.20


def auc(pos: list[float], neg: list[float]) -> float | None:
    if not pos or not neg:
        return None
    return sum(1.0 if p > n else 0.5 if p == n else 0.0 for p in pos for n in neg) / (len(pos) * len(neg))


def auc_ci(pos: list[float], neg: list[float], n: int = BOOT_N, seed: int = SEED) -> tuple[float, float]:
    """Percentile 95% interval of the AUC, resampling each class with replacement (stratified)."""
    rng = random.Random(seed)
    vals = sorted(auc([rng.choice(pos) for _ in pos], [rng.choice(neg) for _ in neg]) for _ in range(n))
    return vals[int(0.025 * n)], vals[int(0.975 * n) - 1]


def percentiles(scores: dict[str, float]) -> dict[str, float]:
    """Each ad's place among the other labelled ads: share ranked below it, ties 0.5 (1 = top)."""
    ids = list(scores)
    out = {}
    for i in ids:
        others = [scores[j] for j in ids if j != i]
        out[i] = (sum(1 for o in others if o < scores[i]) + 0.5 * sum(1 for o in others if o == scores[i])) / len(others)
    return out


def precision_at_top(scores: dict[str, float], positives: set[str], share: float = TOP_SHARE) -> float:
    """Precision of the top ceil(share * N) ads; ties at the cut count at their expected value under a random tie order."""
    k = math.ceil(share * len(scores))
    order = sorted(scores.items(), key=lambda kv: -kv[1])
    taken, hits, idx = 0, 0.0, 0
    while taken < k:
        value = order[idx][1]
        group = [i for i, v in order if v == value]
        room = k - taken
        pos_in = sum(1 for i in group if i in positives)
        hits += pos_in if len(group) <= room else room * pos_in / len(group)
        taken += min(room, len(group))
        idx += len(group)
    return hits / k


def measure(scores: dict[str, float], positives: set[str], negatives: set[str]) -> dict:
    pos = [scores[i] for i in positives]
    neg = [scores[i] for i in negatives]
    a = auc(pos, neg)
    lo, hi = auc_ci(pos, neg)
    pct = percentiles(scores)
    pos_pct = sorted(pct[i] for i in positives)
    return {"auc": round(a, 4), "auc95": [round(lo, 4), round(hi, 4)], "posPctMedian": round(statistics.median(pos_pct), 4),
            "posPctMean": round(sum(pos_pct) / len(pos_pct), 4), "precisionTop20": round(precision_at_top(scores, positives), 4),
            "baseRate": round(len(positives) / len(scores), 4)}


def passes(m: dict, p3_auc: float) -> dict:
    checks = {"auc>=0.75": m["auc"] >= PASS_AUC, "aucLowerBound>0.5": m["auc95"][0] > 0.5,
              "posMedianInTop40%": m["posPctMedian"] >= PASS_MEDIAN_PCT, "auc>P3coverage": m["auc"] > p3_auc}
    return {**checks, "passes": all(checks.values())}


def distribution(values: list[float]) -> dict:
    """Diagnostic only: never part of the pass rule."""
    if not values:
        return {}
    q = statistics.quantiles(values, n=4) if len(values) > 1 else [values[0]] * 3
    return {"min": min(values), "q1": q[0], "median": q[1], "q3": q[2], "max": max(values), "distinct": len(set(values))}
