#!/usr/bin/env python3
"""Run the regional rules on the current ledger and report what they would change (owner brief 2026-12-02). Read only, no model call.

    .venv/bin/python scripts/measure_regional_rules.py --root /mnt/storage/apps/holojob [--recommended FILE]

`--recommended` is the JSON of scripts/measure_recommended_ids.js (the Recommended list as the shipped fitTier.js / queryJobList build it).
Output: counts, ids and public ad titles only. Never an ad sentence, a quote, a profile value or a note. The reference label for the detection accuracy is
the reading's own `llmFacts.visaSponsorship` (a model's reading of the same ad), not a human label: say so wherever the numbers are quoted.
`data/` is fingerprinted (path, size, mtime; `data/secrets` is not entered) before and after, and the run says if anything changed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import regional_rules as rr  # noqa: E402
import regional_scoring  # noqa: E402
from dimensions.location_match import is_remote_job  # noqa: E402
from sponsorship_text import refuses_sponsorship  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

SAMPLE = 8


def snapshot(data_dir: Path) -> dict[str, tuple[int, int]]:
    """{relative path: (size, mtime_ns)} of every file under data/ except data/secrets (never entered). Names and numbers only."""
    out: dict[str, tuple[int, int]] = {}
    for path in sorted(data_dir.rglob("*")):
        rel = path.relative_to(data_dir)
        if rel.parts and rel.parts[0] == "secrets":
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        if path.is_file():
            out[str(rel)] = (stat.st_size, stat.st_mtime_ns)
    return out


def fingerprint(snap: dict) -> str:
    digest = hashlib.sha256()
    for rel, (size, mtime) in sorted(snap.items()):
        digest.update(f"{rel}|{size}|{mtime}\n".encode())
    return digest.hexdigest()[:16]


def load_json(path: Path):
    return read_store(path)


def pct(a: int, b: int) -> str:
    return f"{100 * a / b:.0f}%" if b else "n/a"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path("/mnt/storage/apps/holojob"))
    parser.add_argument("--recommended", type=Path)
    args = parser.parse_args()
    data = args.root / "data"
    snap_before = snapshot(data)
    before = fingerprint(snap_before)

    ledger = read_store(data / "jobs" / "job_history.json").get("jobs") or {}
    intelligence = load_json(data / "intelligence" / "candidate-intelligence.json")
    prefs = intelligence.get("jobFitPreferences") or {}
    rules, problems = rr.load_rules()
    recommended = set()
    if args.recommended:
        recommended = set(load_json(args.recommended).get("recommended") or [])

    out: dict = {"rulesProblems": problems, "ledgerAds": len(ledger), "recommendedAds": len(recommended),
                 "profile": {"holdsCount": len(rr._holds(prefs)), "relocation": prefs.get("relocation") or "none"}}
    structured, text_stage = Counter(), Counter()
    by_region_mode: Counter = Counter()
    pre_fetch_by_code: Counter = Counter()
    changes_rec: Counter = Counter()
    changes_all: Counter = Counter()
    no_text = 0
    us_inferred, us_inferred_remote_text = 0, []
    ref = {"support": Counter(), "refused": Counter()}  # (detector, reference) -> n
    mistakes: dict[str, list] = {"supportFalsePositive": [], "supportMissed": [], "refusalFalsePositive": [], "refusalMissed": []}
    outcome_of: dict[str, str] = {}

    for job_id, entry in ledger.items():
        job = dict(entry.get("job") or {})
        job["llmFacts"] = entry.get("llmFacts") or None
        if not job.get("llmFacts"):
            job.pop("llmFacts", None)
        has_text = bool((job.get("description") or "").strip())
        pre = rr.classify(job, prefs, rules, text=False)
        full = regional_scoring.assess(job, prefs, rules)  # the path the scorer takes (scorer.py), the B2B exception included
        structured[pre["outcome"]] += 1
        text_stage[full["outcome"]] += 1
        outcome_of[job_id] = full["outcome"]
        by_region_mode[(full["region"], full["mode"], full["outcome"])] += 1
        if pre["outcome"] == rr.EXCLUDE:
            pre_fetch_by_code[pre["code"]] += 1
        if not has_text:
            no_text += 1
        if full["outcome"] != rr.KEEP:
            changes_all[full["outcome"]] += 1
        if job_id in recommended and full["outcome"] != rr.KEEP:
            changes_rec[full["outcome"]] += 1
        # How safe is the inference "a city in the US with no remote mark is on-site" before the text is read?
        if pre["code"] == "us_onsite" and pre["modeBasis"] == "inferred" and has_text:
            us_inferred += 1
            if is_remote_job(job):
                us_inferred_remote_text.append(job_id)
        # Detection accuracy against the reading's own labels, on non-held, non-remote ads with text and a reading.
        facts = job.get("llmFacts") or {}
        if has_text and facts.get("visaSponsorship"):
            signals = rr.text_signals(job.get("description"))
            title = str(job.get("title") or "")[:70]
            label = facts["visaSponsorship"]
            detected_support = signals["sponsorship"] or signals["relocation"]
            ref_support = label == "offered"
            ref["support"][(detected_support, ref_support)] += 1
            if detected_support and not ref_support and len(mistakes["supportFalsePositive"]) < SAMPLE:
                mistakes["supportFalsePositive"].append({"id": job_id, "title": title, "reading": label, "sponsorship": signals["sponsorship"], "relocation": signals["relocation"]})
            if ref_support and not detected_support and len(mistakes["supportMissed"]) < SAMPLE:
                mistakes["supportMissed"].append({"id": job_id, "title": title, "reading": label})
            ref_refused = label == "not_offered" and refuses_sponsorship(facts.get("visaEvidence"))
            ref["refused"][(signals["sponsorshipRefused"], ref_refused)] += 1
            if signals["sponsorshipRefused"] and not ref_refused and len(mistakes["refusalFalsePositive"]) < SAMPLE:
                mistakes["refusalFalsePositive"].append({"id": job_id, "title": title, "reading": label})
            if ref_refused and not signals["sponsorshipRefused"] and len(mistakes["refusalMissed"]) < SAMPLE:
                mistakes["refusalMissed"].append({"id": job_id, "title": title, "reading": label})

    out["structuredStage"] = dict(structured)
    out["textStage"] = dict(text_stage)
    out["adsWithoutText"] = no_text
    out["preFetchExcludedByCode"] = dict(pre_fetch_by_code)
    out["regionModeOutcome"] = {f"{r}/{m}/{o}": n for (r, m, o), n in sorted(by_region_mode.items(), key=lambda kv: -kv[1])}
    out["usInferredOnsite"] = {"withText": us_inferred, "remoteByTextOrFlag": len(us_inferred_remote_text),
                               "ids": us_inferred_remote_text[:SAMPLE]}
    detection = {}
    for name in ("support", "refused"):
        c = ref[name]
        tp, fp, fn, tn = c[(True, True)], c[(True, False)], c[(False, True)], c[(False, False)]
        detection[name] = {"tp": tp, "fp": fp, "fn": fn, "tn": tn, "precision": pct(tp, tp + fp), "recall": pct(tp, tp + fn), "n": tp + fp + fn + tn}
    out["detectionVsReading"] = detection
    out["mistakeSamples"] = mistakes
    scored_ids = {row.get("jobId") for row in (read_store(data / "jobs" / "scored_jobs.json").get("jobs") or [])}
    in_scored, ledger_only = Counter(), Counter()
    for job_id in recommended:
        if outcome_of.get(job_id) in (rr.EXCLUDE, rr.BLOCKED):
            (in_scored if job_id in scored_ids else ledger_only)[outcome_of[job_id]] += 1
    # Only a row the scorer scores is stamped with its Blocked fact: a Recommended ad that is in the ledger only is not re-stamped by a scoring run.
    out["recommendedLeavingInScoredSet"] = dict(in_scored)
    out["recommendedLeavingLedgerOnly"] = dict(ledger_only)
    out["changesAmongAllLedger"] = dict(changes_all)
    out["changesAmongRecommended"] = dict(changes_rec)
    out["recommendedStillKept"] = len(recommended) - sum(changes_rec.values())

    # What the existing blocks already say: the right-to-work blocks that stay as they are until the owner decides (brief item 3).
    scored = read_store(data / "jobs" / "scored_jobs.json").get("jobs") or []
    kinds: Counter = Counter()
    blocked_rec = Counter()
    for row in scored:
        for blocker in row.get("blockedBy") or []:
            kinds[blocker.get("kind")] += 1
        elig = row.get("eligibility") or {}
        if elig.get("state") == "sponsorship_refused":
            kinds[f"eligibility:{elig.get('kind')}"] += 1
            if row.get("jobId") in recommended:
                blocked_rec[elig.get("kind")] += 1
    out["existingBlockedByKind"] = dict(kinds)
    out["existingRefusedKindsStillRecommended"] = dict(blocked_rec)
    out["regionalOutcomeAgainstExistingBlocks"] = {
        o: sum(1 for row in scored if outcome_of.get(row.get("jobId")) == o and (row.get("blockedBy") or [])) for o in (rr.EXCLUDE, rr.BLOCKED, rr.UNCONFIRMED, rr.WARN)}

    snap_after = snapshot(data)
    after = fingerprint(snap_after)
    changed = sorted(rel for rel in snap_before.keys() | snap_after.keys() if snap_before.get(rel) != snap_after.get(rel))
    out["dataFingerprint"] = {"before": before, "after": after, "unchanged": before == after, "changedPaths": changed[:20]}
    print(json.dumps(out, indent=1))
    return 0 if before == after else 1


if __name__ == "__main__":
    raise SystemExit(main())
