#!/usr/bin/env python3
"""Which benchmark solution recognises relevant ads best (owner brief 2026-12-01). Pre-registered in python/calibration/bench_fit/PREREG.md,
frozen in freeze.json (committed before any call). EVALUATION ONLY: writes only the reply store, changes no score, no list, no setting.
Prints counts, ids, hashes and numbers; never ad text, CV text or reply text.

    .venv/bin/python scripts/measure_bench_fit.py freeze                    # no call: ad set, CV hash, source hashes, model -> freeze.json
    .venv/bin/python scripts/measure_bench_fit.py estimate                  # no call: every request built and leak-scanned, priced, gate allowance
    .venv/bin/python scripts/measure_bench_fit.py run --candidate C --max-usd N --confirm    # PAID, owner only
    .venv/bin/python scripts/measure_bench_fit.py evaluate                  # no call: the pre-registered measures and verdict

Replies: data/analytics/experiments/bench-fit/replies-<candidate>.json (700 / 600), keyed by candidate + ad hash + prompt hash + model, so the
same comparison is never paid twice. The cap counts each call at its worst case (8000 output tokens) while it is in flight and settles it to the
measured tokens after; the AI gate (feature bench-fit-experiment, real ledger) still enforces the daily and monthly limits.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import measure_fit_b as mfb  # noqa: E402  (sets sys.path and the real config / ai / secrets dirs)
from calibration.bench_fit import adapters as ad  # noqa: E402
from calibration.bench_fit import metrics as mx  # noqa: E402

FREEZE = ROOT / "python" / "calibration" / "bench_fit" / "freeze.json"
OUT = mfb.REAL_DATA / "analytics" / "experiments" / "bench-fit"
# Planning output tokens per call: the ledger p90 (scripts/ledger-output-p90.py, 2026-12-01): all features 2141; job-ops writes a job brief
# as well, sized like the enrichment reply (p90 2600). The worst case is the Settings ceiling (max_completion_tokens).
PLAN_OUT = {"job-ops": 2600, "careerpulse": 2141, "jobsync": 2141, "jobapply": 2141}


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text.lower()).strip()


def build_cv() -> tuple[dict, dict]:
    """(cv, profile): the canonical CV text (the public_cv summary of fit_b plus the target-role lines P3 sends), redacted and leak-checked,
    and the solution slots taken from the same sections (CareerPulse focus, jobapply skills)."""
    from calibration import fit_b
    from redact import find_leaks, redact_cv_text
    profile, intelligence, identity = mfb.load_inputs()
    sections = fit_b.summary_sections("public_cv", profile, intelligence)
    strategy = intelligence.get("roleStrategy") or {}
    roles, flat = [], []
    for label, key in (("primary", "primaryTargetRoles"), ("also open to", "secondaryTargetRoles"), ("stretch", "stretchRoles")):
        names = fit_b._lines(strategy.get(key))
        if names:
            roles.append(f"{label}: {', '.join(names)}")
            flat.extend(names)
    if roles:
        sections["Target roles"] = roles
    # The candidate location from the profile settings (owner 2026-12-01): location, relocation, work mode. One string: it fills the
    # candidate-location slots (job-ops basics.location, jobapply's header Location line) and, as its own CV section, reaches every candidate.
    basic = profile.get("basicProfile") or {}
    parts = [fit_b._plain(basic.get("location"))]
    if fit_b._plain(basic.get("relocation")):
        parts.append(f"relocation: {fit_b._plain(basic.get('relocation'))}")
    if fit_b._plain(basic.get("remotePreference")):
        parts.append(f"work mode: {fit_b._plain(basic.get('remotePreference'))}")
    location = redact_cv_text(" · ".join(p for p in parts if p), identity[0], identity[1])[0]
    if location:
        sections["Location and work preferences"] = [location]
    red = {k: [redact_cv_text(x, identity[0], identity[1])[0] for x in v] for k, v in sections.items()}
    flat = [redact_cv_text(x, identity[0], identity[1])[0] for x in flat]
    text = fit_b.render_summary(red)
    focus = {"job_titles": flat, "seniority": (red.get("Seniority") or [""])[0], "summary": (red.get("Summary") or [""])[0], "key_skills": red.get("Skills") or []}
    skills = red.get("Skills") or []
    blob = json.dumps({"text": text, "focus": focus, "skills": skills, "location": location}, ensure_ascii=False, sort_keys=True)
    leaks = find_leaks(blob, identity[0], identity[1])
    if leaks:
        raise SystemExit("stopped: the CV text still holds " + ", ".join(leaks) + "; nothing is built")
    cv = {"text": text, "focus": focus, "skills": skills, "location": location, "sha256": hashlib.sha256(blob.encode("utf-8")).hexdigest(),
          "counts": {"chars": len(text), "sections": {k: len(v) for k, v in red.items()}, "targetRoles": len(flat), "skills": len(skills),
                     "locationSlotParts": sum(1 for p in parts if p)}}
    return cv, profile


def ad_of(row: dict, identity) -> dict:
    """Public ad fields only (title, company, location, HTML-stripped description cut at 16000), redacted like fit_b. Never notes, links, scores."""
    from calibration import fit_b
    from redact import redact_cv_text
    title, description, truncated = fit_b.ad_text(row)
    company, location = fit_b._plain(row.get("company")), fit_b._plain(row.get("location"))
    title, description, company, location = (redact_cv_text(t, identity[0], identity[1])[0] for t in (title, description, company, location))
    out = {"title": title, "company": company, "location": location, "description": description, "truncated": truncated}
    out["hash"] = hashlib.sha256(json.dumps([title, company, location, description], ensure_ascii=False).encode("utf-8")).hexdigest()[:32]
    return out


E_DIR = Path.home() / "holojob-eval"
_ID = re.compile(r"[0-9a-f]{16}")


def label_sources() -> dict[str, dict[str, str]]:
    """{source: {id: class}} over every owner label and signal (owner 2026-12-01: every valid label). Class pos = an APPLY label or applied;
    neg = rejected or skip; anything else (maybe, saved, kept, voided, graded below apply, expectation lists) is excluded. Graded 0-3 labels
    use the fit-compare mapping: 3 = apply level, 0-1 = negative, 2 = excluded."""
    import csv
    from collections import defaultdict
    import analyze_fit_mapping as afm
    g = afm.controls()
    D = mfb.REAL_DATA
    out: dict[str, dict[str, str]] = defaultdict(dict)
    for key, name, cls in (("applied", "applied (applications + status applied_manually)", "pos"), ("appliedVoided", "applied, voided", "voided"),
                           ("rejected", "rejected status", "neg"), ("saved", "saved status", "saved"), ("kept", "kept (keep flag + rescored_kept)", "kept")):
        for i in g.get(key, ()):
            out[name][i] = cls
    with open(E_DIR / "holdout-v2-owner-confirmed-2026-11-21.csv", encoding="utf-8", newline="") as fh:
        for rec in csv.DictReader(fh):
            if _ID.fullmatch(rec.get("id") or ""):
                v = rec["fit verdict"].strip().lower()
                out["holdout-v2 (owner-confirmed csv)"][rec["id"]] = {"apply": "pos", "skip": "neg"}.get(v, v or "blank")
    for line in (E_DIR / "holdout-ratings-v1-2026-11-17.md").read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 3 and _ID.fullmatch(cells[2]):
            out["holdout-v1 (ratings md)"][cells[2]] = {"apply": "pos", "skip": "neg"}.get(cells[1].lower(), cells[1].lower() or "blank")
    fc = json.loads((D / "analytics" / "experiments" / "fit-compare-labelled" / "ids.json").read_text(encoding="utf-8"))["labels"]
    for i, lab in fc.items():
        out["fit-compare-labelled"][i] = "pos" if lab["applyLevel"] else ("neg" if lab["polarity"] == "neg" else "gradedNotApply")
    grade = lambda o: "pos" if o == 3 else ("neg" if o in (0, 1) else "gradedNotApply")  # noqa: E731
    es = json.loads((D / "calibration" / "stage-a" / "eval-set.json").read_text(encoding="utf-8"))["ads"]
    for i in json.loads((E_DIR / "dev44-ids.json").read_text(encoding="utf-8")):
        out["dev44 (eval-set overall 0-3)"][i] = grade(es[i]["overall"]) if i in es else "blank"
    for i, lab in json.loads((D / "calibration" / "stage-a" / "ran-labels.json").read_text(encoding="utf-8"))["labels"].items():
        out["dev45 / stage-a ran-labels (overall 0-3)"][i] = grade(lab["overall"])
    w5 = json.loads((E_DIR / "w5-labels.json").read_text(encoding="utf-8"))
    for key, cls in (("apply", "pos"), ("fitSkip", "neg"), ("expectTarget", "expectation"), ("expectOther", "expectation")):
        for i in w5.get(key, []):
            out["w5-labels"][i] = cls
    for i, v in json.loads((E_DIR / "exp-b-vs-p3" / "labels-frozen.json").read_text(encoding="utf-8"))["labels"].items():
        out["exp-b-vs-p3 labels-frozen"][i] = v
    return dict(out)


def ad_set() -> dict:
    """The labelled ads (owner 2026-12-01: every valid label): an id is pos when any source gives it an APPLY label or it was applied, neg
    when any source gives it rejected / skip; an id that is both is dropped; maybe / saved / kept / voided / graded-2 alone never label.
    Then ads without text are dropped and duplicates by normalised title + description: one text, one ad (the smallest id); a text
    labelled both ways is dropped."""
    src = label_sources()
    pos = {i for s in src.values() for i, c in s.items() if c == "pos"}
    neg = {i for s in src.values() for i, c in s.items() if c == "neg"}
    extra = {"inBoth": len(pos & neg)}
    pos, neg = pos - neg, neg - pos
    rows = mfb.load_ads(sorted(pos | neg))
    no_text = sorted(i for i in pos | neg if i not in rows or not (rows[i].get("description") or "").strip())
    groups: dict[str, list[str]] = {}
    for i in sorted(pos | neg):
        if i in no_text:
            continue
        from calibration import fit_b
        title, desc, _ = fit_b.ad_text(rows[i])
        groups.setdefault(hashlib.sha256(_norm(title + "\n" + desc).encode("utf-8")).hexdigest(), []).append(i)
    keep, dup_dropped, conflict_dropped = {}, 0, []
    for ids in groups.values():
        labels = {("pos" if i in pos else "neg") for i in ids}
        if len(labels) > 1:
            conflict_dropped.extend(ids)
            continue
        keep[ids[0]] = labels.pop()
        dup_dropped += len(ids) - 1
    return {"labels": keep, "rows": rows, "counts": {"sources": {k: len(v) for k, v in src.items()}, "posLabelled": len(pos), "negLabelled": len(neg),
                                                     "idInBothDropped": extra["inBoth"],
                                                     "withoutText": len(no_text), "duplicateTextDropped": dup_dropped,
                                                     "conflictingTextDropped": len(conflict_dropped)}}


def selection() -> dict:
    from ai_selection import require
    s = require()
    return {"provider": s["provider"], "model": s["model"], "baseUrl": s.get("baseUrl") or None}


def requests_for(cv: dict, ads: dict[str, dict], profile: dict) -> tuple[dict, list[str]]:
    """{candidate: {id: request}} and the ids whose request hits the owner-identifier scan in any candidate (dropped for every candidate)."""
    from calibration.prelabel import owner_leaks
    reqs = {c: {i: ad.REQUEST[c](cv, a) for i, a in ads.items()} for c in ad.CANDIDATES}
    leaks = sorted({i for c in reqs for i, r in reqs[c].items() if owner_leaks((r["system"] or "") + "\n" + r["user"], profile)})
    return reqs, leaks


def load_freeze() -> dict:
    if not FREEZE.exists():
        raise SystemExit("no freeze.json: run `freeze` and commit it before any call")
    return json.loads(FREEZE.read_text(encoding="utf-8"))


def check_frozen(frz: dict, cv: dict, labels: dict, sel: dict) -> list[str]:
    problems = []
    if cv["sha256"] != frz["cvSha256"]:
        problems.append("the CV text changed since the freeze")
    if labels != frz["ads"]:
        problems.append("the labelled ad set changed since the freeze")
    if ad.source_hashes() != frz["sourceHashes"]:
        problems.append("a benchmark source extract changed since the freeze")
    if f"{sel['provider']}/{sel['model']}" != frz["model"]:
        problems.append(f"the Settings model is {sel['provider']}/{sel['model']}, frozen {frz['model']}")
    if ad.ADAPTER_VERSION != frz["adapterVersion"]:
        problems.append("the adapter version changed since the freeze")
    return problems


def prepared():
    cv, profile = build_cv()
    s = ad_set()
    from redact import identity_of
    identity = identity_of(profile)
    ads = {i: ad_of(s["rows"][i], identity) for i in s["labels"]}
    reqs, leaks = requests_for(cv, ads, profile)
    labels = {i: v for i, v in s["labels"].items() if i not in leaks}
    return cv, profile, s, ads, reqs, leaks, labels


def store_path(candidate: str) -> Path:
    return OUT / f"replies-{candidate}.json"


def load_store(candidate: str) -> dict:
    p = store_path(candidate)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"candidate": candidate, "replies": {}}


def keys_for(candidate: str, frz: dict, ads: dict, model: str) -> dict[str, str]:
    ph = ad.prompt_hash(candidate, frz["sourceHashes"][candidate], frz["cvSha256"])
    return {i: ad.reply_key(candidate, a["hash"], ph, model) for i, a in ads.items()}


def price():
    import ai_gate
    from llm_client import reasoning_options, service_tier_for
    sel = selection()
    p = ai_gate.classify(sel["provider"], sel["model"], sel["baseUrl"], tier=service_tier_for(sel["provider"]))
    worst_out = (reasoning_options(sel["model"]).get("max_completion_tokens") if sel["provider"] == "openai" else None) or 8000
    return sel, p, worst_out


def cmd_freeze(args) -> int:
    cv, profile, s, ads, reqs, leaks, labels = prepared()
    sel = selection()
    frz = {"date": "2026-12-01", "adapterVersion": ad.ADAPTER_VERSION, "model": f"{sel['provider']}/{sel['model']}",
           "cvSha256": cv["sha256"], "cvCounts": cv["counts"], "sourceHashes": ad.source_hashes(),
           "sources": {c: [f"{f}:{a}-{b}" for f, a, b in parts] for c, parts in ad.SOURCES.items()},
           "schemaSha256": {c: hashlib.sha256(json.dumps(reqs[c][next(iter(reqs[c]))]["schema"], sort_keys=True).encode()).hexdigest()
                            for c in ad.CANDIDATES if reqs[c][next(iter(reqs[c]))]["schema"]},
           "counts": {**s["counts"], "leakDropped": len(leaks), "N": len(labels),
                      "pos": sum(1 for v in labels.values() if v == "pos"), "neg": sum(1 for v in labels.values() if v == "neg")},
           "ads": dict(sorted(labels.items()))}
    frz["adSetSha256"] = hashlib.sha256(json.dumps(frz["ads"], sort_keys=True).encode()).hexdigest()
    FREEZE.write_text(json.dumps(frz, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in frz.items() if k != "ads"}, indent=1))
    return 0


def cmd_estimate(args) -> int:
    import ai_gate
    from calibration.engine_sample import tokens_of
    frz = load_freeze()
    cv, profile, s, ads, reqs, leaks, labels = prepared()
    sel, p, worst_out = price()
    problems = check_frozen(frz, cv, labels, sel)
    out = {"N": len(labels), "pos": sum(1 for v in labels.values() if v == "pos"), "neg": sum(1 for v in labels.values() if v == "neg"),
           "privacyScanHits": leaks, "frozenMismatch": problems, "model": f"{sel['provider']}/{sel['model']}",
           "price": {"inputPerMTok": p.get("inputPerMTok"), "outputPerMTok": p.get("outputPerMTok"), "tier": p.get("tier")},
           "worstCaseOutputTokensPerCall": worst_out, "candidates": {}}
    total_plan = total_worst = 0.0
    for c in ad.CANDIDATES:
        store = load_store(c)["replies"]
        keys = keys_for(c, frz, ads, f"{sel['provider']}/{sel['model']}")
        todo = [i for i in labels if keys[i] not in store]
        tin = [tokens_of(len((reqs[c][i]["system"] or "") + reqs[c][i]["user"])) for i in todo]
        measured = [v["usage"]["output"] for k, v in store.items() if k in set(keys.values()) and isinstance(v["usage"].get("output"), int)]
        plan_out = round(sum(measured) / len(measured)) if measured else PLAN_OUT[c]  # the stored replies' mean once there are any, else the p90
        plan = sum(t * p["inputPerMTok"] / 1e6 + plan_out * p["outputPerMTok"] / 1e6 for t in tin)
        worst = sum(t * p["inputPerMTok"] / 1e6 + worst_out * p["outputPerMTok"] / 1e6 for t in tin)
        total_plan += plan
        total_worst += worst
        out["candidates"][c] = {"toAsk": len(todo), "cached": len(labels) - len(todo), "inputTokensMean": round(sum(tin) / len(tin)) if tin else 0,
                                "plannedOutputTokens": plan_out, "plannedFrom": f"{len(measured)} measured replies" if measured else "ledger p90",
                                "spentSoFarUsd": round(sum(v["usd"] for k, v in store.items() if k in set(keys.values())), 4),
                                "plannedUsd": round(plan, 4), "plannedUsdPerAd": round(plan / len(todo), 5) if todo else 0,
                                "worstCaseUsd": round(worst, 4), "suggestedMaxUsd": round(min(worst, plan * 1.5) + 0.005, 2)}
    totals = ai_gate.totals(None, ai_gate.load_settings())
    settings = ai_gate.load_settings()
    out["plannedUsdTotal"], out["worstCaseUsdTotal"] = round(total_plan, 4), round(total_worst, 4)
    out["gate"] = {"spentToday": totals["today"]["cost"], "spentThisMonth": totals["thisMonth"]["cost"],
                   "dailyLimit": settings.get("dailyLimit"), "monthlyLimit": settings.get("monthlyLimit"),
                   "maxCallsDaily": settings.get("maxCallsDaily"), "maxCallsMonthly": settings.get("maxCallsMonthly"),
                   "callsToday": totals["today"].get("calls"), "currency": settings.get("currency")}
    print(json.dumps(out, indent=1))
    print("nothing sent. A paid run needs --candidate C --max-usd N --confirm.")
    return 0


def cmd_run(args) -> int:
    if not (args.confirm and args.max_usd):
        print("a paid run needs --confirm and --max-usd", file=sys.stderr)
        return 2
    import ai_gate
    from atomic_write import PRIVATE_FILE_MODE, make_private_dirs, write_text_atomic
    from calibration.engine_sample import tokens_of
    from calibration.prelabel import owner_leaks
    from llm_client import GuardrailRefused, complete_chat, preflight
    c = args.candidate
    frz = load_freeze()
    cv, profile, s, ads, reqs, leaks, labels = prepared()
    sel, p, worst_out = price()
    problems = check_frozen(frz, cv, labels, sel)
    if problems:
        print("stopped, nothing was sent: " + "; ".join(problems))
        return 1
    if not p.get("priceKnown"):
        print("stopped: no price for this model; nothing was sent")
        return 1
    model_key = f"{sel['provider']}/{sel['model']}"
    keys = keys_for(c, frz, ads, model_key)
    store = load_store(c)
    todo = [i for i in sorted(labels) if keys[i] not in store["replies"]]
    if args.limit:
        todo = todo[:args.limit]  # a trial: the first N unanswered ads in id order
    if not todo:
        print("nothing to ask: every reply is stored")
        return 0
    path = store_path(c)
    make_private_dirs(path.parent)
    os.environ[ai_gate.TRIGGER_ENV] = ai_gate.MANUAL
    with ai_gate.context(feature=ad.FEATURE):
        decision = preflight(max(len((reqs[c][i]["system"] or "") + reqs[c][i]["user"]) for i in todo), sel["provider"], sel["model"])
    if not decision.allowed:
        ai_gate.record_refused(decision, skipped=len(todo))
        print(f"stopped: AI gate refused: {decision.reason}")
        return 1
    cost = lambda tin, tout: tin * p["inputPerMTok"] / 1e6 + tout * p["outputPerMTok"] / 1e6  # noqa: E731
    acct, lock, stop = {"settled": 0.0, "held": 0.0, "calls": 0, "reason": None}, threading.Lock(), threading.Event()

    def one(i: str) -> str:
        if stop.is_set():
            return "refused"
        r = reqs[c][i]
        if owner_leaks((r["system"] or "") + "\n" + r["user"], profile):
            stop.set()
            acct["reason"] = "privacy scan hit on an outgoing request"
            return "refused"
        worst = cost(tokens_of(len((r["system"] or "") + r["user"])), worst_out)
        with lock:
            if acct["settled"] + acct["held"] + worst > args.max_usd:
                stop.set()
                acct["reason"] = f"the next call could pass the ${args.max_usd:.2f} cap"
                return "refused"
            acct["held"] += worst
            acct["calls"] += 1
        usage: dict = {}
        try:
            with ai_gate.context(feature=ad.FEATURE, job_id=i):
                text = complete_chat(r["user"], system=r["system"], schema=r["schema"], model=sel["model"], provider=sel["provider"], usage_out=usage)
            status = "ok"
        except GuardrailRefused:
            text, status = None, "refused"
            stop.set()
        except Exception:  # counted, not retried; no reply or error text is printed
            text, status = None, "failed"
        with lock:
            acct["held"] -= worst
            spent = cost(usage["input_tokens"], usage["output_tokens"]) if isinstance(usage.get("output_tokens"), int) else (worst if status == "failed" else 0.0)
            acct["settled"] += spent
            if text is not None:
                score = ad.SCORE[c](text)
                store["replies"][keys[i]] = {"adId": i, "adHash": ads[i]["hash"], "promptHash": ad.prompt_hash(c, frz["sourceHashes"][c], frz["cvSha256"]),
                                             "model": model_key, "text": text, "score": score,
                                             "usage": {"input": usage.get("input_tokens"), "output": usage.get("output_tokens")},
                                             "usd": round(spent, 6), "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                write_text_atomic(path, json.dumps(store, indent=1, ensure_ascii=False), PRIVATE_FILE_MODE)
                status = "ok" if score is not None else "invalid"
        return status

    counts = {"ok": 0, "invalid": 0, "failed": 0, "refused": 0}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        for r in pool.map(one, todo):
            counts[r] += 1
    print(json.dumps({"candidate": c, "asked": len(todo), **counts, "modelCalls": acct["calls"], "measuredUsd": round(acct["settled"], 4),
                      "usdPerAd": round(acct["settled"] / max(1, counts["ok"] + counts["invalid"]), 5), "stopped": acct["reason"], "file": str(path)}))
    return 1 if acct["reason"] else 0


def cmd_evaluate(args) -> int:
    import eval_list_ranking as elr
    frz = load_freeze()
    labels = frz["ads"]
    positives = {i for i, v in labels.items() if v == "pos"}
    negatives = {i for i, v in labels.items() if v == "neg"}
    rows = mfb.load_ads(sorted(labels))
    sig = elr.signals(rows)
    p3 = {i: (sig[i]["cov"] if sig.get(i, {}).get("cov") is not None else -1.0) for i in labels}  # missing coverage ranks lowest
    res = {"N": len(labels), "pos": len(positives), "neg": len(negatives), "model": frz["model"], "candidates": {}}
    p3m = mx.measure(p3, positives, negatives)
    with_cov = {i for i in labels if sig.get(i, {}).get("cov") is not None}
    res["P3coverage"] = {**p3m, "withCoverage": len(with_cov),
                         "aucOnCoveredOnly": mx.auc([p3[i] for i in positives & with_cov], [p3[i] for i in negatives & with_cov])}
    cv_sha = frz["cvSha256"]
    for c in ad.CANDIDATES:
        ph = ad.prompt_hash(c, frz["sourceHashes"][c], cv_sha)
        by_ad = {v["adId"]: v for v in load_store(c)["replies"].values() if v["promptHash"] == ph and v["model"] == frz["model"]}
        answered = {i: by_ad[i]["score"] for i in labels if i in by_ad and by_ad[i]["score"] is not None}
        missing = len(labels) - len(answered)
        if not answered:
            res["candidates"][c] = {"answered": 0, "verdict": "not run"}
            continue
        floor = min(answered.values())
        scores = {i: answered.get(i, floor) for i in labels}  # a missing or invalid reply takes the candidate's minimum (pre-registered)
        m = mx.measure(scores, positives, negatives)
        usd = [v["usd"] for v in by_ad.values()]
        res["candidates"][c] = {**m, **mx.passes(m, p3m["auc"]), "answered": len(answered), "missingOrInvalid": missing,
                                "insufficient": missing > 0.10 * len(labels), "usdPerAd": round(sum(usd) / len(usd), 5) if usd else None,
                                "outputTokensMean": round(sum(v["usage"]["output"] or 0 for v in by_ad.values()) / len(by_ad)),
                                "distribution": mx.distribution(list(answered.values()))}
    ok = {c: v for c, v in res["candidates"].items() if v.get("passes") and not v.get("insufficient")}
    res["winner"] = max(ok, key=lambda c: ok[c]["auc"]) if ok else None
    res["best"] = max((c for c, v in res["candidates"].items() if "auc" in v), key=lambda c: res["candidates"][c]["auc"], default=None)
    print(json.dumps(res, indent=1))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("freeze")
    sub.add_parser("estimate")
    run = sub.add_parser("run")
    run.add_argument("--candidate", required=True, choices=ad.CANDIDATES)
    run.add_argument("--max-usd", type=float, default=None)
    run.add_argument("--confirm", action="store_true")
    run.add_argument("--workers", type=int, default=1)
    run.add_argument("--limit", type=int, default=0, help="ask at most N ads (a trial run; the rest stays for a later run)")
    sub.add_parser("evaluate")
    args = ap.parse_args(argv)
    return {"freeze": cmd_freeze, "estimate": cmd_estimate, "run": cmd_run, "evaluate": cmd_evaluate}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
