#!/usr/bin/env python3
"""Label coverage of the benchmark fit set (owner question 2026-12-01: "about 100 expected, N = 60"). Read only, no model call, no write.
Prints counts and drop reasons per label source; never ad text or label text.

    /srv/holojob/.venv/bin/python scripts/bench_fit_label_coverage.py

Each source's ids get a class under the brief's rule (pos = APPLY label or applied; neg = rejected or skip; excluded = maybe, saved, kept,
graded-but-not-apply, voided, expectation lists), then the first drop that applies: excluded class, not read by the frozen rule
(eval_list_ranking.labels), not in the ad store, no text, labelled both ways, duplicate text, privacy scan; else "in the 60".
"""

from __future__ import annotations

import csv
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import measure_bench_fit as mbf  # noqa: E402

E = Path.home() / "holojob-eval"
D = mbf.mfb.REAL_DATA
ID = re.compile(r"[0-9a-f]{16}")


def sources() -> dict[str, dict[str, str]]:
    """{source: {id: class}}, class in pos / neg / maybe / saved / kept / gradedNotApply / voided / expectation."""
    import analyze_fit_mapping as afm
    g = afm.controls()
    out: dict[str, dict[str, str]] = defaultdict(dict)
    for i in g.get("applied", ()):
        out["applied (applications + status applied_manually)"][i] = "pos"
    for i in g.get("appliedVoided", ()):
        out["applied, voided"][i] = "voided"
    for i in g.get("rejected", ()):
        out["rejected status"][i] = "neg"
    for i in g.get("saved", ()):
        out["saved status"][i] = "saved"
    for i in g.get("kept", ()):
        out["kept (keep flag + rescored_kept)"][i] = "kept"
    with open(E / "holdout-v2-owner-confirmed-2026-11-21.csv", encoding="utf-8", newline="") as fh:
        for rec in csv.DictReader(fh):
            if ID.fullmatch(rec.get("id") or ""):
                v = rec["fit verdict"].strip().lower()
                out["holdout-v2 (owner-confirmed csv)"][rec["id"]] = {"apply": "pos", "skip": "neg"}.get(v, v or "blank")
    for line in (E / "holdout-ratings-v1-2026-11-17.md").read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 3 and ID.fullmatch(cells[2]):
            out["holdout-v1 (ratings md)"][cells[2]] = {"apply": "pos", "skip": "neg"}.get(cells[1].lower(), cells[1].lower() or "blank")
    fc = json.loads((D / "analytics" / "experiments" / "fit-compare-labelled" / "ids.json").read_text(encoding="utf-8"))["labels"]
    for i, lab in fc.items():
        out["fit-compare-labelled"][i] = "pos" if lab["applyLevel"] else ("neg" if lab["polarity"] == "neg" else "gradedNotApply")
    es = json.loads((D / "calibration" / "stage-a" / "eval-set.json").read_text(encoding="utf-8"))["ads"]
    dev44 = set(json.loads((E / "dev44-ids.json").read_text(encoding="utf-8")))
    ran = json.loads((D / "calibration" / "stage-a" / "ran-labels.json").read_text(encoding="utf-8"))["labels"]
    grade = lambda o: "pos" if o == 3 else ("neg" if o in (0, 1) else "gradedNotApply")  # noqa: E731  (the fit-compare mapping: 3 = apply level)
    for i in dev44:
        out["dev44 (eval-set overall 0-3)"][i] = grade(es[i]["overall"]) if i in es else "blank"
    for i, lab in ran.items():
        out["dev45 / stage-a ran-labels (overall 0-3)"][i] = grade(lab["overall"])
    w5 = json.loads((E / "w5-labels.json").read_text(encoding="utf-8"))
    for key, cls in (("apply", "pos"), ("fitSkip", "neg"), ("expectTarget", "expectation"), ("expectOther", "expectation")):
        for i in w5.get(key, []):
            out["w5-labels"][i] = cls
    for i, v in json.loads((E / "exp-b-vs-p3" / "labels-frozen.json").read_text(encoding="utf-8"))["labels"].items():
        out["exp-b-vs-p3 labels-frozen"][i] = v
    return out


def main() -> int:
    import eval_list_ranking as elr
    frz = mbf.load_freeze()
    final = set(frz["ads"])
    rule_pos, rule_neg, _ = elr.labels()
    in_rule = rule_pos | rule_neg
    import analyze_fit_mapping as afm
    g = afm.controls()
    raw_pos = g.get("applied", set()) | g.get("holdoutV2:apply", set()) | g.get("fitCompareLabelled:posApply", set())
    raw_neg = g.get("rejected", set()) | g.get("holdoutV2:skip", set()) | g.get("holdoutV2:skip-eligBarrier", set()) | g.get("fitCompareLabelled:neg", set())
    both_rule = raw_pos & raw_neg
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
                drops["not read by the frozen rule"] += 1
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
