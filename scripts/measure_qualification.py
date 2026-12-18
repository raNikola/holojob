#!/usr/bin/env python3
"""Acceptance of qualification (match percentage and bands, owner spec 2026-12-08 second round), pre-registered in
~/holojob-eval/qualification/PREREG-v2.md and PREREG-v3.md. The labels were seen by an earlier round: this is a consistency check, not a blind test.

EVALUATION ONLY: facts and answers go to data/analytics/experiments/qualification/ (600); no production store, list or setting is written. Prints
counts, ids, public titles and numbers; never ad text, profile text or reply text.

    .venv/bin/python scripts/measure_qualification.py estimate --set labels|top|smoke        # no call
    .venv/bin/python scripts/measure_qualification.py run --set ... --max-usd N --confirm    # PAID, under the AI gate and this cap
    .venv/bin/python scripts/measure_qualification.py report                                 # no call: the pre-registered measures

Sets: labels = the 64 frozen benchmark labels; top = the 100 highest job-ops scores of the open, not Blocked ads at or above Settings minFitScore;
smoke = 3 UNLABELLED ads, for the reply's shape and size only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import measure_fit_b as mfb  # noqa: E402  (sets sys.path and the real config / ai / secrets dirs)

import enrich_jobs  # noqa: E402
import job_history  # noqa: E402
import qualification as q  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

OUT = mfb.REAL_DATA / "analytics" / "experiments" / "qualification"
FREEZE = ROOT / "python" / "calibration" / "bench_fit" / "freeze.json"
TOP_N = 100
READ_BASELINE_USD = 0.00175  # the owner's figure for one reading today
PLAN_READ_USD = 0.0017  # ledger mean of the reading is $0.0016
PLAN_QUALIFY_OUT = 2800  # output tokens planned per qualification until this prompt version's calls are measured
REFERENCE = {"Peaksel project manager": "b5744c9cdc6a5fa7", "Fundraise Up (Russian) A": "f52481be7b70cefe", "Fundraise Up (Russian) B": "99fd8a41ce4cfa46",
             "Senior PM, trading platform": "c4c669a326eb6c29", "Mobile games PM": "6cc003a31116d374", "AdTech head of product": "ca45c5eec4a989cf"}


def results() -> dict:
    path = OUT / "results.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"facts": {}, "answers": {}, "refused": [], "failed": {}}


def save(doc: dict) -> None:
    from atomic_write import make_private_dirs, write_private_text
    make_private_dirs(OUT)
    write_private_text(OUT / "results.json", json.dumps(doc, ensure_ascii=False))


def inputs():
    import profile_enrichment
    profile, intelligence, identity = mfb.load_inputs()
    block = q.profile_block(profile, intelligence, identity, profile_enrichment.load(mfb.REAL_DATA / "profile-enrichment.json"))
    return profile, intelligence, block


def labels() -> dict[str, str]:
    return json.loads(FREEZE.read_text(encoding="utf-8"))["ads"]


def ids_of(name: str) -> list[str]:
    if name == "labels":
        return sorted(labels())
    rows = read_store(mfb.SCORED)["jobs"]
    import ai_gate
    line = ai_gate.min_fit_score()
    ranked = sorted((r for r in rows if isinstance(r.get("jobopsScore"), int) and r["jobopsScore"] >= line and not r.get("isClosed") and not r.get("blockedBy")),
                    key=lambda r: (-r["jobopsScore"], str(r.get("jobId"))))
    if name == "top":
        return [r["jobId"] for r in ranked[:TOP_N]]
    held = set(labels()) | {r["jobId"] for r in ranked[:TOP_N]}
    return [r["jobId"] for r in ranked[TOP_N:] if r.get("llmFacts") and r["jobId"] not in held and q.musts(r)][:3]


def load_rows(ids: list[str]) -> dict[str, dict]:
    """The ads with the facts the app already holds (row or ledger, only for the text as it is now)."""
    import pasted_descriptions
    rows = mfb.load_ads(ids)
    jobs_file = mfb.REAL_DATA / "jobs" / "discovered_jobs.json"
    ledger = job_history.load(job_history.ledger_path(jobs_file), read_only=True)
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(jobs_file))
    done = results()["facts"]
    out = {}
    for i, row in rows.items():
        row = pasted_descriptions.effective(dict(row), overlay)
        fingerprint = enrich_jobs.job_fingerprint(row)
        facts = row.get("llmFacts") if (row.get("llmFacts") or {}).get("_fingerprint") == fingerprint else None
        facts = facts or job_history.facts_for(ledger, row) or done.get(i)
        row.pop("llmFacts", None)
        if facts:
            row["llmFacts"] = facts
        out[i] = row
    return out


def scored(row: dict, intelligence: dict) -> dict:
    from scorer import score_job
    return score_job(row, intelligence)


def target() -> tuple[str, str, str | None]:
    from llm_client import call_target
    return call_target(None, None)


def estimate(ids: list[str], quiet: bool = False) -> float:
    import ai_gate
    from llm_client import service_tier_for
    profile, intelligence, block = inputs()
    rows = load_rows(ids)
    provider, model, base_url = target()
    key = f"{provider}/{model}"
    held = q.Answers(results()["answers"], block["sha256"], key)
    prices = {f: ai_gate.classify(provider, model, base_url, tier=service_tier_for(provider, ai_gate.feature_service_tier(f)))
              for f in ("enrichment", q.FEATURE)}
    measured = v2_costs(ledger_costs())
    reads = calls = blocked = no_musts = 0
    usd = 0.0
    sizes = []
    for i, row in rows.items():
        if not (row.get("description") or "").strip():
            continue
        if not row.get("llmFacts"):
            reads += 1
            calls += 1  # a qualification is planned for every ad still to be read
            usd += PLAN_READ_USD
            sizes.append(len(q.build_prompt(block, {"llmFacts": {"requirements": []}, "title": row.get("title")})) + 4000)
            continue
        s = scored(row, intelligence)
        if q.blocked(s):
            blocked += 1
        elif not q.musts(s):
            no_musts += 1
        elif held.find(s)[0] is None:
            calls += 1
            sizes.append(len(q.build_prompt(block, s)))
    price = prices[q.FEATURE]
    out_tokens = max(m["out"] for m in measured) if measured else PLAN_QUALIFY_OUT
    usd += sum((n / 3.5 * price["inputPerMTok"] + out_tokens * price["outputPerMTok"]) / 1e6 for n in sizes)
    if not quiet:
        print(f"model {key}, price per MTok in/out {price['inputPerMTok']}/{price['outputPerMTok']}")
        print(f"ads {len(ids)} (found {len(rows)}): to read first {reads}, qualification calls at most {calls}, Blocked without a call {blocked}, no mandatory requirement {no_musts}")
        print(f"profile record: {len(block['ids'])} lines, {len(block['text'])} characters, {len(block['noneIds'])} 'no experience' lines")
        print(f"planned output tokens per qualification {out_tokens} ({'measured max' if measured else 'assumed'})")
        print(f"ESTIMATE ${usd:.4f}; cap (+20%) ${usd * 1.2:.4f}")
    return usd


def ledger_costs() -> dict[str, list[dict]]:
    """{feature: [{job, cost, out}]} of the answered calls this script's features made on ads (all time for qualification, which is new)."""
    import ai_gate
    rows = ai_gate.read_ledger()
    calls = {r["id"]: r for r in rows if r.get("type") == "call" and r.get("decision") == "allowed" and r.get("feature") in ("enrichment", q.FEATURE)}
    out: dict[str, list[dict]] = {}
    for r in rows:
        if r.get("type") == "result" and r.get("id") in calls and r.get("cost"):
            c = calls[r["id"]]
            out.setdefault(c["feature"], []).append({"job": c.get("jobId"), "cost": float(r["cost"]), "out": int(r.get("outputTokens") or 0), "ts": r.get("ts")})
    return out


