#!/usr/bin/env python3
"""Isolated JobOps score of the ATS pilot's relevant ads (owner approved 2026-12-14). A MEASUREMENT: no source is enabled, nothing is written under data/.

  prepare  re-read the pilot's boards (the pilot's own requests: one GET per board, the same URLs, a polite delay), rebuild the pilot's "new, passes the filters, looks
           relevant by title" set, drop what is already in the ledger (job id, URL, or the same company key and title), and write the rest as a scored-list file
           with the ad text into a scratch directory, plus `meta.json` (group, platform, slug, company per id). No model call.
  score    the existing JobOps mechanism (`python/job_scoring/jobops_fit.py`, same prompt, same configuration) over that scratch list. The answer store, its journal, the AI
           gate's usage ledger (a COPY of the real one, so the owner's daily and monthly limits still count), the settings (a copy) and the pipeline lock all live in the scratch
           directory; no run record is written. Without `--confirm` it only estimates. `--max-usd` and `--max-ads` are required.
  report   the distribution and the comparison with the weakest ad of the Recommended window, from the scratch store and the read-only list measurement.

    .venv/bin/python scripts/ats_pilot_jobops.py prepare --inventory INV.json --active ACTIVE.json --dir SCRATCH
    .venv/bin/python scripts/ats_pilot_jobops.py score --dir SCRATCH --max-usd 0.05 --max-ads 32 [--confirm]
    .venv/bin/python scripts/ats_pilot_jobops.py report --dir SCRATCH --active-json ACTIVE_DETAIL.json --list-json LIST.json

Follow-up on the five ads above the weakest window ad (owner approved 2026-12-14), the free steps first, then the paid ones:

  verify   (free) one request per board (the same public endpoint as the pilot, stop on 429): are the ads still on it, are the Fin ads different positions (title, place, posting
           and requisition id, text), and the pipeline's own free blocking gates (`scorer.score_job`: work authorization, language, place) for each ad in isolation. Writes
           `ads.json` (the ads that still stand) into the scratch directory.
  match    reading and matching of the ads that survive, through the pipeline's own functions in the scratch directory (see `match_cmd`); estimate first, hard cap.

    .venv/bin/python scripts/ats_pilot_jobops.py verify --dir SCRATCH --ids ID[,ID...] --boards greenhouse/intercom,ashby/n8n
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

CODE = Path(__file__).resolve().parents[1]
DATA = Path("/mnt/storage/apps/holojob/data")
for sub in ("python", "python/job_scoring", "python/llm", "python/job_discovery", "python/job_discovery/providers", "scripts"):
    sys.path.insert(0, str(CODE / sub))
sys.dont_write_bytecode = True


def _pilot():
    spec = importlib.util.spec_from_file_location("pilot_ats_boards", CODE / "scripts" / "pilot_ats_boards.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["pilot_ats_boards"] = module
    spec.loader.exec_module(module)
    return module


def _outside_data(path: Path) -> Path:
    path = path.resolve()
    if path == DATA or DATA in path.parents:
        raise SystemExit("the scratch directory must not be under data/")
    return path


def prepare(args) -> int:
    p = _pilot()
    scratch = _outside_data(args.dir)
    scratch.mkdir(parents=True, exist_ok=True)
    from discovery_common import load_intelligence, resolve_search_config
    from providers import role_filter
    from providers.base_provider import split_by_filter

    inventory = json.loads(args.inventory.read_text(encoding="utf-8"))
    boards, _ = p.select_boards(inventory)
    config = resolve_search_config(load_intelligence(DATA / "intelligence" / "candidate-intelligence.json"), country=None, locations=None)
    ledger = _ledger(DATA / "jobs" / "job_history.json")["jobs"]
    ids, urls, copies = p.ledger_index(ledger)
    rows, meta, dropped, relevant_total = [], {}, Counter(), 0
    for n, b in enumerate(boards[: args.max_requests]):
        if n:
            time.sleep(args.delay)
        postings, status, error = p.fetch(b["platform"], b["slug"])
        if postings is None:
            print(f"{b['platform']}/{b['slug']}: not read ({error})")
            continue
        jobs = p.normalize(b["platform"], b["slug"], b["company"], postings)
        distinct = {j["jobId"]: j for j in jobs}
        new = {i: j for i, j in distinct.items() if i not in ids and (j.get("jobUrl") or "").strip().rstrip("/").lower() not in urls}
        kept, _ = split_by_filter(list(new.values()), config["search_terms"], config["locations"], config["remote_filters"], config["country"])
        relevant = [j for j in kept if role_filter.role_tier(j["title"])[0] in (role_filter.TARGET, role_filter.NEAR)]
        company = p.company_key.key_of({"company": b["company"], "companyKey": b["companyKey"]})
        for j in relevant:
            relevant_total += 1
            if (company, re.sub(r"[^a-z0-9]", "", j["title"].lower())) in copies:
                dropped["same company and title as a ledger ad"] += 1
                continue
            if not (j.get("description") or "").strip():
                dropped["no ad text"] += 1
                continue
            rows.append(j)
            meta[str(j["jobId"])] = {"group": b["group"], "platform": b["platform"], "slug": b["slug"], "company": b["company"]}
    # one copy of a posting across boards (same company and title) is scored once
    seen, unique = set(), []
    for j in rows:
        k = (meta[str(j["jobId"])]["company"], re.sub(r"[^a-z0-9]", "", j["title"].lower()))
        if k in seen:
            dropped["same company and title twice in the set"] += 1
            continue
        seen.add(k)
        unique.append(j)
    (scratch / "scored.json").write_text(json.dumps({"meta": {"scratch": True}, "jobs": unique}, ensure_ascii=False), encoding="utf-8")
    (scratch / "discovered_jobs.json").write_text(json.dumps({"jobs": []}), encoding="utf-8")
    (scratch / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"boardsRead": min(len(boards), args.max_requests), "relevantFound": relevant_total, "dropped": dict(dropped), "toScore": len(unique)}, indent=1))
    return 0


def _scratch_ledger(root: Path) -> None:
    """A copy of the owner's ledger in the scratch folder's own database (made once), so the gate's limits count the real usage and nothing is written back."""
    python_dir = str(Path(__file__).resolve().parents[1] / "python")
    if python_dir not in sys.path:
        sys.path.insert(0, python_dir)
    from storage import cutover, ledger_repo, storage_config

    file = root / storage_config.RETIRED["ai_ledger"]
    copied = [] if file.exists() else ledger_repo.lines(DATA)
    if copied:
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text("\n".join(copied) + "\n", encoding="utf-8")
        cutover.cutover(root, "ai_ledger")


