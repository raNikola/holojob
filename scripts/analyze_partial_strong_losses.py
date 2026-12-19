#!/usr/bin/env python3
"""Read-only: why the sampled Strong ads of the partial-strong experiment lost their tier (owner brief 2026-11-28).

For each sampled ad that is not Strong after the run: score and tier before (the snapshot) and after (the scored list), the step that caused the change, the exact
reason string, the ad phrase behind it and the check that the phrase is in the ad text, and which part of the profile it meets. Then the same signals for the
ads that stayed Strong. Reads the stage files and the scored list in place; no model call, no write, no copy. Prints public ad data (title, company, one short
ad phrase), counts and ids; no profile value.

Cause of the change, derived from stored state (the scratch scorings were deleted after each chunk):
  Blocked: the block comes from the ad's read facts (`blockedBy`, basis `ad_read`) and the snapshot says the ad had no reading before -> reading.
  Possible: a ceiling cap by the engine (`ceilings.apply_unmet_ceiling`: the reason is "Capped: ... (evidence engine)"), the score before the caps was 70+ (`scoreBeforeCaps`,
            so the ad would have stayed Strong without it) and the snapshot says it had no engine answer before -> engine fill. Anything else -> unknown.

Usage: .venv/bin/python scripts/analyze_partial_strong_losses.py [--tag NAME]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
import ceilings  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402
import eligibility  # noqa: E402

STRONG_FROM = 70
FIELD = {"sponsorship_refused": "work rights (authorized countries)", "language": "spoken languages", "location": "allowed locations"}


def norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower()).strip()


def short(text: str, n: int = 90) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def unmet_musts(row: dict) -> tuple[list[dict], int]:
    reqs = (row.get("engineShadow") or {}).get("requirements") or []
    musts = [r for r in reqs if isinstance(r, dict) and r.get("importance") == "must" and r.get("status") in ceilings.DECIDED_STATUSES]
    # A row scored before 2026-12-05 was capped under variant B; its reason text says so.
    variant = "B" if any("not met by your profile" in x for x in row.get("reasons") or []) else ceilings.UNMET_VARIANT
    return [r for r in musts if r["status"] in ceilings.UNMET_STATUSES[variant]], len(musts)


def explain(row: dict, before: dict, tier: str) -> dict:
    ad = norm(row.get("description"))
    if tier == "blocked":
        block = (row.get("blockedBy") or [{}])[0]
        facts = row.get("llmFacts") or {}
        quote = (row.get("eligibility") or {}).get("quote") or facts.get("visaEvidence") or ""
        step = "reading" if not before["read"] and block.get("kind") == "sponsorship_refused" and (row.get("eligibility") or {}).get("basis") == "ad_read" else "unknown"
        found = bool(quote) and eligibility.quote_in_text(quote, row.get("description"))
        model_said = facts.get("visaSponsorship")
        by = ("the model's reading (visaSponsorship not_offered, with a quote)" if model_said == "not_offered"
              else f"the code's ad-text rule (`eligibility.refusal_in_text`); the reading said {model_said}")
        return {"step": step, "reason": f"Blocked: {block.get('text')}", "phrase": short(quote), "inAd": found, "foundBy": by,
                "field": FIELD.get(block.get("kind"), "unknown"), "basis": "explicit" if found else ("inferred (quote not in the ad text)" if quote else "inferred (no quote)")}
    cap = next((r for r in row.get("reasons") or [] if r.startswith("Capped:") and "evidence engine" in r), None)
    pre = row.get("scoreBeforeCaps")
    unmet, decided = unmet_musts(row)
    step = "engine fill" if cap and not before["engine"] and isinstance(pre, (int, float)) and pre >= STRONG_FROM else "unknown"
    first = next((r for r in unmet if r.get("postingQuote")), unmet[0] if unmet else {})
    verified = sum(1 for r in unmet if r.get("quoteVerified") is True)
    in_ad = sum(1 for r in unmet if r.get("postingQuote") and eligibility.quote_in_text(r["postingQuote"], row.get("description")))
    statuses = Counter(r["status"] for r in unmet)
    basis = "explicit (every unmet must is quoted from the ad)" if unmet and in_ad == len(unmet) else f"partly inferred ({len(unmet) - in_ad} of {len(unmet)} unmet musts have no ad quote)"
    return {"step": step, "reason": cap or "no cap reason found", "phrase": short(first.get("postingQuote") or first.get("text") or ""), "inAd": bool(first.get("postingQuote")) and eligibility.quote_in_text(first["postingQuote"], row.get("description")),
            "field": "profile evidence (CV / experience); no single Settings field", "basis": basis, "unmetStatuses": dict(statuses), "quotedInAd": f"{in_ad}/{len(unmet)}", "verifiedFlag": f"{verified}/{len(unmet)}", "preCaps": pre}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tag", default="partial-strong-20261128")
    args = ap.parse_args()
    folder = DATA / "analytics" / "experiments" / args.tag
    snap = json.loads((folder / "snapshot.json").read_text(encoding="utf-8"))
    results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
    before = {r["id"]: r for r in snap["strong"]}
    scored = {str(r["jobId"]): r for r in read_store(DATA / "jobs" / "scored_jobs.json")["jobs"]}
    lost = [r for r in results if r["tier"] != "strong"]
    kept = [r for r in results if r["tier"] == "strong"]
    lost.sort(key=lambda r: (r["tier"] != "blocked", float(scored[r["id"]]["matchScore"]) - r["scoreBefore"]))

    print(f"{len(lost)} of {len(results)} sampled ads lost Strong (Blocked first, then by score drop)\n")
    rows = []
    for r in lost:
        row, b = scored[r["id"]], before[r["id"]]
        e = explain(row, b, r["tier"])
        rows.append((r, row, b, e))
        print(f"id {r['id']}  [{b['band']}]  {row.get('site')}")
        print(f"  title:    {short(row.get('title'), 100)}   company: {short(row.get('company'), 60)}")
        print(f"  before:   score {b['score']:.0f}  tier Strong   (missing before: {', '.join(b['missing'])})")
        print(f"  after:    score {row['matchScore']}  tier {r['tier'].capitalize()}" + (f"  (score before caps {e['preCaps']})" if "preCaps" in e else ""))
        print(f"  step:     {e['step']}")
        print(f"  reason:   {e['reason']}")
        print(f"  phrase:   \"{e['phrase']}\"  (in ad text: {'yes' if e['inAd'] else 'no'})")
        print(f"  conflicts with: {e['field']}")
        if "foundBy" in e:
            print(f"  found by: {e['foundBy']}")
        print(f"  basis:    {e['basis']}" + (f"; unmet statuses {e['unmetStatuses']}; unmet musts quoted from the ad {e["quotedInAd"]}" if "unmetStatuses" in e else ""))
        print()

    print("counts")
    print("  by step:", dict(Counter(e["step"] for *_, e in rows)))
    print("  by reason class:", dict(Counter(("Blocked: sponsorship / right to work" if r["tier"] == "blocked" else "Capped at 69: unmet musts (evidence engine)") for r, *_ in rows)))
    explicit = sum(1 for *_, e in rows if e["basis"].startswith("explicit"))
    print(f"  explicit in the ad text: {explicit} of {len(rows)}; inferred or partly inferred: {len(rows) - explicit}")
    print("  note: for a cap, 'explicit' means every must requirement counted as unmet is quoted from the ad; whether the profile meets it is the engine's judgement")

    # the ads that stayed Strong
    signals = Counter()
    any_signal = beyond = 0
    for r in kept:
        row = scored[r["id"]]
        unmet, decided = unmet_musts(row)
        eligibility = row.get("eligibility") or {}
        lang = row.get("languageState") or {}
        found = {
            "unmetMusts": bool(unmet),
            "workRightsUnconfirmed": (row.get("workAuthorization") or {}).get("status") not in (None, "ok", "not_needed", "eligible") and eligibility.get("state") != "ok",
            "languageUnconfirmed": bool(lang.get("unconfirmed")) or bool(lang.get("blocking")),
            "clearanceUnconfirmed": bool(row.get("clearanceUnconfirmed")),
            "blockedBy": bool(row.get("blockedBy")),
        }
        for k, v in found.items():
            signals[k] += v
        any_signal += any(found.values())
        beyond += any(v for k, v in found.items() if k != "workRightsUnconfirmed")
    print(f"\nthe {len(kept)} that stayed Strong: with any signal that did not change the tier: {any_signal}; "
          f"with a signal other than the work-rights 'Unconfirmed' state (needs a permit, ad silent on sponsorship): {beyond}")
    for k, v in signals.items():
        print(f"  {k}: {v}")
    share = [(len(unmet_musts(scored[r['id']])[0]), unmet_musts(scored[r['id']])[1]) for r in kept]
    with_answer = [(u, d) for u, d in share if d]
    print(f"  with an engine answer: {len(with_answer)}; unmet musts among them: min {min((u for u, _ in with_answer), default=0)}, max {max((u for u, _ in with_answer), default=0)}; "
          f"highest unmet share {max((u / d for u, d in with_answer), default=0):.2f} (cap applies at {ceilings.UNMET_THETA})")
    states = Counter((scored[r['id']].get('workAuthorization') or {}).get('status') for r in kept)
    print("  workAuthorization status among them:", dict(states))
    return 0


if __name__ == "__main__":
    sys.exit(main())
