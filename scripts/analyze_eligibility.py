#!/usr/bin/env python3
"""Task D (owner brief 2026-11-30): eligibility apart from professional fit and from the owner's own signals. ANALYSIS ONLY: no model call, no rule,
profile or list change. Reads the gate facts the scorer already stamped on each row (from the reading, by code: `eligibility`, `blockedBy`,
`locationState`, `languageState`, `clearanceUnconfirmed`, `workAuthorization`, `dataStatus`), the stored P3 answers (production mapping) and the
live Active list. Writes one result file under data/analytics/experiments/<name>/ (600 / 700); prints ids, enums and counts only.

    scripts/node-sandbox node scripts/list-active-groups.js --detail > ACTIVE.json      # the live Active list (ids and groups only)
    .venv/bin/python scripts/analyze_eligibility.py --active ACTIVE.json --out /mnt/storage/apps/holojob/data/analytics/experiments/eligibility-20261130

Per-ad eligibility state (composed here from existing gate facts; the composition is an open owner question, nothing in production reads it):
    unavailable   the scorer's Blocked gates (blockedBy: sponsorship_refused, language, location, security_clearance), with the reasons
    available     every gate settled in the candidate's favour: work rights authorized or sponsorship offered (ad read), location "in",
                  no unconfirmed language, no unconfirmed clearance, no "Verify location" flag
    unknown       everything else, with the gates that are not settled; never counted as available or unavailable
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import analyze_fit_b_vs_p3 as ab  # noqa: E402
import analyze_fit_mapping as afm  # noqa: E402

UNAVAILABLE, AVAILABLE, UNKNOWN, NO_ROW = "unavailable", "available", "unknown", "no row"
ELIG_ORDER = {UNAVAILABLE: 0, UNKNOWN: 1, AVAILABLE: 2}
P3_ORDER = ab.P3_ORDER
RTW = "right_to_work_required"  # code: an existing right to work required, no sponsorship wording -> refused (eligibility.py)


def state_of(row: dict | None) -> tuple[str, list[str]]:
    """(state, reasons) from the stamped gate facts of one row."""
    if row is None:
        return NO_ROW, ["no scored row"]
    blocked = row.get("blockedBy") or []
    elig = row.get("eligibility") if isinstance(row.get("eligibility"), dict) else {}
    if blocked:
        reasons = []
        for b in blocked:
            kind = b.get("kind")
            reasons.append(f"{kind}:{elig.get('kind')}" if kind == "sponsorship_refused" else str(kind))
        return UNAVAILABLE, sorted(set(reasons))
    open_gates = []
    if elig.get("state") not in ("authorized", "sponsorship_offered"):
        open_gates.append(f"work rights {elig.get('state') or 'none'} ({elig.get('kind') or '-'})")
    if row.get("dataStatus") != "sufficient" or elig.get("basis") == "not_read":
        open_gates.append("ad not read")
    loc = row.get("locationState") if isinstance(row.get("locationState"), dict) else None
    if not loc or loc.get("state") != "in":
        open_gates.append(f"location {(loc or {}).get('state') or 'dormant'}")
    if ((row.get("workAuthorization") or {}).get("location") or {}).get("flag"):
        open_gates.append("verify location (remote, country not stated)")
    if (row.get("languageState") or {}).get("unconfirmed"):
        open_gates.append("language unconfirmed")
    if row.get("clearanceUnconfirmed"):
        open_gates.append("clearance unconfirmed")
    return (UNKNOWN, open_gates) if open_gates else (AVAILABLE, [])


def groups_of_signals() -> dict[str, set[str]]:
    """The owner's signals, kept apart (owner correction 2026-11-30): positives = applied only; saved, kept, maybe and the rest are their own groups."""
    g = afm.controls()
    applied = g.get("applied", set())
    neg = (g.get("rejected", set()) | g.get("holdoutV2:skip", set()) | g.get("fitCompareLabelled:neg", set())) - applied
    return {
        "applied (positive)": applied,
        "saved, not applied": g.get("saved", set()) - applied,
        "kept, not applied": g.get("kept", set()) - applied,
        "maybe (holdout-v2), not applied": g.get("holdoutV2:maybe", set()) - applied,
        "apply verdict / labelled positive, not applied": (g.get("holdoutV2:apply", set()) | g.get("fitCompareLabelled:pos", set())
                                                            | g.get("fitCompareLabelled:posApply", set())) - applied,
        "negative (rejected, holdout skip, labelled negative)": neg,
        "skip for eligibility (holdout-v2 barrier stated)": g.get("holdoutV2:skip-eligBarrier", set()),
        "applied, voided": g.get("appliedVoided", set()) - applied,
    }