def score(args) -> int:
    scratch = _outside_data(args.dir)
    ai = scratch / "ai"
    ai.mkdir(parents=True, exist_ok=True)
    if (DATA / "ai" / "settings.json").exists() and not (ai / "settings.json").exists():  # copies: the gate's limits count the owner's real usage, and nothing is written back
        shutil.copyfile(DATA / "ai" / "settings.json", ai / "settings.json")
    os.environ["HOLOJOB_AI_DIR"] = str(ai)
    os.environ["HOLOJOB_PIPELINE_LOCK"] = str(scratch / ".pipeline.lock")
    _scratch_ledger(scratch)
    os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(DATA / "config"))  # the AI selection (read only)
    os.environ.setdefault("HOLOJOB_SECRETS_DIR", str(DATA / "secrets"))  # the provider's key, read by the gate; never printed
    import jobops_fit

    jobops_fit.WRITE_RECORD = False  # no run record (it would be written under data/)
    argv = ["--scored", str(scratch / "scored.json"), "--store", str(scratch / "jobops-fit.json"), "--ledger-jobs", str(scratch / "discovered_jobs.json"),
            "--profile", str(DATA / "profile" / "candidate-profile.json"), "--intelligence", str(DATA / "intelligence" / "candidate-intelligence.json"),
            "--max-usd", str(args.max_usd), "--max-ads", str(args.max_ads), "--workers", "2"]
    if args.confirm:
        argv.append("--confirm")
    return jobops_fit.main(argv)


