#!/usr/bin/env python3
"""Offline analysis of the stored fit answers (owner brief 2026-11-30): criterion distributions, mapping variants against the production mapping,
control signals, the Weak preconditions, and two integrity checks. ANALYSIS ONLY: no model call, no write to the scored list, the store, Settings
or any production file. Writes one result file under data/analytics/experiments/<name>/ (600 / 700) and prints counts and ids only (never ad
text, a quote, profile text or an evidence line).

    .venv/bin/python scripts/analyze_fit_mapping.py report --out /mnt/storage/apps/holojob/data/analytics/experiments/fit-mapping-variants-20261130
    HOLOJOB_ENGINE_SHADOW=1 .venv/bin/python scripts/analyze_fit_mapping.py engine --out DIR   # 4a: non-judged shadow replay in memory, no save

Variants: python/calibration/fit_mapping_variants.py (mapping version ids; the baseline IS fit_p3.categorize). The sensitivity view moves one
coverage cut at a time by +-0.1; it is a sensitivity reading, never a proposal (no threshold search).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
for sub in ("cv_analysis", "llm", "job_scoring"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))
REAL_DATA = Path("/mnt/storage/apps/holojob/data")
EXPERIMENTS = REAL_DATA / "analytics" / "experiments"
SCORED = REAL_DATA / "jobs" / "scored_jobs.json"
STORE = REAL_DATA / "cache" / "fit-assessments.json"
EVAL_DIR = Path.home() / "holojob-eval"
for _env, _dir in (("HOLOJOB_CONFIG_DIR", "config"), ("HOLOJOB_AI_DIR", "ai"), ("HOLOJOB_SECRETS_DIR", "secrets")):
    os.environ.setdefault(_env, str(REAL_DATA / _dir))

CATS = ("Excellent", "Strong", "Possible", "Weak", "Irrelevant")
CUTS = ("excellentCoverage", "strongCoverage", "weakCoverageCore", "weakCoveragePartial", "reliableResolvedShare")


def _job_state(data) -> dict:
    """The owner's statuses from the database (stage 7: job-state.json is no longer read)."""
    python_dir = str(Path(__file__).resolve().parents[1] / "python")
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import job_state_repo  # noqa: PLC0415
    return job_state_repo.load(data)


def experiment_dir(path: Path) -> Path:
    resolved = path.resolve()
    if EXPERIMENTS.resolve() not in resolved.parents:
        raise SystemExit(f"refused: {path} is not a folder under {EXPERIMENTS}")
    return resolved


def load_json(path: Path):
    return read_store(path)


def scored_rows() -> list[dict]:
    return load_json(SCORED)["jobs"]


# ------------------------------------------------------------------ assessment of every stamped row
def assess_rows(rows: list[dict]):
    """[(row, ratings, second)] for every row stamp() would stamp, recomputed by production code from the stored reply."""
    import fit_assess
    from calibration import fit_p3
    ctx = fit_assess.load_context(REAL_DATA / "profile" / "candidate-profile.json", REAL_DATA / "intelligence" / "candidate-intelligence.json",
                                  REAL_DATA / "profile-enrichment.json")
    if ctx is None:
        raise SystemExit("no profile or intelligence: nothing to assess")
    entries = fit_assess.read_store(STORE)
    out = []
    for row in rows:
        if not (row.get("description") or "").strip():
            continue
        entry = entries.get(fit_assess.ad_key(row))
        if not isinstance(entry, dict) or not isinstance(entry.get("reply"), dict):
            continue
        # stamp() writes P3's own class as roleClass (source "fit") when Fit 3 had none; production saw no second opinion for those rows.
        second = row.get("roleClass") if row.get("roleClass") in fit_assess.ROLE_CLASSES and row.get("roleClassSource") != "fit" else None
        title, description, _ = fit_p3.ad_text(row)
        r = fit_p3.ratings(entry["reply"], description, title, ctx.block, ctx.level, ctx.industries)
        out.append((row, r, second, entry))
    return out, ctx, entries


def bin_cov(v):
    if v is None:
        return "none"
    for edge, name in ((0.3333, "<0.33"), (0.5, "0.33-0.5"), (0.75, "0.5-0.75"), (0.9, "0.75-0.9"), (1.0, "0.9-<1")):
        if v < edge:
            return name
    return "1.0"


def capped(n: int) -> str:
    return "8+" if n >= 8 else str(n)


