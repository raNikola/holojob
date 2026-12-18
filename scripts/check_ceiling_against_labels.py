#!/usr/bin/env python3
"""Read-only check of the engine ceiling against the owner's existing labels (owner brief 2026-11-28).

Labels (the owner's own, never Save / Reject statuses):
  ran      data/calibration/stage-a/ran-labels.json, overall 3 Apply, 2 Good, 1 weak option, 0 not relevant
  v1       ~/holojob-eval/holdout-ratings-v1-2026-11-17.md, verdict apply / maybe / skip (+ the FIT / ELIG driver tag)
  v2       ~/holojob-eval/holdout-v2-owner-confirmed-2026-11-21.csv, verdict apply / maybe / skip (untouched by F5)
  applied  the application store (a separate group; an ad that is also labelled appears in both)
An ad in several label sources keeps the first of ran > v1 > v2; the overlap count is printed.

F5 selection set (DECISIONS F5, rebuilt as ~/holojob-eval/w5_16_eval.py did): the 44 dev ads (dev44-ids.json) plus the guard set = dev level 3
+ v1 apply + ads applied by the F5 date. Every result is split (a) in that set, (b) not. (a) is RETROSPECTIVE: those ads fixed theta 0.3 and
variant B, so agreement there is not evidence about unseen ads.

Scores, from python/job_scoring/ceilings.py (imported: unmet_share, apply_unmet_ceiling, UNMET_THETA, UNMET_CAP, not re-implemented):
  pre-cap          scoreBeforeCaps (matchScore when absent)
  no ceiling       the score before the engine cap. The engine cap runs last (run_scoring: scorer caps, role ceiling, engine cap) and lowers only a
                   score above 69, so a row carrying the engine-cap reason had no other cap and its no-ceiling score is its scoreBeforeCaps;
                   any other row's no-ceiling score is its stored matchScore
  A / B            that score through apply_unmet_ceiling(variant, theta 0.3) on a stand-in row carrying the stored engineShadow
Unavailable: not in the scored file; no numeric score; no stored engine answers. An ad with answers but under UNMET_MIN_DECIDED decided musts is
available and unchanged (the ceiling cannot run on it); it is counted.

No model call, no write under data/, no copy of data. Stdout is markdown: counts, ad ids and public ad titles only.

Usage: /srv/holojob/.venv/bin/python scripts/check_ceiling_against_labels.py [--eval-dir ~/holojob-eval] [--f5-date 2026-11-19]
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/srv/holojob/data")
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
import ceilings  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

STRONG = 70
ENGINE_REASON = "evidence engine"
VARIANTS = ("none", "A", "B")


# ---------------------------------------------------------------- metrics (as ~/holojob-eval/w5_16_eval.py)
def avg_ranks(values: list[float]) -> list[float]:
    order = sorted(range(len(values)), key=lambda k: values[k])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return ranks


def spearman(xs: list[float], ys: list[float]) -> float | None:
    if len(xs) < 3:
        return None
    rx, ry = avg_ranks(xs), avg_ranks(ys)
    mx, my = sum(rx) / len(rx), sum(ry) / len(ry)
    cov = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    vx, vy = sum((a - mx) ** 2 for a in rx), sum((b - my) ** 2 for b in ry)
    return cov / (vx * vy) ** 0.5 if vx and vy else None


def concordance(levels: dict[str, int], scores: dict[str, float]) -> dict:
    """Pair concordance (a tie counts 0.5, equal levels skipped) and Spearman of score against level, over the ads that have both."""
    ids = [i for i in levels if i in scores]
    agree = pairs = 0.0
    for a in range(len(ids)):
        for b in range(a + 1, len(ids)):
            i, j = ids[a], ids[b]
            if levels[i] == levels[j]:
                continue
            hi, lo = (i, j) if levels[i] > levels[j] else (j, i)
            pairs += 1
            agree += 1.0 if scores[hi] > scores[lo] else 0.5 if scores[hi] == scores[lo] else 0.0
    rho = spearman([scores[i] for i in ids], [levels[i] for i in ids])
    return {"n": len(ids), "pairs": int(pairs), "conc": agree / pairs if pairs else None, "rho": rho}


def fmt(x: float | None) -> str:
    return "n/a" if x is None else f"{x:.4f}"


# ---------------------------------------------------------------- score replay with the real ceiling code
def replay(row: dict) -> dict:
    """{"pre", "none", "A", "B", "state"} for one scored row; state is the availability class."""
    score = row.get("matchScore")
    if not isinstance(score, (int, float)) or isinstance(score, bool):
        return {"state": "no score"}
    stored_cap = any(isinstance(x, str) and x.startswith("Capped:") and ENGINE_REASON in x for x in row.get("reasons") or [])
    pre = row.get("scoreBeforeCaps") if isinstance(row.get("scoreBeforeCaps"), (int, float)) else score
    base = pre if stored_cap else score
    reqs = (row.get("engineShadow") or {}).get("requirements")
    out = {"pre": pre, "none": base}
    if not reqs:
        return out | {"state": "no answers", "A": base, "B": base}
    for v in ("A", "B"):
        stand = {"matchScore": base, "engineShadow": row["engineShadow"], "redFlags": row.get("redFlags") or [], "blockedBy": row.get("blockedBy") or []}
        ceilings.apply_unmet_ceiling([stand], theta=ceilings.UNMET_THETA, variant=v)
        out[v] = stand["matchScore"]
    evaluable = ceilings.unmet_share(row, "B") is not None
    return out | {"state": "answered" if evaluable else "answered, under min decided", "stored_matches_B": out["B"] == score}


# ---------------------------------------------------------------- label sources
def load_ran() -> dict[str, int]:
    labels = json.loads((DATA / "calibration" / "stage-a" / "ran-labels.json").read_text(encoding="utf-8"))["labels"]
    return {j: int(v["overall"]) for j, v in labels.items() if isinstance(v.get("overall"), int)}


def load_v1(eval_dir: Path) -> dict[str, tuple[str, str]]:
    """{jobId: (verdict, driver)} from the owner's holdout v1 ratings table."""
    out = {}
    for line in (eval_dir / "holdout-ratings-v1-2026-11-17.md").read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 5 and cells[0].isdigit() and re.fullmatch(r"[0-9a-f]{16}", cells[2]):
            out[cells[2]] = (cells[1].lower(), cells[4])
    return out