def v2_costs(costs: dict) -> list[dict]:
    """The qualification calls of this prompt version: those since its first stored answer."""
    since = min((str(a.get("at")) for a in results()["answers"].values() if q.compatible(a)), default=None)
    return [c for c in costs.get(q.FEATURE, []) if since and str(c["ts"])[:19] >= since[:19]]


def run(ids: list[str], max_usd: float) -> int:
    import ai_gate
    import competency_mapping
    from llm_client import GuardrailRefused, LlmRefused, LlmUnavailable
    os.environ[ai_gate.TRIGGER_ENV] = ai_gate.MANUAL
    profile, intelligence, block = inputs()
    rows = load_rows(ids)
    provider, model, _ = target()
    key = f"{provider}/{model}"
    mapper = competency_mapping.load_mapper(intelligence.get("roleFamily"))
    guard = enrich_jobs.make_guard(max_usd, None, None)
    doc, lock, stop = results(), threading.Lock(), threading.Event()
    held = q.Answers(doc["answers"], block["sha256"], key)

    def one(item):
        job_id, row = item
        if stop.is_set() or not (row.get("description") or "").strip():
            return
        try:
            if not row.get("llmFacts"):
                sent = row
                if row.get("manualEntry") or job_id.startswith("manual-"):  # as enrich_jobs does for hand-entered text
                    from calibration.prelabel import owner_in_text
                    from redact import mask_ad_contacts
                    if owner_in_text("\n".join(str(row.get(f) or "") for f in ("title", "company", "location", "description")), profile):
                        with lock:
                            doc["refused"] = sorted({*doc["refused"], job_id})
                            save(doc)
                        return
                    sent = {**row, "description": mask_ad_contacts(row.get("description") or "")[0]}
                row["llmFacts"] = {**enrich_jobs.extract(sent, None, None, mapper=mapper, guard=guard), "_fingerprint": enrich_jobs.job_fingerprint(row)}
                with lock:
                    doc["facts"][job_id] = row["llmFacts"]
                    save(doc)
            s = scored(row, intelligence)
            if not q.needs_call(s) or held.find(s)[0] is not None:
                return
            prompt = q.build_prompt(block, s)
            if q.refused_for_privacy(prompt, s, profile):
                with lock:
                    doc["refused"] = sorted({*doc["refused"], job_id})
                    save(doc)
                return
            worst = guard.reserve(prompt)
            try:
                answers = q.ask(prompt, job_id)
            finally:
                guard.release(worst)
            entry_key, entry = q.entry_for(block, s, answers, key)
            with lock:
                doc["answers"][entry_key] = entry
                save(doc)
        except GuardrailRefused as exc:
            stop.set()
            print(f"stopped: {exc.reason}", file=sys.stderr)
        except (LlmUnavailable, LlmRefused) as exc:
            with lock:
                doc["failed"][job_id] = type(exc).__name__
                save(doc)

    with ThreadPoolExecutor(max_workers=4 if max_usd >= 0.05 else 1) as pool:
        list(pool.map(one, rows.items()))
    print(f"spent ${guard.spent():.4f} of the ${max_usd:.4f} cap; stored: {len(doc['facts'])} reads, {len(doc['answers'])} answers; "
          f"refused for privacy {len(doc['refused'])}, failed {len(doc['failed'])}")
    return 1 if stop.is_set() else 0