def report(args) -> int:
    import jobops_fit

    scratch = _outside_data(args.dir)
    meta = json.loads((scratch / "meta.json").read_text(encoding="utf-8"))
    rows = {str(r["jobId"]): r for r in jobops_fit.scored_rows(scratch / "scored.json")}
    store = jobops_fit.read_store(scratch / "jobops-fit.json")
    answers = {str(e.get("jobId")): e for e in store.values() if isinstance(e, dict)}
    # the weakest ad of the current Recommended window: read-only, from the stored answers stamped on the real scored list
    detail = {str(x["id"]): x for x in json.loads(args.active_json.read_text(encoding="utf-8"))}
    recommended = [str(i) for i in json.loads(args.list_json.read_text(encoding="utf-8"))["recommended"]]
    window = [i for i in recommended if not detail.get(i, {}).get("ownerProtected") and not detail.get(i, {}).get("protectedAd")]
    argsns = argparse.Namespace(profile=DATA / "profile" / "candidate-profile.json", intelligence=DATA / "intelligence" / "candidate-intelligence.json", store=DATA / "cache" / "jobops-fit.json", scored=DATA / "jobs" / "scored_jobs.json")
    ctx, _profile, _selection = jobops_fit._context(argsns)
    real = jobops_fit.scored_rows(argsns.scored)
    jobops_fit.stamp(real, ctx, jobops_fit.read_store(argsns.store))
    scores = {str(r["jobId"]): r.get("jobopsScore") for r in real}
    weakest = min(s for i in window if isinstance((s := scores.get(i)), int))
    scored = {i: answers[i]["score"] for i in rows if i in answers}
    bands = Counter("90-100" if s >= 90 else "80-89" if s >= 80 else "70-79" if s >= 70 else "below 70" for s in scored.values())
    print(f"ads scored {len(scored)} of {len(rows)} prepared; window ads {len(window)}; the weakest window ad's JobOps score: {weakest}")
    print("distribution:", {k: bands.get(k, 0) for k in ("90-100", "80-89", "70-79", "below 70")})
    above = {i: s for i, s in scored.items() if s > weakest}
    print(f"above the weakest window ad ({weakest}): {len(above)}; at or above it: {sum(1 for s in scored.values() if s >= weakest)}; at or above Settings minFitScore 70: {sum(1 for s in scored.values() if s >= 70)}")
    for label, key in (("company", lambda i: meta[i]["company"]), ("provider", lambda i: meta[i]["platform"]), ("group", lambda i: meta[i]["group"])):
        table = defaultdict(list)
        for i, s in scored.items():
            table[key(i)].append(s)
        print(f"by {label}:")
        for k, v in sorted(table.items(), key=lambda kv: -len(kv[1])):
            print(f"  {k}: {len(v)} scored, {sum(1 for s in v if s > weakest)} above {weakest}, max {max(v)}")
    print("above the weakest, id | score | company | title:")
    for i, s in sorted(above.items(), key=lambda kv: -kv[1]):
        print(f"  {i} | {s} | {meta[i]['company']} | {rows[i]['title']}")
    return 0


