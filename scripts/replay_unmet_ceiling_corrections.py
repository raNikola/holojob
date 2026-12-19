#!/usr/bin/env python3
"""Read-only diagnostic replay of the engine ceiling over every ad with stored engine answers (owner brief 2026-11-28).

For each ad it asks, from the stored must statuses and the real ceiling code (python/job_scoring/ceilings.py: unmet_share, UNMET_THETA,
UNMET_MIN_DECIDED, UNMET_CAP, imported, not re-implemented), whether the ceiling would apply under:
  A / B            variant A (CONTRADICTED, production since 2026-12-05) and B (CONTRADICTED + NOT_EVIDENCED, production before), as stored
  collapse         musts that share a normalized source quote (or a normalized requirement text) in one ad count once, with the worst status of the group
  marked           musts with no explicit marker in the ad are left out
  combined         collapse + marked
Repeated and unmarked musts are candidates for review, not errors. Nothing here decides which are wrong.

"Unmarked" = importance "must" with no marker word (the MARKER pattern of scripts/list_unmet_musts_of_capped.py, reused here) in the quote's own sentence/line or in
the heading above it. enrich_jobs.py holds no marker code: the default is one sentence of the extraction prompt ("must ... for a requirement the ad lists without
saying", rule 11), so the marker test is the one the 2026-11-28 listing script already used. A quote not found in the ad text is counted separately and KEPT.

No model call, no write under data/ except the candidate file given with --out-dir (mode 600 in a 700 folder). Stdout carries counts, ids and
public ad titles only, as markdown tables; the candidate file holds ad requirement text (public ad wording) and no profile text.

Usage: .venv/bin/python scripts/replay_unmet_ceiling_corrections.py [--out-dir DIR]
"""

from __future__ import annotations

import argparse
import copy
import csv
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
sys.path.insert(0, str(ROOT / "scripts"))
import ceilings  # noqa: E402
from list_unmet_musts_of_capped import marker_for  # noqa: E402  (the marker test of the 2026-11-28 listing)
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

DEFAULT_OUT = DATA / "analytics" / "experiments" / "ceiling-replay-20261128"
SEVERITY = {"CONTRADICTED": 3, "NOT_EVIDENCED": 2, "PARTIAL": 1, "MET": 0}
THETA = ceilings.UNMET_THETA
CURRENT = ceilings.UNMET_VARIANT  # the production variant: "A" since 2026-12-05; sections 2 to 5 analyse the earlier "B" caps
OLD_REASON = "not met by your profile"  # the engine-cap reason text of a row scored under variant B
BINS = [(0.0, 0.0, "0 (none)"), (0.0, 0.1, "(0, 0.1)"), (0.1, 0.2, "[0.1, 0.2)"), (0.2, 0.25, "[0.2, 0.25)"), (0.25, 0.3, "[0.25, 0.3)"),
        (0.3, 0.35, "[0.3, 0.35)"), (0.35, 0.4, "[0.35, 0.4)"), (0.4, 0.5, "[0.4, 0.5)"), (0.5, 1.01, ">= 0.5")]


def norm(text: str | None) -> str:
    return re.sub(r"[^\w]+", " ", (text or "").lower()).strip()


def musts_of(row: dict) -> list[dict]:
    reqs = (row.get("engineShadow") or {}).get("requirements") or []
    return [q for q in reqs if isinstance(q, dict) and q.get("importance") == "must" and q.get("status") in ceilings.DECIDED_STATUSES]