def criteria(r: dict) -> dict:
    from calibration import fit_mapping_variants as fmv
    cov = fmv.coverage(r["C"], False)
    cov_in = fmv.coverage(r["C"], True)
    return {"role": r["R"], "transfer": r["T"], "interests": r["I"], "level": r["S"], "domain": r["D"],
            "coreCount": capped(cov["core"]), "resolvedCore": capped(cov["resolved"]), "missingCore": capped(cov["missing"]), "unclearCore": capped(cov["unclear"]),
            "coverageMout": bin_cov(cov["coverage"]), "coverageMin": bin_cov(cov_in["coverage"]), "anyContradicted": cov["contradicted"] > 0}


def share_top(counter: Counter) -> float:
    total = sum(counter.values())
    return round(max(counter.values()) / total, 3) if total else 0.0


# ------------------------------------------------------------------ control signals and labels
def controls() -> dict[str, set[str]]:
    """Owner signals (applied, saved, kept, rejected) and the existing labels; ids only."""
    import kept_ads
    groups: dict[str, set[str]] = defaultdict(set)
    apps = read_store(REAL_DATA / "applications" / "applications.json")["applications"]
    for a in apps.values():
        job = (a.get("posting") or {}).get("jobId")
        if not job:
            continue
        kinds = [e.get("type") for e in a.get("events") or [] if e.get("type") in ("application_voided", "application_restored")]
        groups["appliedVoided" if kinds and kinds[-1] == "application_voided" else "applied"].add(job)
    for v in _job_state(REAL_DATA)["jobs"].values():
        if v.get("status") in ("saved", "rejected", "applied_manually"):
            groups[{"saved": "saved", "rejected": "rejected", "applied_manually": "applied"}[v["status"]]].add(v.get("jobId"))
        if v.get("keep") is True:
            groups["kept"].add(v.get("jobId"))
    groups["kept"] |= set(kept_ads.load(REAL_DATA / "jobs" / "rescored_kept.json"))
    with open(EVAL_DIR / "holdout-v2-owner-confirmed-2026-11-21.csv", encoding="utf-8", newline="") as fh:
        for rec in csv.DictReader(fh):
            if re.fullmatch(r"[0-9a-f]{16}", rec.get("id") or ""):
                verdict, elig = rec["fit verdict"].strip().lower(), rec["eligibility"].strip().lower()
                groups[f"holdoutV2:{verdict}{'-eligBarrier' if elig.startswith('barrier') else ''}"].add(rec["id"])
    labelled = load_json(EXPERIMENTS / "fit-compare-labelled" / "ids.json")["labels"]
    for i, lab in labelled.items():
        groups["fitCompareLabelled:" + ("posApply" if lab["applyLevel"] else lab["polarity"])].add(i)
    return dict(groups)


