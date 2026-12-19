#!/usr/bin/env python3
"""Label coverage of the benchmark fit set (owner question 2026-12-01: "about 100 expected, N = 60"). Read only, no model call, no write.
Prints counts and drop reasons per label source; never ad text or label text.

    /mnt/storage/apps/holojob/.venv/bin/python scripts/bench_fit_label_coverage.py

Each source's ids get a class under the brief's rule (pos = APPLY label or applied; neg = rejected or skip; excluded = maybe, saved, kept,
graded-but-not-apply, voided, expectation lists), then the first drop that applies: excluded class, not read by the frozen rule
(measure_bench_fit.label_sources), not in the ad store, no text, labelled both ways, duplicate text, privacy scan; else "in the 60".
"""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import measure_bench_fit as mbf  # noqa: E402



def sources() -> dict[str, dict[str, str]]:
    return mbf.label_sources()


def main() -> int:
    frz = mbf.load_freeze()
    final = set(frz["ads"])
    src_all = sources()
    raw_pos = {i for v in src_all.values() for i, c in v.items() if c == "pos"}
    raw_neg = {i for v in src_all.values() for i, c in v.items() if c == "neg"}
    both_rule = raw_pos & raw_neg
    in_rule = raw_pos | raw_neg
    src = sources()
    every = sorted({i for s in src.values() for i in s})
    rows = mbf.mfb.load_ads(every)
    has_text = {i for i in every if i in rows and (rows[i].get("description") or "").strip()}
    # union over every source under the brief's rule (what the set would be if every source were read)
    cls_all: dict[str, set] = defaultdict(set)
    for s in src.values():
        for i, c in s.items():
            cls_all[i].add(c)
    report = {}
    for name, ids in src.items():
        drops = Counter()
        for i, c in ids.items():
            if i in final:
                drops["in the 60"] += 1
            elif c not in ("pos", "neg"):
                drops[f"excluded class: {c}"] += 1
            elif i in both_rule:
                drops["labelled both ways (dropped)"] += 1
            elif i not in in_rule:
                drops["not labelled (internal)"] += 1
            elif i not in rows:
                drops["not in the ad store"] += 1
            elif i not in has_text:
                drops["no text"] += 1
            else:
                drops["duplicate text or privacy scan"] += 1
        report[name] = {"found": len(ids), "classes": dict(Counter(ids.values())), "inStore": sum(1 for i in ids if i in rows),
                        "withText": sum(1 for i in ids if i in has_text), "outcome": dict(drops)}
    pos_any = {i for i, cs in cls_all.items() if "pos" in cs}
    neg_any = {i for i, cs in cls_all.items() if "neg" in cs}
    conflict = pos_any & neg_any
    union = {"labelledPosOrNegAnySource": len(pos_any | neg_any), "pos": len(pos_any - neg_any), "neg": len(neg_any - pos_any),
             "conflicting": len(conflict), "notInStore": len((pos_any | neg_any) - set(rows)),
             "noText": len({i for i in (pos_any | neg_any) if i in rows and i not in has_text}),
             "usableIfEverySourceWereRead": len((pos_any ^ neg_any) & has_text), "frozen": len(final),
             "missingOnlyForText": len(((pos_any ^ neg_any) - has_text)),
             "distinctIdsAnyClass": len(every),
             "onlyExcludedClasses": dict(Counter("+".join(sorted(cs)) for i, cs in cls_all.items() if not cs & {"pos", "neg"}))}
    print(json.dumps({"perSource": report, "union": union}, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
