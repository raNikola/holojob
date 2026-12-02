#!/usr/bin/env python3
"""Do the owner's labels differ by company, title words, source, region or fit score? (owner brief 2026-12-02.) Read only: it changes no rank.

    .venv/bin/python scripts/report_user_signals.py [--root DIR] [--min-group N]

Reads data/analytics/user-signals.jsonl (python/job_scoring/signal_log.py) and prints, per dimension, the counts of Applied, Saved and Rejected for each group,
the share of positive labels (Applied or Saved) with a 95% Wilson interval, and one chi-square test of "label does not depend on the group" over the groups of
at least `--min-group` events (the rest pooled as "other"). The output holds company names and titles of the owner's own ads: it is for the owner's terminal and is
not written anywhere. No model, no network.

Read it with the sample size in mind. A few dozen labels can show a large difference and cannot show a small one; every dimension has many groups, so some
will look different by chance alone (the p-value is for that one test, not corrected for the five dimensions or for choosing the groups after looking). A group
under 10 events is listed with "too few". This report describes what happened; it is not evidence that a rule should change.
"""

from __future__ import annotations

import argparse
import math
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import signal_log  # noqa: E402

POSITIVE = ("applied", "saved")
TOO_FEW = 10
STOP = frozenset("a an and or of the to for in at on with from by as at de la le i u za sr jr ii iii".split())
FIT_BANDS = ((80, "80-100"), (60, "60-79"), (40, "40-59"), (0, "0-39"))


def title_terms(title: str) -> set[str]:
    return {w for w in re.findall(r"[a-z][a-z+#.-]{1,}", str(title or "").lower()) if w not in STOP and len(w) > 2}


def fit_band(fit) -> str:
    if not isinstance(fit, int):
        return "no fit score"
    return next(label for floor, label in FIT_BANDS if fit >= floor)


def wilson(positive: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if not n:
        return 0.0, 0.0
    p = positive / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return max(0.0, centre - half), min(1.0, centre + half)


def _gammainc_upper(a: float, x: float) -> float:
    """Regularised upper incomplete gamma Q(a, x) (series for x < a + 1, continued fraction otherwise)."""
    if x <= 0:
        return 1.0
    if x < a + 1:
        term = total = 1.0 / a
        for n in range(1, 500):
            term *= x / (a + n)
            total += term
            if abs(term) < abs(total) * 1e-12:
                break
        return 1.0 - total * math.exp(-x + a * math.log(x) - math.lgamma(a))
    b, c, d = x + 1 - a, 1e300, 1 / (x + 1 - a)
    h = d
    for i in range(1, 500):
        an = -i * (i - a)
        b += 2
        d = an * d + b
        d = 1e-300 if abs(d) < 1e-300 else d
        c = b + an / c
        c = 1e-300 if abs(c) < 1e-300 else c
        d = 1 / d
        h *= d * c
        if abs(d * c - 1) < 1e-12:
            break
    return math.exp(-x + a * math.log(x) - math.lgamma(a)) * h


def chi_square(table: dict[str, Counter]) -> tuple[float, int, float] | None:
    """(statistic, degrees of freedom, p) for groups x labels, or None when it cannot be computed (one group or one label)."""
    labels = sorted({label for row in table.values() for label in row})
    groups = list(table)
    if len(groups) < 2 or len(labels) < 2:
        return None
    total = sum(sum(row.values()) for row in table.values())
    col = {label: sum(row[label] for row in table.values()) for label in labels}
    stat = 0.0
    for group in groups:
        n = sum(table[group].values())
        for label in labels:
            expected = n * col[label] / total
            if expected:
                stat += (table[group][label] - expected) ** 2 / expected
    df = (len(groups) - 1) * (len(labels) - 1)
    return stat, df, _gammainc_upper(df / 2, stat / 2)


def groups_of(events: list[dict], dimension: str) -> dict[str, Counter]:
    """{group: Counter(label)}. A title-word group counts an event once for each of its words."""
    out: dict[str, Counter] = defaultdict(Counter)
    for event in events:
        label = event["type"]
        if dimension == "title words":
            for term in title_terms(event.get("title")):
                out[term][label] += 1
            continue
        value = {"company": event.get("company"), "source": event.get("provider"), "region": event.get("region"), "fit score": fit_band(event.get("fit"))}[dimension]
        out[str(value or "unknown")][label] += 1
    return out


def render(events: list[dict], min_group: int) -> str:
    lines: list[str] = []
    events, cancelled, orphans = signal_log.cancel_undone(events)
    if cancelled or orphans:
        lines.append(f"{cancelled} signals were undone (set back to new) and are not counted for or against"
                     + (f"; {orphans} undo events had no earlier event to cancel and are ignored" if orphans else ""))
    by_type = Counter(e["type"] for e in events)
    ads = len({e.get("jobId") for e in events})
    lines.append(f"{len(events)} events on {ads} ads: " + ", ".join(f"{by_type[t]} {t}" for t in ("applied", "saved", "rejected")))
    if events:
        times = sorted(str(e.get("at") or "")[:10] for e in events if e.get("at"))
        lines.append(f"from {times[0]} to {times[-1]}" if times else "no dates")
    positive = sum(by_type[t] for t in POSITIVE)
    base = positive / len(events) if events else 0.0
    lines.append(f"Positive (applied or saved): {positive} of {len(events)} = {base:.0%} overall")
    if len(events) < 100:
        lines.append(f"NOTE: {len(events)} events is a small sample. A difference of 10 points between two groups needs roughly 100 events in each to be told from chance; "
                     "read every line below as a description, not a finding.")
    for dimension in ("company", "title words", "source", "region", "fit score"):
        table = groups_of(events, dimension)
        big = {g: c for g, c in table.items() if sum(c.values()) >= min_group}
        lines.append("")
        lines.append(f"== by {dimension} ({len(table)} groups, {len(big)} with at least {min_group} events)")
        for group, counts in sorted(big.items(), key=lambda kv: (-sum(kv[1].values()), kv[0]))[:25]:
            n = sum(counts.values())
            pos = sum(counts[t] for t in POSITIVE)
            low, high = wilson(pos, n)
            lines.append(f"  {group[:40]:<40} n={n:<4} applied {counts['applied']:<3} saved {counts['saved']:<3} rejected {counts['rejected']:<3} positive {pos / n:>4.0%} [{low:.0%}-{high:.0%}]"
                         + ("  too few" if n < TOO_FEW else ""))
        if dimension == "title words":
            lines.append("  (an event counts once for each of its title words, so the groups overlap and the test below is only roughly valid)")
        pooled = {g: c for g, c in big.items()}
        rest = Counter()
        for g, c in table.items():
            if g not in big:
                rest.update(c)
        if rest:
            pooled["other"] = rest
        outcome = chi_square(pooled)
        if outcome is None:
            lines.append("  no test: fewer than two groups or labels")
        else:
            stat, df, p = outcome
            lines.append(f"  chi-square {stat:.1f}, {df} degrees of freedom, p = {p:.3f} (one test, not corrected for the five dimensions or for the choice of groups)")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--min-group", type=int, default=3)
    args = parser.parse_args()
    path = signal_log.signals_path(args.root)
    events = signal_log.read_events(path)
    if not events:
        print(f"No signals yet in {path.name}: nothing has been saved, rejected or applied since the logging began.")
        return 0
    print(render(events, max(1, args.min_group)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