# ------------------------------------------------------------------ report
def cmd_report(args) -> int:
    from calibration import fit_mapping_variants as fmv
    from calibration import fit_p3
    from match_engine import fit3
    out_dir = experiment_dir(args.out)
    rows = scored_rows()
    assessed, ctx, entries = assess_rows(rows)
    known = {c["id"] for c in fit3.closed_competencies("product")}
    unk = {row["jobId"]: fmv.unknown_core_units(entry["reply"], known, fit_p3.ad_text(row)[1]) for row, _, _, entry in assessed}
    t0 = fit_p3.thresholds()
    result: dict = {"at": datetime.now(timezone.utc).isoformat(), "rows": len(rows), "stamped": len(assessed), "storeEntries": len(entries),
                    "thresholds": {k: t0[k] for k in CUTS}, "variants": {k: v["note"] for k, v in fmv.VARIANTS.items()}}

    # parity: the recomputed baseline against the stamped fitCategory
    per_row: dict[str, dict] = {}
    mismatch = []
    for row, r, second, _ in assessed:
        cats = {v: fmv.categorize(r, second, v, t0, unk[row["jobId"]]) for v in fmv.VARIANTS}
        per_row[row["jobId"]] = {"stored": row.get("fitCategory"), **{v: c["category"] for v, c in cats.items()},
                                 "rule": {v: c["rule"] or c["reason"] for v, c in cats.items()}, "criteria": criteria(r)}
        if cats[fmv.BASELINE]["category"] != row.get("fitCategory"):
            mismatch.append(row["jobId"])
    result["parity"] = {"mismatch": len(mismatch), "ids": mismatch[:50]}
    base = {i: p[fmv.BASELINE] for i, p in per_row.items()}
    es = [i for i, c in base.items() if c in ("Excellent", "Strong")]
    result["blockedAmongES"] = sum(1 for row, *_ in assessed if row["jobId"] in set(es) and row.get("blockedFrom") is not None)

    # 1. distribution
    keys = ("role", "transfer", "interests", "level", "domain", "coreCount", "resolvedCore", "missingCore", "unclearCore", "coverageMout", "coverageMin", "anyContradicted")
    dist = {}
    for k in keys:
        overall = Counter(str(p["criteria"][k]) for p in per_row.values())
        by_cat = {c: dict(Counter(str(p["criteria"][k]) for i, p in per_row.items() if base[i] == c)) for c in CATS if any(base[i] == c for i in base)}
        dist[k] = {"overall": dict(overall), "topShare": share_top(overall), "nearConstant": share_top(overall) >= 0.9, "byBaseline": by_cat,
                   "insideES": dict(Counter(str(per_row[i]["criteria"][k]) for i in es))}
    # status totals over every anchored core unit
    units = Counter()
    for _, r, _, _ in assessed:
        units.update(u["status"] for u in r["C"].values() if u["mark"] == "core")
    dist["coreUnitStatuses"] = dict(units)
    result["distribution"] = dist

    # 3. variants: counts, movement, sensitivity
    result["counts"] = {v: dict(Counter(p[v] for p in per_row.values())) for v in fmv.VARIANTS}
    result["movement"] = {v: {f"{a}->{b}": n for (a, b), n in sorted(Counter((p[fmv.BASELINE], p[v]) for p in per_row.values()).items())}
                          for v in fmv.VARIANTS if v != fmv.BASELINE}
    result["rulesFired"] = {v: dict(Counter(p["rule"][v] for p in per_row.values())) for v in fmv.VARIANTS}
    sens = {}
    for v in fmv.VARIANTS:
        for cut in CUTS:
            for delta in (-0.1, 0.1):
                t = {**t0, cut: round(t0[cut] + delta, 4)}
                sens[f"{v} {cut}{delta:+.1f}"] = dict(Counter(fmv.categorize(r, second, v, t, unk[row["jobId"]])["category"]
                                                                   for row, r, second, _ in assessed))
    result["sensitivity"] = sens

    # control signals: where the owner's own ads land under each variant
    groups = controls()
    ctl = {}
    for g, ids in sorted(groups.items()):
        have = [i for i in ids if i in per_row]
        ctl[g] = {"n": len(ids), "withFitAnswer": len(have), **{v: dict(Counter(per_row[i][v] for i in have)) for v in fmv.VARIANTS},
                  "ids": sorted(have)}
    result["controls"] = ctl
    pos = set().union(*(groups.get(g, set()) for g in ("applied", "saved", "kept", "holdoutV2:apply", "fitCompareLabelled:posApply", "fitCompareLabelled:pos")))
    neg = set().union(*(groups.get(g, set()) for g in ("rejected", "holdoutV2:skip", "fitCompareLabelled:neg"))) - pos
    result["separation"] = {"posN": len(pos & set(per_row)), "negN": len(neg & set(per_row)),
                            **{k: {"pos": dict(Counter(str(per_row[i]["criteria"][k]) for i in pos if i in per_row)),
                                   "neg": dict(Counter(str(per_row[i]["criteria"][k]) for i in neg if i in per_row))}
                               for k in ("role", "transfer", "interests", "level", "domain", "coverageMout", "coverageMin", "resolvedCore", "missingCore")}}

    # Weak preconditions (why Weak is 0 under the baseline)
    pre = Counter()
    for _, r, second, _ in assessed:
        cov = fmv.coverage(r["C"], False)
        reliable = cov["core"] >= 1 and cov["resolved"] >= t0["reliableResolvedShare"] * cov["core"]
        pre["R=partial"] += r["R"] == "partial"
        pre["R=partial & reliable"] += r["R"] == "partial" and reliable
        pre["any contradicted core"] += cov["contradicted"] > 0
        pre["R=core & reliable & coverage<1/3 (W2)"] += r["R"] == "core" and reliable and cov["coverage"] is not None and cov["coverage"] < t0["weakCoverageCore"]
        pre["R=partial & reliable & coverage<0.5 (W1)"] += r["R"] == "partial" and reliable and cov["coverage"] is not None and cov["coverage"] < t0["weakCoveragePartial"]
        pre["T=none"] += r["T"] == "none"
        pre["D=different"] += r["D"] == "different"
        pre["T=none & D=different (W3)"] += r["T"] == "none" and r["D"] == "different"
        pre["I=conflicting (W5)"] += r["I"] == "conflicting"
        pre["any core missing"] += cov["missing"] > 0
    result["weakPreconditions"] = dict(pre)
    # Structural gates: contradicted needs a profile boundary line with stance "none"; D=different needs a COMPLETE candidate industry set.
    result["weakStructure"] = {"profileLinesStanceNone": sum(1 for s in ctx.block["stances"].values() if s == "none"),
                               "candidateIndustriesConfirmed": len(ctx.industries.confirmed), "candidateIndustriesComplete": ctx.industries.complete,
                               "rawTransferNone": sum(1 for e in entries.values() if ((e.get("reply") or {}).get("transfer") or {}).get("value") == "none"),
                               "rawInterestsConflicting": sum(1 for e in entries.values() if ((e.get("reply") or {}).get("interests") or {}).get("value") == "conflicting")}

    # Level counterfactual (evidence for the open level decision, not a proposal): rows the S rule keeps out of Strong, re-mapped with S set.
    pos_ids = set().union(*(groups.get(g, set()) for g in ("applied", "saved", "kept", "holdoutV2:apply", "fitCompareLabelled:posApply", "fitCompareLabelled:pos")))
    cf = {}
    for target in ("match", "above1"):
        moved_all, moved_pos = Counter(), Counter()
        for row, r, second, _ in assessed:
            if r["S"] not in ("above2", "below2"):
                continue
            cat = fmv.categorize({**r, "S": target}, second, fmv.BASELINE, t0)["category"]
            key = f"{r['S']} {base[row['jobId']]}->{cat}"
            moved_all[key] += 1
            if row["jobId"] in pos_ids:
                moved_pos[key] += 1
        cf[f"S set to {target}"] = {"all": dict(moved_all), "ownerPositives": dict(moved_pos)}
    result["levelCounterfactual"] = cf

    # 4b. cited competency ids outside the closed product list
    roles = {fit3.normalize(n) for n in fit3.load_roles()}
    cited_entries, unknown = 0, []
    for key, entry in entries.items():
        for item in (entry.get("reply") or {}).get("competencies") or []:
            if not isinstance(item, dict):
                continue
            cited_entries += 1
            cid = item.get("id")
            if cid not in known:
                unknown.append({"storeKey": key, "jobId": entry.get("jobId"), "id": cid if isinstance(cid, str) and len(cid) <= 60 else repr(type(cid)),
                                "isRoleName": isinstance(cid, str) and fit3.normalize(cid) in roles, "mark": item.get("mark"),
                                "status": item.get("status")})
    cited_rows = sum(len((e.get("reply") or {}).get("competencies") or []) for _, _, _, e in assessed)
    # Impact of the unknown-id step: each unknownCore variant against the same variant without it (the pair differs only in that step).
    pairs = {"p3-mout-unk-v1": fmv.BASELINE, "p3-min-relA-v2": "p3-min-relA-v1", "p3-min-relB-v2": "p3-min-relB-v1"}
    impact = []
    for job_id, units in sorted(unk.items()):
        if units:
            p = per_row[job_id]
            impact.append({"jobId": job_id, "unknownCoreUnits": len(units), "moved": {v: f"{p[w]}->{p[v]}" for v, w in pairs.items() if p[v] != p[w]}})
    result["unknownIds"] = {"citedEntriesInStore": cited_entries, "citedEntriesAcrossRows": cited_rows, "unknown": unknown, "impact": impact,
                            "rowsWithUnknownCoreUnit": len(impact), "rowsMoved": sum(1 for i in impact if i["moved"]),
                            "droppedUnknownIdCountedByAnchor": sum(r["dropped"]["unknownId"] for _, r, _, _ in assessed)}

    from calibration.fit_p3 import write_private_json
    write_private_json(out_dir / "report.json", result)
    write_private_json(out_dir / "per-row.json", per_row)
    printable = {k: v for k, v in result.items() if k != "controls"}
    printable["controls"] = {g: {k: v for k, v in c.items() if k != "ids"} for g, c in result["controls"].items()}
    print(json.dumps(printable, indent=1))
    print(f"written: {out_dir / 'report.json'}, {out_dir / 'per-row.json'}")
    return 0