def verify(args) -> int:
    """Free steps 1 to 3 of the follow-up: duplicates among the Fin ads, still live, the free blocking gates. One request per board, no model call."""
    import difflib
    import hashlib

    p = _pilot()
    scratch = _outside_data(args.dir)
    scratch.mkdir(parents=True, exist_ok=True)
    want = [i for i in args.ids.split(",") if i]
    found, raw_by_id, board_of, status = {}, {}, {}, {}
    for n, spec in enumerate(args.boards.split(",")):
        platform, slug = spec.split("/")
        if n:
            time.sleep(args.delay)
        postings, code, error = p.fetch(platform, slug)
        status[spec] = {"http": code, "error": error, "postings": None if postings is None else len(postings)}
        if code == 429:
            print(f"{spec}: HTTP 429, stopped")
            break
        if postings is None:
            continue
        jobs = p.normalize(platform, slug, slug, postings)
        by_raw = {str(r.get("id") or r.get("jobId") or r.get("gh_id") or ""): r for r in postings}
        for j in jobs:
            if str(j["jobId"]) in want:
                found[str(j["jobId"])] = j
                board_of[str(j["jobId"])] = spec
                raw_by_id[str(j["jobId"])] = next((r for r in postings if str(r.get("id")) in str(j.get("jobUrl", "")) or str(r.get("id")) == str(j["jobId"]) or str(j["jobId"]).endswith(str(r.get("id")))), None) or by_raw.get(str(j["jobId"]))
    print("requests:", json.dumps(status))
    for i in want:
        j = found.get(i)
        print(f"{i}: " + (f"LIVE on {board_of[i]} | {j['company']} | {j['title']} | {j.get('location')} | {j.get('jobUrl')}" if j else "NOT on the board's current list (closed or removed)"))
    # 1. duplicates among ads of one company and title
    print("\n-- same-position check (public fields only) --")
    for i in want:
        j = found.get(i)
        if not j:
            continue
        r = raw_by_id.get(i) or {}
        text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", j.get("description") or "")).strip()
        print(f"{i}: id-fields { {k: r.get(k) for k in ('id', 'internal_job_id', 'requisition_id', 'updated_at', 'first_published', 'location') if k in r} } descLen {len(text)} sha {hashlib.sha256(text.encode()).hexdigest()[:12]}")
    texts = {i: re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", found[i].get("description") or "")).strip() for i in found}
    ids = list(texts)
    for a in range(len(ids)):
        for b in range(a + 1, len(ids)):
            sm = difflib.SequenceMatcher(None, texts[ids[a]], texts[ids[b]], autojunk=False)
            ops = [o for o in sm.get_opcodes() if o[0] != "equal"]
            print(f"text {ids[a]} vs {ids[b]}: similarity {sm.ratio():.3f}, {len(ops)} differing spans; first: " + " | ".join(f"[{texts[ids[a]][o[1]:o[2]][:80]}] -> [{texts[ids[b]][o[3]:o[4]][:80]}]" for o in ops[:3]))
    # 3. the pipeline's free blocking gates, each ad alone (score_job: work authorization, language, place; no model call)
    os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(DATA / "config"))
    from scorer import score_job

    intelligence = json.loads((DATA / "intelligence" / "candidate-intelligence.json").read_text(encoding="utf-8"))
    print("\n-- the free blocking gates (scorer.score_job, ad alone) --")
    for i in want:
        j = found.get(i)
        if not j:
            continue
        r = score_job(dict(j), intelligence)
        print(f"{i}: blockedBy={[b.get('text') for b in r['blockedBy']]} eligibility={(r.get('eligibility') or {}).get('label')} language={r['languageState'].get('blocking')}/{[u.get('language') for u in r['languageState'].get('unconfirmed', [])]} "
              f"locationState={r['locationState']} authorization={(r.get('workAuthorization') or {}).get('status')} apply={r['applyRecommendation']} fit={r['matchScore']} readStatus={r['readStatus']}")
    (scratch / "ads.json").write_text(json.dumps({"meta": {"scratch": True}, "jobs": list(found.values())}, ensure_ascii=False), encoding="utf-8")
    return 0


