#!/usr/bin/env python3
"""Read-only: the must requirements counted unmet for the sampled Strong ads that the engine ceiling capped at 69 (owner brief 2026-11-28).

For each capped ad of the partial-strong experiment: every must requirement the ceiling counts as unmet (variant B: CONTRADICTED + NOT_EVIDENCED), with the
requirement text, the ad wording that makes it a must (a marker word in the quote's sentence, else in the nearest heading line above it, else "no marker"),
its status and the evidence item the engine offered for it. Also the replay of the ceiling with variant A (CONTRADICTED only) from the stored answers.
This analyses the caps of variant B, production until 2026-12-05; since then only CONTRADICTED counts (variant A).
No model call, no write to data. Stdout carries ad titles, requirement phrases from the ad, ids, statuses and counts; the profile evidence TEXT goes only to the
mode-600 file given with --out (it is the owner's private data).

Usage: .venv/bin/python scripts/list_unmet_musts_of_capped.py --out FILE [--tag NAME] [--full N]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
import ceilings  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

MARKER = re.compile(r"\b(required?|requirements?|must|mandatory|essential|need(?:ed|s)?|you will have|you have|you bring|you are|minimum|at least|proven|demonstrated|"
                    r"necessary|qualifications|what we(?:'re| are) looking for|who you are)\b", re.I)
DECIDED = ceilings.DECIDED_STATUSES


def squash(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def short(text: str, n: int = 110) -> str:
    text = squash(text)
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def marker_for(description: str, quote: str) -> str:
    """Marker wording around the quote: in its own line/sentence, else the nearest heading line above it, else none."""
    desc = description or ""
    q = squash(quote)
    if not q:
        return "no marker (no quote)"
    flat = re.sub(r"[ \t]+", " ", desc)
    idx = flat.lower().find(q.lower())
    if idx < 0:
        words = q.lower().split()
        idx = flat.lower().find(" ".join(words[:6])) if len(words) >= 6 else -1
    if idx < 0:
        return "no marker (quote not found in the ad text)"
    start = max(flat.rfind("\n", 0, idx), flat.rfind(". ", 0, idx))
    end_candidates = [p for p in (flat.find("\n", idx + len(q)), flat.find(". ", idx + len(q))) if p >= 0]
    end = min(end_candidates) if end_candidates else len(flat)
    own = flat[start + 1:end]
    m = MARKER.search(own)
    if m:
        return f'"{m.group(0)}" in the same sentence/line'
    lines = flat[:idx].split("\n")
    for line in reversed(lines[:-1] if len(lines) > 1 else lines):
        line = line.strip()
        if 2 < len(line) <= 70 and not line.endswith((".", ",", ";")):
            hm = MARKER.search(line)
            return f'"{hm.group(0)}" in the heading "{short(line, 60)}"' if hm else f'no marker (listed under the heading "{short(line, 60)}")'
    return "no marker"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tag", default="partial-strong-20261128")
    ap.add_argument("--out", required=True)
    ap.add_argument("--full", type=int, default=5, help="how many ads (lowest unmet share first) to print in full")
    args = ap.parse_args()
    folder = DATA / "analytics" / "experiments" / args.tag
    results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
    scored = {str(r["jobId"]): r for r in read_store(DATA / "jobs" / "scored_jobs.json")["jobs"]}

    capped = []
    for r in results:
        row = scored[r["id"]]
        cap = next((x for x in row.get("reasons") or [] if x.startswith("Capped:") and "evidence engine" in x), None)
        if r["tier"] != "strong" and cap:
            capped.append((r, row))
    info = []
    for r, row in capped:
        reqs = (row.get("engineShadow") or {}).get("requirements") or []
        musts = [q for q in reqs if isinstance(q, dict) and q.get("importance") == "must" and q.get("status") in DECIDED]
        unmet = [q for q in musts if q["status"] in ceilings.UNMET_STATUSES["B"]]
        a = ceilings.unmet_share(row, "A")
        b = ceilings.unmet_share(row, "B")
        info.append({"r": r, "row": row, "musts": musts, "unmet": unmet, "share": len(unmet) / len(musts) if musts else 0.0, "a": a, "b": b})
    info.sort(key=lambda x: x["share"])

    def render(x: dict, with_evidence: bool, to_file: bool) -> list[str]:
        row = x["row"]
        out = [f"{row['jobId']}  {short(row.get('title'), 90)}  | unmet {len(x['unmet'])} of {len(x['musts'])} decided musts = {x['share']:.2f}; score {x['r']['scoreBefore']:.0f} -> {row['matchScore']} (before caps {row.get('scoreBeforeCaps')})"]
        for i, q in enumerate(x["unmet"], 1):
            ev = q.get("evidenceId") or ""
            line = (f'  {i}. "{short(q.get("postingQuote") or q.get("text"), 110)}" | must by: {marker_for(row.get("description"), q.get("postingQuote") or "")} | '
                    f'status {q["status"]} | evidence: ')
            if not ev:
                line += "none found"
            elif to_file:
                line += f'{ev} (strength {q.get("strength")}): "{short(q.get("evidenceQuote"), 140)}"'
            else:
                line += f'{ev} (strength {q.get("strength")}; text in the file)'
            out.append(line)
        return out

    fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        for x in info:
            fh.write("\n".join(render(x, True, True)) + "\n\n")
    os.chmod(args.out, 0o600)

    print(f"{len(info)} capped ads (of {len(results)} sampled); full list in {args.out} (mode 600)\n")
    for k, x in enumerate(info):
        if k < args.full:
            print("\n".join(render(x, True, False)) + "\n")
        else:
            print(f"{x['row']['jobId']}  {short(x['row'].get('title'), 70)}  | unmet musts {len(x['unmet'])} of {len(x['musts'])}, share {x['share']:.2f}")
    print("\nstatus mix of the counted unmet musts (all 13):", {s: sum(q['status'] == s for x in info for q in x['unmet']) for s in ceilings.UNMET_STATUSES["B"]})
    stays = [x for x in info if not (x["a"] and x["a"]["share"] >= ceilings.UNMET_THETA)]
    print(f"\nreplay, variant A (CONTRADICTED only) at theta {ceilings.UNMET_THETA}: {len(stays)} of {len(info)} would not be capped by the ceiling")
    for x in info:
        a = x["a"]
        pre = x["row"].get("scoreBeforeCaps")
        other = [c for c in x["row"].get("reasons") or [] if c.startswith("Capped:") and "evidence engine" not in c]
        print(f"  {x['row']['jobId']}: A unmet {a['unmet'] if a else 'n/a'} of {a['decided'] if a else 'n/a'}; score before caps {pre}; other caps: {len(other)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