def auc_or_none(pos, neg):
    return ab.auc(pos, neg) if len(pos) >= 1 and len(neg) >= 1 else None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--active", type=Path, required=True, help="list-active-groups.js --detail output")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    out_dir = afm.experiment_dir(args.out)
    active = {x["id"]: x["group"] for x in json.loads(args.active.read_text(encoding="utf-8"))}
    rows = {r["jobId"]: r for r in afm.scored_rows()}
    sig = groups_of_signals()
    all_ids = sorted(set(active) | set().union(*sig.values()))
    p3, _ = ab.p3_for(all_ids)
    st = {i: state_of(rows.get(i)) for i in all_ids}
    res: dict = {"activeN": len(active), "activeGroups": dict(Counter(active.values()))}

    # 1. owner signals
    s1 = {}
    for name, ids in sig.items():
        ids = sorted(ids)
        s1[name] = {"n": len(ids), "eligibility": dict(Counter(st[i][0] for i in ids)),
                    "unavailableReasons": dict(Counter(r for i in ids if st[i][0] == UNAVAILABLE for r in st[i][1])),
                    "unknownGates": dict(Counter(r for i in ids if st[i][0] == UNKNOWN for r in st[i][1])),
                    "p3Category": dict(Counter(p3[i]["category"] if i in p3 else "missing" for i in ids)),
                    "p3CoverageMissing": sum(1 for i in ids if i not in p3 or p3[i]["coverage"] is None),
                    "inActive": sum(1 for i in ids if i in active),
                    "ads": [{"id": i, "elig": st[i][0], "why": st[i][1], "p3": p3[i]["category"] if i in p3 else None,
                             "cov": round(p3[i]["coverage"], 3) if i in p3 and p3[i]["coverage"] is not None else None} for i in ids]}
    res["signals"] = s1
    pos = sorted(sig["applied (positive)"])
    neg = sorted(sig["negative (rejected, holdout skip, labelled negative)"])

    def sep(name, value):
        p = [value(i) for i in pos if value(i) is not None]
        n = [value(i) for i in neg if value(i) is not None]
        return {"posN": len(p), "negN": len(n), "posMissing": len(pos) - len(p), "negMissing": len(neg) - len(n), "auc": auc_or_none(p, n)}

    res["separation"] = {
        "eligibility (unavailable<unknown<available)": sep("e", lambda i: ELIG_ORDER.get(st[i][0])),
        "P3 category": sep("c", lambda i: P3_ORDER[p3[i]["category"]] if i in p3 else None),
        "P3 coverage (missing = missing data)": sep("v", lambda i: p3[i]["coverage"] if i in p3 else None),
    }

    # 2. Active matrix: eligibility state x list group (and the fit category behind the Blocked group)
    order = ("excellent", "strong", "possible", "weak", "notRead", "blocked", "closed")
    matrix = {g: dict(Counter(st[i][0] for i, gg in active.items() if gg == g)) for g in order if any(gg == g for gg in active.values())}
    for g, c in matrix.items():
        tot = sum(c.values())
        c["unknownShare"] = round(c.get(UNKNOWN, 0) / tot, 3) if tot else None
    res["activeMatrix"] = matrix
    res["activeUnknownGates"] = dict(Counter(r for i in active if st[i][0] == UNKNOWN for r in st[i][1]))
    res["activeUnavailableReasons"] = dict(Counter(r for i in active if st[i][0] == UNAVAILABLE for r in st[i][1]))
    res["blockedGroupFitCategory"] = dict(Counter((rows.get(i) or {}).get("fitCategory") or "none" for i, g in active.items() if g == "blocked"))

    # 3. list effect, applied nowhere: Excellent + Strong by fit category (the Blocked group included)
    es = [i for i in active if (rows.get(i) or {}).get("fitCategory") in ("Excellent", "Strong")]
    only_rtw = [i for i in es if st[i][0] == UNAVAILABLE and st[i][1] == [f"sponsorship_refused:{RTW}"]]
    res["listEffect"] = {"excellentStrongByFit": len(es), "byEligibility": dict(Counter(st[i][0] for i in es)),
                         "unavailableReasons": dict(Counter(r for i in es if st[i][0] == UNAVAILABLE for r in st[i][1])),
                         "unavailableOnlyRightToWorkRequired": len(only_rtw),
                         "unknownGates": dict(Counter(r for i in es if st[i][0] == UNKNOWN for r in st[i][1])),
                         "workModeOfUnknown": dict(Counter(((rows.get(i) or {}).get("llmFacts") or {}).get("workMode") for i in es if st[i][0] == UNKNOWN))}

    from calibration.fit_p3 import write_private_json
    write_private_json(out_dir / "report.json", res)
    print(json.dumps({k: v for k, v in res.items() if k != "signals"}, indent=1))
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "ads"} for k, v in res["signals"].items()}, indent=1))
    print(f"written: {out_dir / 'report.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