def match_cmd(args) -> int:
    """Reading and matching of the surviving ads, through the pipeline's own step (`enrich_jobs.py --rescrape --qualify`, the rank-walk flags Re-scrape passes) over a SCRATCH
    data tree: the ads, copies of the profile, the intelligence, the frames and the alias tables (the prompt sees what the real run would), its own matching store and journals, a COPY of
    the AI settings and usage ledger (the owner's limits still count; nothing is written back), the scratch pipeline lock. The few module paths that are fixed to data/ (frames,
    aliases, pasted texts) are pointed at the scratch tree before the step runs. No run record, no ledger row under data/, no source. Without `--confirm` it sends nothing: the step's
    own --dry-run estimate. `--max-usd` is the hard cap."""
    scratch = _outside_data(args.dir)
    tree = scratch / "data"
    for sub in ("jobs", "cache", "profile", "intelligence", "ai"):
        (tree / sub).mkdir(parents=True, exist_ok=True)
    ads = json.loads((scratch / "ads.json").read_text(encoding="utf-8"))["jobs"]
    want = [i for i in args.ids.split(",") if i]
    rows = [j for j in ads if str(j["jobId"]) in want]
    (tree / "jobs" / "discovered_jobs.json").write_text(json.dumps({"jobs": rows}, ensure_ascii=False), encoding="utf-8")
    scored_store.write(tree / "jobs" / "scored_jobs.json", {"meta": {"scratch": True}, "jobs": []})  # the scratch tree's own database
    (scratch / "ids.json").write_text(json.dumps(want), encoding="utf-8")
    copies = {"profile/candidate-profile.json": "profile/candidate-profile.json", "intelligence/candidate-intelligence.json": "intelligence/candidate-intelligence.json",
              "profile-enrichment.json": "profile-enrichment.json", "cache/requirement-frames.json": "cache/requirement-frames.json",
              "competency-aliases.json": "competency-aliases.json", "requirement-remap.json": "requirement-remap.json"}
    for src, dst in copies.items():
        if (DATA / src).exists() and not (tree / dst).exists():
            shutil.copyfile(DATA / src, tree / dst)
            os.chmod(tree / dst, 0o600)
    if (DATA / "ai" / "settings.json").exists() and not (tree / "ai" / "settings.json").exists():
        shutil.copyfile(DATA / "ai" / "settings.json", tree / "ai" / "settings.json")
    os.environ["HOLOJOB_AI_DIR"] = str(tree / "ai")
    os.environ["HOLOJOB_PIPELINE_LOCK"] = str(scratch / ".pipeline.lock")
    _scratch_ledger(tree)
    os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(DATA / "config"))
    os.environ.setdefault("HOLOJOB_SECRETS_DIR", str(DATA / "secrets"))
    import competency_mapping
    import enrich_jobs
    import pasted_descriptions
    import requirement_frames

    requirement_frames.FRAMES_PATH = tree / "cache" / "requirement-frames.json"
    competency_mapping.ALIASES_PATH = tree / "competency-aliases.json"
    competency_mapping.REMAP_PATH = tree / "requirement-remap.json"
    pasted_descriptions.PASTED_PATH = tree / "jobs" / "pasted_descriptions.json"
    enrich_jobs.JOBS_PATH, enrich_jobs.INTELLIGENCE_PATH = tree / "jobs" / "discovered_jobs.json", tree / "intelligence" / "candidate-intelligence.json"
    argv = ["--jobs", str(enrich_jobs.JOBS_PATH), "--intelligence", str(enrich_jobs.INTELLIGENCE_PATH), "--rescrape", "--manual", "--qualify", "--group", "rank",
            "--rank-ids", str(scratch / "ids.json"), "--only-ids", str(scratch / "ids.json"), "--target", "200", "--walk-cap", str(len(want)),
            "--scored", str(tree / "jobs" / "scored_jobs.json"), "--max-usd", str(args.max_usd), "--max-ads", str(len(want)), "--workers", "2"]
    if not args.confirm:
        argv.append("--dry-run")
    sys.argv = ["enrich_jobs.py", *argv]
    return enrich_jobs.main()