def load_v2(eval_dir: Path) -> dict[str, tuple[str, str]]:
    with open(eval_dir / "holdout-v2-owner-confirmed-2026-11-21.csv", encoding="utf-8", newline="") as fh:
        return {r["id"]: (r["fit verdict"].strip().lower(), "") for r in csv.DictReader(fh) if re.fullmatch(r"[0-9a-f]{16}", r["id"] or "")}


def load_applied(f5_date: str) -> tuple[dict[str, bool], int, set[str]]:
    """({jobId: applied by the F5 date}, voided count, jobIds of every application created by the F5 date, voided or not).
    Only id, createdAt and event types are read; a last void with no restore drops the application from the applied group, but F5 saw it then."""
    apps = read_store(DATA / "applications" / "applications.json")["applications"]
    out, voided, early_all = {}, 0, set()
    for a in apps.values():
        job = (a.get("posting") or {}).get("jobId")
        kinds = [e.get("type") for e in a.get("events") or [] if e.get("type") in ("application_voided", "application_restored")]
        if not job:
            continue
        if str(a.get("createdAt", ""))[:10] <= f5_date:
            early_all.add(job)
        if kinds and kinds[-1] == "application_voided":
            voided += 1
            continue
        out[job] = str(a.get("createdAt", ""))[:10] <= f5_date
    return out, voided, early_all