def verdicts(ids: list[str]) -> dict[str, dict]:
    profile, intelligence, block = inputs()
    provider, model, _ = target()
    held = q.Answers(results()["answers"], block["sha256"], f"{provider}/{model}")
    out = {}
    for i, row in load_rows(ids).items():
        s = scored(row, intelligence)
        entry, _ = held.find(s)
        d = q.decide(s, entry)
        out[i] = {"title": str(row.get("title") or "")[:70], "blocked": [b.get("kind") for b in s.get("blockedBy") or []], "result": d,
                  "band": q.band(d), "counts": q.measure([{**m} for m in (d or {}).get("marks", [])])["counts"]}
    return out


def histogram(values: list[int]) -> str:
    edges = ((0, 25), (25, 50), (50, 65), (65, 80), (80, 90), (90, 101))
    return " ".join(f"{a}-{b - 1 if b < 101 else 100}:{sum(a <= v < b for v in values)}" for a, b in edges)


def describe(v: dict) -> str:
    d = v["result"]
    if not d:
        return "not qualified"
    c = v["counts"]
    return (f"{v['band']} {d['percent']}% coverage {d['coverage']}% met/partial/gap/unknown {c['met']}/{c['partial']}/{c['gap']}/{c['unknown']}"
            f"{' ' + str(d['why']) if d['why'] else ''}{' ' + str(v['blocked']) if v['blocked'] else ''}")