def result_cmd(args) -> int:
    """Per ad, from the scratch tree after `match`: the facts the reading stored, the Blocked reasons the scorer now gives (they use the read facts), the matcher's state, Match percent
    and band at the current thresholds, and whether it would qualify for the Recommended window (the line and the weakest window ad's JobOps score are read from the real data now,
    read only). The JobOps scores are the ones of the earlier isolated run (`--scores ID=SCORE,...`), whose scratch store is gone."""
    scratch = _outside_data(args.dir)
    tree = scratch / "data"
    os.environ["HOLOJOB_AI_DIR"] = str(tree / "ai")
    os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(DATA / "config"))
    import ai_gate
    import enrich_jobs
    import jobops_fit

    rows = json.loads((tree / "jobs" / "discovered_jobs.json").read_text(encoding="utf-8"))["jobs"]
    ns = argparse.Namespace(jobs=tree / "jobs" / "discovered_jobs.json", intelligence=tree / "intelligence" / "candidate-intelligence.json", qualify=True, model=None, provider=None)
    matching = enrich_jobs._Matching(ns)
    cuts, line = ai_gate.match_thresholds(), ai_gate.min_fit_score(ai_gate.load_settings())
    jobops = {k: int(v) for k, v in (kv.split("=") for kv in args.scores.split(","))}
    detail = {str(x["id"]): x for x in json.loads(args.active_json.read_text(encoding="utf-8"))}
    recommended = [str(i) for i in json.loads(args.list_json.read_text(encoding="utf-8"))["recommended"]]
    window = [i for i in recommended if not detail.get(i, {}).get("ownerProtected") and not detail.get(i, {}).get("protectedAd")]
    argsns = argparse.Namespace(profile=DATA / "profile" / "candidate-profile.json", intelligence=DATA / "intelligence" / "candidate-intelligence.json", store=DATA / "cache" / "jobops-fit.json", scored=DATA / "jobs" / "scored_jobs.json")
    ctx, _profile, _selection = jobops_fit._context(argsns)
    real = jobops_fit.scored_rows(argsns.scored)
    jobops_fit.stamp(real, ctx, jobops_fit.read_store(argsns.store))
    scores = {str(r["jobId"]): r.get("jobopsScore") for r in real}
    weakest = min(s for i in window if isinstance((s := scores.get(i)), int))
    print(f"thresholds high/main {cuts[0]}/{cuts[1]}, minFitScore {line}; window ads {len(window)} of {ai_gate.match_target(ai_gate.load_settings())}; weakest window JobOps score now {weakest} (model key {ctx.model_key})")
    for job in rows:
        i = str(job["jobId"])
        row = matching.row(job)
        answer = matching.answers.find(row)[0]
        decision = matching.q.decide(row, answer)
        band = matching.q.band(decision, *cuts)
        facts = job.get("llmFacts") or {}
        pct = (decision or {}).get("percent")
        qualifies = band in ("high", "main") and jobops.get(i, 0) >= line
        print(f"{i} | {job['company']} | {job['title'].strip()} | JobOps {jobops.get(i)} | read {bool(facts.get('_fingerprint'))} visa={facts.get('visaSponsorship')} mode={facts.get('workMode')} | "
              f"blockedBy={[b.get('text') for b in row.get('blockedBy') or []]} eligibility={(row.get('eligibility') or {}).get('label')} | state={(decision or {}).get('state')} percent={pct} "
              f"coverage={(decision or {}).get('coverage')} why={(decision or {}).get('why')} band={band} | above weakest {jobops.get(i, 0) > weakest}; qualifies for the window {qualifies and jobops.get(i, 0) > weakest}")
    from storage import ledger_repo

    ledger = [json.loads(x) for x in ledger_repo.lines(tree)]
    orig = len(ledger_repo.lines(DATA))
    new = ledger[orig:]
    calls = [r for r in new if r.get("type") == "call"]
    cost = sum(float(r.get("costUsd") or r.get("cost") or r.get("usd") or 0) for r in calls)
    print(f"scratch ledger: {len(new)} new rows, {len(calls)} calls ({Counter(r.get('feature') for r in calls)}), cost from the ledger rows USD {cost:.4f}; row keys: {sorted(calls[0]) if calls else None}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("prepare")
    a.add_argument("--inventory", type=Path, required=True)
    a.add_argument("--active", type=Path, required=True)
    a.add_argument("--dir", type=Path, required=True)
    a.add_argument("--max-requests", type=int, default=20)
    a.add_argument("--delay", type=float, default=2.5)
    b = sub.add_parser("score")
    b.add_argument("--dir", type=Path, required=True)
    b.add_argument("--max-usd", type=float, required=True)
    b.add_argument("--max-ads", type=int, required=True)
    b.add_argument("--confirm", action="store_true")
    c = sub.add_parser("report")
    c.add_argument("--dir", type=Path, required=True)
    c.add_argument("--active-json", type=Path, required=True)
    c.add_argument("--list-json", type=Path, required=True)
    r = sub.add_parser("result")
    r.add_argument("--dir", type=Path, required=True)
    r.add_argument("--scores", required=True)
    r.add_argument("--active-json", type=Path, required=True)
    r.add_argument("--list-json", type=Path, required=True)
    m = sub.add_parser("match")
    m.add_argument("--dir", type=Path, required=True)
    m.add_argument("--ids", required=True)
    m.add_argument("--max-usd", type=float, required=True)
    m.add_argument("--confirm", action="store_true")
    d = sub.add_parser("verify")
    d.add_argument("--dir", type=Path, required=True)
    d.add_argument("--ids", required=True)
    d.add_argument("--boards", required=True)
    d.add_argument("--delay", type=float, default=3.0)
    args = ap.parse_args()
    return {"prepare": prepare, "score": score, "report": report, "verify": verify, "match": match_cmd, "result": result_cmd}[args.cmd](args)


def _ledger(path):
    """The job history ledger: the file, or the database's copy when the store is master there (stage 3; the file is frozen then)."""
    import sys  # noqa: PLC0415
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
    from storage import master  # noqa: PLC0415
    return master.read_ledger_raw(path)


if __name__ == "__main__":
    raise SystemExit(main())