# ---------------------------------------------------------------- report
def klass(src: str, label: object) -> str:
    """apply / good / weak / notrel / maybe / skip from a source label."""
    if src == "ran":
        return {3: "apply", 2: "good", 1: "weak", 0: "notrel"}[label]  # type: ignore[index]
    return str(label)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--eval-dir", default=str(Path("~/holojob-eval").expanduser()))
    ap.add_argument("--f5-date", default="2026-11-19", help="ads applied on or before this date count as in the F5 guard set")
    args = ap.parse_args()
    eval_dir = Path(args.eval_dir)

    rows = {r["jobId"]: r for r in json.loads((DATA / "jobs" / "scored_jobs.json").read_text(encoding="utf-8"))["jobs"]}
    ran, v1, v2 = load_ran(), load_v1(eval_dir), load_v2(eval_dir)
    applied, voided, early_all = load_applied(args.f5_date)
    dev44 = [i for i in json.loads((eval_dir / "dev44-ids.json").read_text(encoding="utf-8")) if i in ran]
    guard = {i for i in dev44 if ran[i] == 3} | {i for i, (v, _) in v1.items() if v == "apply"} | {i for i in early_all if i in rows}
    f5 = set(dev44) | guard

    # one label per ad: ran > v1 > v2
    label: dict[str, tuple[str, str, str]] = {}  # id -> (source, class, driver)
    overlap = 0
    for src, table in (("ran", {i: (l, "") for i, l in ran.items()}), ("v1", v1), ("v2", v2)):
        for i, (lab, drv) in table.items():
            if i in label:
                overlap += 1
                continue
            label[i] = (src, klass(src, lab), drv)

    rep = {i: replay(rows[i]) for i in set(label) | set(applied) if i in rows}

    def status(i: str) -> str:
        return "not in scored file" if i not in rows else rep[i]["state"]

    print("# Engine ceiling against the owner's labels (read-only)\n")
    print(f"Ceiling code: python/job_scoring/ceilings.py, theta {ceilings.UNMET_THETA}, min decided {ceilings.UNMET_MIN_DECIDED}, cap {ceilings.UNMET_CAP}. "
          f"Scored file: {len(rows)} rows, {sum(1 for r in rows.values() if (r.get('engineShadow') or {}).get('requirements'))} with stored engine answers.\n")
    print("**(a) = in the F5 selection set (44 dev ads + guard ads). (a) is RETROSPECTIVE: those ads chose variant B and theta 0.3, so the result there "
          "cannot confirm them. Only (b) says anything about ads F5 did not see, and (b) is small.**\n")
    print("## Sets\n")
    print(f"- dev ads in the F5 set: {len(dev44)} (of {len(ran)} ran labels).")
    print(f"- guard set rebuilt: {len(guard)} ads (dev level 3 + v1 apply + every application created by {args.f5_date}, voided ones included, as F5 saw them); DECISIONS F5 says 18. "
          f"Of ~/holojob-eval/holdout-ids-18.json: {len(guard & set(json.loads((eval_dir / 'holdout-ids-18.json').read_text(encoding='utf-8'))['ids']))} of "
          f"{len(json.loads((eval_dir / 'holdout-ids-18.json').read_text(encoding='utf-8'))['ids'])} ids match.")
    print(f"- F5 set (dev U guard): {len(f5)} ads.")
    print(f"- labelled ads: {len(label)} (ran {sum(1 for s, _, _ in label.values() if s == 'ran')}, v1 {sum(1 for s, _, _ in label.values() if s == 'v1')}, "
          f"v2 {sum(1 for s, _, _ in label.values() if s == 'v2')}; {overlap} duplicate label(s) dropped by the ran > v1 > v2 order).")
    print(f"- owner-applied ads: {len(applied)} ({sum(applied.values())} created by {args.f5_date}; {voided} voided application(s) left out); "
          f"{len(set(applied) & set(label))} of them also carry a label.")
    print("- label scale used: ran 3 Apply, 2 Good, 1 weak, 0 not relevant; v1 / v2 apply, maybe, skip. v1 / v2 are my addition to the brief "
          "(its \"FIT-skip\" is a v1 tag); the v1 ratings were also used in W5 outside the theta choice.\n")

    # availability
    print("## Availability\n")
    groups = {
        "labelled, (a)": [i for i in label if i in f5], "labelled, (b)": [i for i in label if i not in f5],
        "owner-applied, (a)": [i for i in applied if i in f5], "owner-applied, (b)": [i for i in applied if i not in f5],
    }
    states = ["answered", "answered, under min decided", "no answers", "no score", "not in scored file"]
    print("| group | ads | " + " | ".join(states) + " |\n|---|---|" + "---|" * len(states))
    for name, ids in groups.items():
        c = Counter(status(i) for i in ids)
        print(f"| {name} | {len(ids)} | " + " | ".join(str(c[s]) for s in states) + " |")
    print("\nOnly \"answered\" and \"answered, under min decided\" are available; the rest are unavailable (no stored answers or no text / score).\n")

    # per group tables
    def avail(i: str) -> bool:
        return i in rows and rep[i]["state"].startswith("answered")

    def table(title: str, spec: list[tuple[str, list[str]]]) -> list[str]:
        print(f"### {title}\n")
        print("| group | ads | available | pre-cap >= 70 | no ceiling >= 70 | A: Strong -> below 70 | B: Strong -> below 70 | pre-cap >= 70, no answers |")
        print("|---|---|---|---|---|---|---|---|")
        pushed: list[str] = []
        for name, ids in spec:
            av = [i for i in ids if avail(i)]
            pre = [i for i in av if rep[i]["pre"] >= STRONG]
            nc = [i for i in av if rep[i]["none"] >= STRONG]
            a = [i for i in nc if rep[i]["A"] < STRONG]
            b = [i for i in nc if rep[i]["B"] < STRONG]
            noans = [i for i in ids if i in rows and rep[i]["state"] == "no answers" and rep[i]["pre"] >= STRONG]
            print(f"| {name} | {len(ids)} | {len(av)} | {len(pre)} | {len(nc)} | {len(a)} | {len(b)} | {len(noans)} |")
            pushed += b
        print()
        return pushed

    def by(cls: tuple[str, ...], in_f5: bool, drv: str | None = None) -> list[str]:
        return [i for i, (s, c, d) in label.items() if c in cls and (i in f5) == in_f5 and (drv is None or drv in d)]

    print("## Results\n")
    print("\"pre-cap >= 70\" is the uncapped score; \"no ceiling >= 70\" is what remains Strong once the other caps (role, location, scorer) have acted; "
          "\"Strong -> below 70\" counts ads that are Strong without the engine ceiling and fall under 70 with it.\n")
    spec = []
    for flag, tag in ((True, "(a) in F5"), (False, "(b) not in F5")):
        spec += [(f"Apply / Good labelled {tag}", by(("apply", "good"), flag)),
                 (f"Skip / low labelled {tag}", by(("weak", "notrel", "skip"), flag)),
                 (f"  of which FIT-driven skip (v1 tag) {tag}", [i for i in by(("skip",), flag) if "FIT" in label[i][2]]),
                 (f"Maybe (v1 / v2) {tag}", by(("maybe",), flag)),
                 (f"Owner-applied {tag}", [i for i in applied if (i in f5) == flag])]
    pushed_all = table("Per group", spec)

    print("### Ad ids the B ceiling pushes from Strong to Good, Apply / Good labelled and owner-applied groups\n")
    shown = 0
    for name, ids in spec:
        if name.startswith(("Apply / Good", "Owner-applied")):
            hit = [i for i in ids if avail(i) and rep[i]["none"] >= STRONG and rep[i]["B"] < STRONG]
            if hit:
                print(f"**{name}** ({len(hit)}):")
                for i in hit:
                    shown += 1
                    print(f"- `{i}` {rows[i].get('title', '')[:80]} | no ceiling {rep[i]['none']} -> A {rep[i]['A']} / B {rep[i]['B']}")
                print()
    if not shown:
        print("None.\n")
    print("### Ad ids the B ceiling pushes from Strong to Good, Skip / low labelled (correct pushes)\n")
    for name, ids in spec:
        if name.startswith("Skip / low"):
            hit = [i for i in ids if avail(i) and rep[i]["none"] >= STRONG and rep[i]["B"] < STRONG]
            print(f"**{name}** ({len(hit)}):" + ("" if hit else " none"))
            for i in hit:
                print(f"- `{i}` {rows[i].get('title', '')[:80]} | no ceiling {rep[i]['none']} -> B {rep[i]['B']}")
    print()

    # consistency check of the replay against the stored rows
    ans = [i for i in rep if rep[i]["state"].startswith("answered") and i in rows]
    bad = [i for i in ans if not rep[i]["stored_matches_B"]]
    print(f"Check: replayed B equals the stored matchScore on {len(ans) - len(bad)} of {len(ans)} available ads"
          + (f"; differing ids: {', '.join(bad)}" if bad else "") + ".\n")

    # concordance
    print("## Pair concordance and Spearman\n")
    print("As F5: score against label level, a tie in score counts 0.5, equal levels skipped, Spearman with tie-averaged ranks; Blocked ads included. "
          "Ads without stored answers keep their stored score in every column (the ceiling never runs on them), so the first block is the ceiling's "
          "effect on a mixed sample and the second is the answered ads only. **Samples are small: a difference of a few pairs moves these numbers; "
          "none of the differences below is evidence on its own.**\n")

    def level_of(i: str, scale: str) -> int | None:
        src, cls, _ = label[i]
        if scale == "ran":
            return {"apply": 3, "good": 2, "weak": 1, "notrel": 0}.get(cls) if src == "ran" else None
        return {"apply": 3, "good": 2, "weak": 1, "notrel": 0, "skip": 0}.get(cls)  # pooled: v1 / v2 maybe excluded; apply = 3, skip = 0 is my assumption

    def conc_block(title: str, scale: str, only_answered: bool) -> None:
        print(f"### {title}\n")
        print("| set | ads | pairs | none conc | A conc | B conc | none rho | A rho | B rho |\n|---|---|---|---|---|---|---|---|---|")
        for name, flt in (("all", lambda i: True), ("(a) in F5", lambda i: i in f5), ("(b) not in F5", lambda i: i not in f5)):
            ids = [i for i in label if i in rows and "pre" in rep[i] and level_of(i, scale) is not None and flt(i) and (avail(i) or not only_answered)]
            lv = {i: level_of(i, scale) for i in ids}
            res = {v: concordance(lv, {i: float(rep[i][v]) for i in ids}) for v in VARIANTS}
            n, p = res["none"]["n"], res["none"]["pairs"]
            print(f"| {name} | {n} | {p} | " + " | ".join(fmt(res[v]["conc"]) for v in VARIANTS) + " | " + " | ".join(fmt(res[v]["rho"]) for v in VARIANTS) + " |")
        print()

    conc_block("ran-labels only (the F5 definition), all scored ads", "ran", False)
    conc_block("ran-labels only, ads with stored answers only", "ran", True)
    conc_block("pooled: ran + v1 + v2 (apply = 3, skip = 0, maybe left out), all scored ads", "pooled", False)
    conc_block("pooled, ads with stored answers only", "pooled", True)
    print("F5 as recorded (DECISIONS, on the 90 ads answered then, dev44): variant A concordance 0.7007, B 0.7024, Spearman 0.4541. "
          "Today's numbers use all stored answers and the current scored file, so they are not comparable one to one.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