def report() -> int:
    from collections import Counter
    from statistics import median
    lab = labels()
    got, top = verdicts(sorted(lab)), verdicts(ids_of("top"))
    missing = [i for i in lab if i not in got or got[i]["result"] is None]
    pos = {i: v for i, v in got.items() if lab[i] == "pos"}
    neg = {i: v for i, v in got.items() if lab[i] == "neg"}
    print("The benchmark is not blind: these labels and ads were seen by the first round.")
    print(f"labels {len(lab)}: positives {sum(v == 'pos' for v in lab.values())}, negatives {sum(v == 'neg' for v in lab.values())}; not qualified {len(missing)} {missing}")
    for name, group in (("positives", pos), ("negatives", neg), (f"top {len(top)}", top)):
        done = [v for v in group.values() if v["result"] and v["band"] != "blocked"]
        percents = [v["result"]["percent"] for v in done if v["result"]["percent"] is not None]
        coverage = [v["result"]["coverage"] for v in done if v["result"]["coverage"] is not None]
        print(f"{name}: {dict(Counter(v['band'] for v in group.values()))}")
        print(f"  percentage {histogram(percents)}")
        print(f"  coverage   {histogram(coverage)}")
        print(f"  checkable requirements per ad: median {median(sum(v['counts'].values()) for v in done)}; unknown median {median(v['counts']['unknown'] for v in done)}; "
              f"ads with a gap {sum(v['counts']['gap'] > 0 for v in done)}")
        unclear = [v for v in done if v["band"] == "unclear"]
        print(f"  Unclear {len(unclear)} of {len(group)} = {len(unclear) / len(group):.0%}; causes {dict(Counter(w for v in unclear for w in v['result']['why']))}")
    neg_high = sorted(i for i, v in neg.items() if v["band"] == "high")
    open_pos = {i: v for i, v in pos.items() if v["band"] != "blocked"}
    main_up = [i for i, v in open_pos.items() if v["band"] in ("high", "main")]
    unclear = [i for i, v in open_pos.items() if v["band"] == "unclear"]
    share = (len(main_up) + len(unclear)) / len(open_pos) if open_pos else 0.0
    print(f"CRITERION 1 negatives at 90%+: {len(neg_high)} of {len(neg)} (at most 4): {'PASS' if len(neg_high) <= 4 else 'FAIL'}")
    print(f"CRITERION 2 positives not Blocked at 65%+ or Unclear: {len(main_up)} at 65%+ and {len(unclear)} Unclear of {len(open_pos)} = {share:.0%} "
          f"(at least 90%): {'PASS' if share >= 0.9 else 'FAIL'}")
    print(f"positives at 90%+: {sum(v['band'] == 'high' for v in pos.values())} of {len(pos)}")
    print("Blocked positives: " + "; ".join(f"{i} {v['blocked']} {v['title']}" for i, v in pos.items() if v["band"] == "blocked"))
    for i, v in sorted(pos.items()):
        if v["band"] != "blocked":
            print(f"  pos {i} {describe(v)} | {v['title']}")
    for i in neg_high:
        print(f"  neg 90+ {i} {describe(neg[i])} | {neg[i]['title']}")
    print("sensitivity to the coverage threshold (frozen: 50):")
    frozen = q.MIN_COVERAGE
    for threshold in (0, 40, 50, 60, 70):
        q.MIN_COVERAGE = threshold
        g, t = verdicts(sorted(lab)), verdicts(ids_of("top"))
        op = [v for i, v in g.items() if lab[i] == "pos" and v["band"] != "blocked"]
        print(f"  >={threshold}: neg 90+ {sum(lab[i] == 'neg' and v['band'] == 'high' for i, v in g.items())}; pos 65+ {sum(v['band'] in ('high', 'main') for v in op)}, "
              f"pos Unclear {sum(v['band'] == 'unclear' for v in op)}; top {dict(Counter(v['band'] for v in t.values()))}")
    q.MIN_COVERAGE = frozen
    print("reference cases:")
    ref = verdicts(list(REFERENCE.values()))
    for name, i in REFERENCE.items():
        print(f"  {name} {i}: {describe(ref[i]) if i in ref else 'not found'}")

    costs = ledger_costs()
    ours = v2_costs(costs)
    mean_q = sum(c["cost"] for c in ours) / len(ours) if ours else 0.0
    read_ids = set(results()["facts"])
    first = min((c["ts"] for c in costs.get(q.FEATURE, [])), default="")  # the evaluation's own reads: an ad may have older reading rows
    reads = [c for c in costs.get("enrichment", []) if c["job"] in read_ids and c["ts"] >= first]
    mean_r = sum(c["cost"] for c in reads) / len(reads) if reads else 0.0
    after = (mean_r or READ_BASELINE_USD) + mean_q
    print(f"cost per ad: reading ${mean_r:.5f} ({len(reads)} calls), qualification ${mean_q:.5f} ({len(ours)} calls); before ${READ_BASELINE_USD}, "
          f"after ${after:.5f} = {after / READ_BASELINE_USD:.2f}x (stop above 3x); this pass ${sum(c['cost'] for c in ours):.4f}")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=("estimate", "run", "report"))
    ap.add_argument("--set", dest="name", choices=("labels", "top", "smoke"), default="labels")
    ap.add_argument("--max-usd", type=float, default=None)
    ap.add_argument("--confirm", action="store_true")
    args = ap.parse_args(argv)
    if args.command == "report":
        return report()
    ids = ids_of(args.name)
    if args.command == "estimate":
        estimate(ids)
        return 0
    if not (args.confirm and args.max_usd):
        raise SystemExit("a paid run needs --confirm and --max-usd")
    return run(ids, args.max_usd)


if __name__ == "__main__":
    raise SystemExit(main())