def groups_of(musts: list[dict]) -> list[list[int]]:
    """Index groups of musts that share a normalized posting quote or a normalized text (union-find over both keys)."""
    parent = list(range(len(musts)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for key in ("postingQuote", "text"):
        seen: dict[str, int] = {}
        for i, q in enumerate(musts):
            k = norm(q.get(key))
            if not k:
                continue
            if k in seen:
                parent[find(i)] = find(seen[k])
            else:
                seen[k] = i
    out: dict[int, list[int]] = {}
    for i in range(len(musts)):
        out.setdefault(find(i), []).append(i)
    return list(out.values())


def with_requirements(row: dict, musts: list[dict]) -> dict:
    """A shallow stand-in row carrying only the given must requirements, for ceilings.unmet_share."""
    return {"engineShadow": {"requirements": musts}}


def replay(row: dict, musts: list[dict], flags: dict, collapse: bool, marked: bool, variant: str) -> dict | None:
    use = [q for i, q in enumerate(musts) if not (marked and flags["unmarked"][i])]
    if collapse:
        idx = {id(q): i for i, q in enumerate(musts)}
        keep_idx = {idx[id(q)] for q in use}
        merged = []
        for g in flags["groups"]:
            members = [musts[i] for i in g if i in keep_idx]
            if members:
                worst = copy.copy(max(members, key=lambda q: SEVERITY[q["status"]]))
                merged.append(worst)
        use = merged
    return ceilings.unmet_share(with_requirements(row, use), variant)


def capped(info: dict | None, theta: float = THETA) -> bool:
    return bool(info and info["share"] >= theta)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out-dir", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    rows = read_store(DATA / "jobs" / "scored_jobs.json")["jobs"]
    ads = [r for r in rows if (r.get("engineShadow") or {}).get("requirements")]

    VARIANTS = {"A": ("A", False, False), "B": ("B", False, False), "A collapse": ("A", True, False), "B collapse": ("B", True, False),
                "A marked": ("A", False, True), "B marked": ("B", False, True), "A combined": ("A", True, True), "B combined": ("B", True, True)}
    per: list[dict] = []
    for row in ads:
        musts = musts_of(row)
        markers = [marker_for(row.get("description"), q.get("postingQuote") or "") for q in musts]
        unmarked = [m.startswith("no marker") and "not found" not in m for m in markers]
        not_found = [("not found" in m or "no quote" in m) for m in markers]
        groups = groups_of(musts)
        in_repeat = [False] * len(musts)
        for g in groups:
            if len(g) > 1:
                for i in g:
                    in_repeat[i] = True
        flags = {"groups": groups, "unmarked": unmarked}
        res = {name: replay(row, musts, flags, c, m, v) for name, (v, c, m) in VARIANTS.items()}
        pre = row.get("scoreBeforeCaps") if row.get("scoreBeforeCaps") is not None else row.get("matchScore")
        other_caps = [x for x in row.get("reasons") or [] if x.startswith("Capped:") and "evidence engine" not in x]
        stored_cap = any(x.startswith("Capped:") and "evidence engine" in x for x in row.get("reasons") or [])
        per.append({"row": row, "musts": musts, "in_repeat": in_repeat, "unmarked": unmarked, "not_found": not_found, "groups": groups, "res": res, "pre": pre,
                    "other_caps": other_caps, "stored_cap": stored_cap})

    n = len(per)
    cur = {p["row"]["jobId"]: capped(p["res"][CURRENT]) for p in per}
    # The stored rows carry the variant they were scored with until the next re-score; the reason text says which.
    stored_variant = "B" if any(OLD_REASON in x for r in ads for x in r.get("reasons") or []) else CURRENT
    old = {p["row"]["jobId"]: capped(p["res"]["B"]) for p in per}
    print(f"# Engine ceiling replay (theta {THETA}, min decided {ceilings.UNMET_MIN_DECIDED}, cap {ceilings.UNMET_CAP})\n")
    print(f"{n} ads with stored engine answers (of {len(rows)} scored). Pre-cap score = scoreBeforeCaps (matchScore when absent).\n")
    eff = [p for p in per if (p["pre"] or 0) > ceilings.UNMET_CAP]  # cap_row stamps no reason on an ad already at or below the cap
    mism = sum(1 for p in eff if capped(p["res"][stored_variant]) != p["stored_cap"])
    print(f"Check: replay of variant {stored_variant} (the stored rows' own) equals the stored engine-cap reason on {len(eff) - mism} of {len(eff)} ads with pre-cap score above {ceilings.UNMET_CAP} ({mism} differ). "
          f"\"Ads capped\" below counts every ad the ceiling flags; \"effective\" only those with pre-cap >= 70, where the cap lowers the tier.\n")

    print("## 1. Per variant\n")
    print(f"| variant | ads capped | effective (pre-cap >= 70) | pre-cap >= 70 ads that keep Strong | ads whose cap differs from production ({CURRENT}) | newly uncapped | newly capped |")
    print("|---|---|---|---|---|---|---|")
    for name in VARIANTS:
        c = [capped(p["res"][name]) for p in per]
        keep = sum(1 for p, x in zip(per, c) if (p["pre"] or 0) >= 70 and not x and not p["other_caps"])
        diff = sum(1 for p, x in zip(per, c) if x != cur[p["row"]["jobId"]])
        un = sum(1 for p, x in zip(per, c) if cur[p["row"]["jobId"]] and not x)
        nw = sum(1 for p, x in zip(per, c) if x and not cur[p["row"]["jobId"]])
        effn = sum(1 for p, x in zip(per, c) if x and (p["pre"] or 0) >= 70)
        print(f"| {name} | {sum(c)} | {effn} | {keep} | {diff} | {un} | {nw} |")
    strong = sum(1 for p in per if (p["pre"] or 0) >= 70)
    strong_other = sum(1 for p in per if (p["pre"] or 0) >= 70 and p["other_caps"])
    print(f"\nPre-cap >= 70: {strong} ads ({strong_other} of them also carry a role/location cap, so never keep Strong).\n")

    capped_b = [p for p in per if old[p["row"]["jobId"]]]
    only_ne = [p for p in capped_b if not capped(p["res"]["A"])]

    def unmet_idx(p: dict) -> list[int]:
        return [i for i, q in enumerate(p["musts"]) if q["status"] in ceilings.UNMET_STATUSES["B"]]

    with_rep = [p for p in capped_b if any(p["in_repeat"][i] for i in unmet_idx(p))]
    with_unm = [p for p in capped_b if any(p["unmarked"][i] for i in unmet_idx(p))]
    with_any = [p for p in capped_b if p in with_rep or p in with_unm]
    survive = [p for p in capped_b if capped(p["res"]["B combined"])]
    print("## 2. Where the variant B caps come from\n")
    print("| of the variant B caps | ads |\n|---|---|")
    print(f"| variant B caps | {len(capped_b)} |")
    print(f"| caused only by NOT_EVIDENCED (variant A would not cap) | {len(only_ne)} |")
    print(f"| involve at least one repeated group among the counted-unmet musts | {len(with_rep)} |")
    print(f"| involve at least one unmarked must among the counted-unmet musts | {len(with_unm)} |")
    print(f"| involve a repeated or an unmarked must | {len(with_any)} |")
    print(f"| survive the combined correction (B combined) | {len(survive)} |")
    print(f"| lose the cap under the combined correction | {len(capped_b) - len(survive)} |")
    fell_short = [p for p in capped_b if not capped(p["res"]["B combined"]) and p["res"]["B combined"] is None]
    print(f"| ... of those, fall under {ceilings.UNMET_MIN_DECIDED} decided musts after correction (no ceiling evaluated) | {len(fell_short)} |")

    print("\n## 3. Unmet share around theta (all ads with answers; None = under the minimum decided)\n")
    print("| unmet share | B | B combined | A current | A combined |\n|---|---|---|---|---|")
    names = ["B", "B combined", "A", "A combined"]
    for lo, hi, label in BINS:
        cells = []
        for nm in names:
            if lo == 0.0 and hi == 0.0:
                cells.append(sum(1 for p in per if p["res"][nm] and p["res"][nm]["share"] == 0))
            else:
                cells.append(sum(1 for p in per if p["res"][nm] and ((lo <= p["res"][nm]["share"] < hi) if lo > 0 else (0 < p["res"][nm]["share"] < hi))))
        print(f"| {label} | " + " | ".join(map(str, cells)) + " |")
    print("| None (< min decided) | " + " | ".join(str(sum(1 for p in per if p["res"][nm] is None)) for nm in names) + " |")

    print("\nSensitivity: ads capped at other thetas (same stored statuses)\n")
    print("| theta | B | B combined | A current | A combined |\n|---|---|---|---|---|")
    for th in (0.2, 0.25, 0.3, 0.35, 0.4, 0.5):
        print(f"| {th}{' (production)' if th == THETA else ''} | " + " | ".join(str(sum(capped(p['res'][nm], th) for p in per)) for nm in names) + " |")

    print("\n## 4. Repeated groups and unmarked musts\n")
    all_musts = sum(len(p["musts"]) for p in per)
    rep_groups = [g for p in per for g in p["groups"] if len(g) > 1]
    rep_musts = sum(len(g) for g in rep_groups)
    unm = sum(sum(p["unmarked"]) for p in per)
    nf = sum(sum(p["not_found"]) for p in per)
    print(f"Decided musts overall: {all_musts} in {n} ads. Repeated groups (size > 1): {len(rep_groups)} covering {rep_musts} musts (collapse removes {rep_musts - len(rep_groups)}). "
          f"Unmarked musts: {unm} ({unm / all_musts:.1%}). Marker not checkable (quote not found / absent), kept as marked: {nf}.\n")
    print("| | overall ads | capped ads (variant B) |\n|---|---|---|")
    ca = capped_b

    def row_stat(label: str, fn) -> None:
        a, b = [fn(p) for p in per], [fn(p) for p in ca]
        print(f"| {label} | {sum(1 for x in a if x)} ads, {sum(a)} items | {sum(1 for x in b if x)} ads, {sum(b)} items |")

    row_stat("repeated groups (size > 1)", lambda p: sum(1 for g in p["groups"] if len(g) > 1))
    row_stat("musts inside repeated groups", lambda p: sum(len(g) for g in p["groups"] if len(g) > 1))
    row_stat("unmarked musts", lambda p: sum(p["unmarked"]))
    row_stat("counted-unmet musts that are repeated", lambda p: sum(1 for i in unmet_idx(p) if p["in_repeat"][i]))
    row_stat("counted-unmet musts that are unmarked", lambda p: sum(1 for i in unmet_idx(p) if p["unmarked"][i]))
    if ca:
        print(f"\nPer capped ad: unmet musts {sum(len(unmet_idx(p)) for p in ca) / len(ca):.1f} on average of {sum(len(p['musts']) for p in ca) / len(ca):.1f} decided; "
              f"max repeated groups in one capped ad {max(sum(1 for g in p['groups'] if len(g) > 1) for p in ca)}, max unmarked musts {max(sum(p['unmarked']) for p in ca)}.")

    print("\n## 5. Capped ads whose cap goes away, by correction (variant B capped -> not capped)\n")
    print("| correction | caps lost |\n|---|---|")
    for nm in ("A", "B collapse", "B marked", "B combined"):
        print(f"| {nm} | {sum(1 for p in capped_b if not capped(p['res'][nm]))} |")

    out_dir = Path(args.out_dir)
    os.makedirs(out_dir, mode=0o700, exist_ok=True)
    os.chmod(out_dir, 0o700)
    path = out_dir / "candidates.csv"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    written = 0
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["ad_id", "title", "must_text", "status", "flag", "repeated_group_size", "counts_as_unmet_B", "ad_capped_B", "ad_capped_B_combined", "marker_note"])
        for p in per:
            row = p["row"]
            gsize = {i: len(g) for g in p["groups"] for i in g}
            for i, q in enumerate(p["musts"]):
                fl = [x for x, on in (("repeated", p["in_repeat"][i]), ("unmarked", p["unmarked"][i])) if on]
                if not fl:
                    continue
                w.writerow([row["jobId"], re.sub(r"\s+", " ", row.get("title") or ""), re.sub(r"\s+", " ", q.get("text") or ""), q["status"], "+".join(fl),
                            gsize[i] if p["in_repeat"][i] else "", q["status"] in ceilings.UNMET_STATUSES["B"], old[row["jobId"]], capped(p["res"]["B combined"]),
                            marker_for(row.get("description"), q.get("postingQuote") or "") if p["unmarked"][i] else ""])
                written += 1
    os.chmod(path, 0o600)
    print(f"\nCandidate list: {written} flagged musts -> {path} (mode 600)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