# ------------------------------------------------------------------ 4a engine replay
def sha(path: Path) -> str | None:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16] if path.exists() else None


def answered(row: dict) -> bool:
    s = row.get("engineShadow")
    return isinstance(s, dict) and s.get("requirements") is not None and not s.get("error")


def cmd_engine(args) -> int:
    out_dir = experiment_dir(args.out)
    if os.environ.get("HOLOJOB_ENGINE_SHADOW") != "1":
        raise SystemExit("set HOLOJOB_ENGINE_SHADOW=1 for the replay (in this process only)")
    watched = [REAL_DATA / p for p in ("jobs/scored_jobs.json", "cache/engine.json", "cache/competency-evidence.json", "cache/fit3.json", "cache/fit-assessments.json")]
    before = {str(p): sha(p) for p in watched}
    # The engine's loaders resolve data/ from the code root (shadow.CACHE_PATH, confirmed facts, enrichment, remap); a worktree has no data/.
    # Import the production modules from the main checkout (/mnt/storage/apps/holojob, read-only) so they read the real files; nothing here writes.
    code = REAL_DATA.parent / "python"
    if any(m.split(".")[0] in ("match_engine", "run_scoring", "evidence_index", "confirmed_facts") for m in sys.modules):
        raise SystemExit("engine modules already imported from another root")
    for sub in ("cv_analysis", "llm", "job_scoring"):
        sys.path.insert(0, str(code / sub))
    sys.path.insert(0, str(code))
    import run_scoring
    from match_engine import shadow
    if not str(shadow.CACHE_PATH).startswith(str(REAL_DATA)):
        raise SystemExit(f"engine cache resolves outside the real data: {shadow.CACHE_PATH}")
    profile = load_json(REAL_DATA / "profile" / "candidate-profile.json")
    intelligence = load_json(REAL_DATA / "intelligence" / "candidate-intelligence.json")
    rows = scored_rows()
    stored = {r["jobId"] for r in rows if answered(r)}
    coverage = Counter((r.get("engineCoverage") or {}).get("status") for r in rows)
    engine = run_scoring._shadow_engine(profile, intelligence, False, None, None)
    if engine is None:
        raise SystemExit("no shadow engine (flag or profile missing)")
    stripped = [{k: v for k, v in r.items() if k != "engineShadow"} for r in rows]
    replay = engine.apply(stripped)  # judge=False: cached answers only; save() is never called
    replayed = {r["jobId"] for r in replay if answered(r)}
    after = {str(p): sha(p) for p in watched}

    by_posting = defaultdict(list)
    for v in engine._cache.values():
        if isinstance(v, dict) and v.get("postingId"):
            by_posting[v["postingId"]].append(v)
    row_ids = {r["jobId"] for r in rows}
    why = Counter()
    detail = {}
    parts = ("fingerprint", "evidenceVersion", "promptVersion", "keyVersion+requirements", "selectVersion")

    def split(key: str) -> dict:
        p = key.split(":")
        return dict(zip(parts, p + [""] * (len(parts) - len(p))))

    key_shapes = Counter(len(k.split(":")) for k in engine._cache)
    for r in rows:
        if r["jobId"] not in by_posting or r["jobId"] in replayed:
            continue
        posting = engine._posting(r)
        if r.get("isClosed"):
            reason = "closed"
        elif not posting["facts"].get("requirements"):
            reason = "no requirements now"
        else:
            now = split(engine._cache_key(posting))
            best = min((split(e.get("cacheKey") or k) for k, e in engine._cache.items() if isinstance(e, dict) and e.get("postingId") == r["jobId"]),
                       key=lambda old: sum(old[p] != now[p] for p in parts))
            reason = "key differs in: " + "+".join(p for p in parts if best[p] != now[p])
        why[reason] += 1
        detail[r["jobId"]] = reason
    result = {"rows": len(rows), "storedAnswered": len(stored), "storedCoverage": dict(coverage), "replayAnswered": len(replayed),
              "restoredByReplay": sorted(replayed - stored), "lostInReplay": sorted(stored - replayed),
              "engineCacheEntries": len(engine._cache), "postingsWithCachedAnswer": len(by_posting),
              "postingsNotInRows": len(set(by_posting) - row_ids),
              "rowsWithCachedAnswerNotAnswered": dict(why), "rowsWithCachedAnswerNotAnsweredIds": detail,
              "cacheKeyShapes": {f"{n} parts": c for n, c in sorted(key_shapes.items())}, "currentSelectMode": engine.select,
              "engineCounts": engine.counts, "dataUnchanged": before == after}
    from calibration.fit_p3 import write_private_json
    write_private_json(out_dir / "engine-replay.json", result)
    print(json.dumps({k: v for k, v in result.items() if k != "rowsWithCachedAnswerNotAnsweredIds"}, indent=1))
    return 0 if before == after else 2


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("report", "engine"):
        s = sub.add_parser(name)
        s.add_argument("--out", type=Path, required=True)
    args = p.parse_args(argv)
    return {"report": cmd_report, "engine": cmd_engine}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
