"""The job-ops fit score (owner decision 2026-12-01): keys, the import of paid benchmark replies, the stamp, privacy and the Settings switch.
Synthetic data in temp dirs only; no model call, no data/ access."""

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
for sub in ("job_scoring", "llm", "cv_analysis"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import jobops_fit as jf  # noqa: E402
from calibration.bench_fit import adapters  # noqa: E402

PROFILE = {"basicProfile": {"fullName": "Jovana Testic", "email": "jovana.testic@example.org", "phone": "+381 64 123 4567", "currentRole": "Product Manager",
                            "experienceYears": 9, "location": "Nis, Serbia", "relocation": "abroad", "remotePreference": "remote"},
           "resume": {"parsedData": {"summary": "Product manager for B2B platforms.", "skills": ["Roadmapping", "Discovery"], "links": ["https://jovana.example.org"],
                                     "experienceDetail": [{"title": "Senior PM", "start": "2020", "end": "2025", "bullets": ["Shipped a billing platform."]}]}}}
INTEL = {"candidateSummary": {"seniorityLevel": "senior"}, "roleStrategy": {"primaryTargetRoles": ["Senior Product Manager"]}}
MODEL = "openai/gpt-6-luna"


def row(job_id="a1", **extra):
    """One ad per id: the key depends on the ad text, not the id (an identical text shares its answer)."""
    return {"jobId": job_id, "title": "Senior Product Manager", "company": "Acme", "location": "Remote", "description": f"<p>Own the roadmap for billing ({job_id}).</p>",
            "notes": "OWNER-NOTE-SECRET", "extraLinks": ["https://owner-only.example/x"], "sourceUrl": "https://owner-only.example/src", "matchScore": 77, **extra}


def ctx(model=MODEL):
    return jf.Context(PROFILE, INTEL, model)


def test_the_production_key_is_the_paid_benchmark_reply_key_and_pinned_to_the_frozen_run():
    freeze = json.loads((ROOT / "python" / "calibration" / "bench_fit" / "freeze.json").read_text(encoding="utf-8"))
    assert jf.SOURCE_HASH == freeze["sourceHashes"]["job-ops"] and jf.ADAPTER_VERSION == freeze["adapterVersion"] and MODEL == freeze["model"]
    c = ctx()
    ad_hash, cv_sha = c.ad(row())["hash"], c.cv["sha256"]
    bench_prompt = __import__("hashlib").sha256(f"job-ops|{freeze['sourceHashes']['job-ops']}|{freeze['adapterVersion']}|{cv_sha}".encode()).hexdigest()[:32]
    assert jf.prompt_hash(cv_sha) == bench_prompt
    assert jf.answer_key(ad_hash, cv_sha, MODEL) == adapters.reply_key("job-ops", ad_hash, bench_prompt, MODEL)
    # every part of the key moves it: the ad text, the CV text, the model
    assert c.key(row(description="Another ad")) != c.key(row())
    assert jf.answer_key(ad_hash, "0" * 64, MODEL) != c.key(row())
    assert ctx("openai/another").key(row()) != c.key(row())


def test_the_import_takes_only_a_reply_whose_key_matches_exactly():
    c = ctx()
    good_key = c.key(row())
    reply = {"adId": "a1", "promptHash": jf.prompt_hash(c.cv["sha256"]), "model": MODEL, "adHash": c.ad(row())["hash"], "at": "2026-12-01T10:00:00+00:00",
             "text": json.dumps({"score": 84, "reason": "Strong PM match."})}
    replies = {good_key: reply,
               "0" * 32: {**reply},                                                  # a key that is not the production key for this ad
               c.key(row("b1")): {**reply, "adId": "b1"},                            # the ad text changed since (b1's row below differs)
               "1" * 32: {**reply, "adId": "gone"},                                   # no row any more
               c.key(row("c1")): {**reply, "adId": "c1", "promptHash": "x" * 32}}     # another prompt or CV
    rows = {"a1": row(), "b1": row("b1", description="A changed ad text"), "c1": row("c1")}
    entries, counts = jf.import_bench(replies, rows, c)
    assert list(entries) == [good_key]
    assert entries[good_key]["score"] == 84 and entries[good_key]["reason"] == "Strong PM match." and entries[good_key]["source"] == "benchmark"
    assert counts == {"replies": 5, "matched": 1, "noRow": 1, "keyDiffers": 2, "promptDiffers": 1, "invalid": 0}


def test_the_stamp_marks_current_stale_and_none():
    c = ctx()
    stored = {"cvSha": c.cv["sha256"], "promptHash": jf.prompt_hash(c.cv["sha256"]), "model": MODEL}  # how run() and the import store an answer
    entries = {c.key(row("cur")): {"score": 81, "reason": "fits", "jobId": "cur", "at": "2026-12-01T01:00:00+00:00", "rawHash": jf.raw_hash(row("cur")), **stored},
               "old-key": {"score": 55, "reason": "older", "jobId": "stale", "at": "2026-11-01T01:00:00+00:00", "rawHash": jf.raw_hash(row("stale")),
                           **stored, "cvSha": "an-older-cv"}}
    rows = [row("cur"), row("stale"), row("none"), row("notext", description="")]
    counts = jf.stamp(rows, c, entries)
    assert counts == {"current": 1, "stale": 1, "none": 2}
    assert (rows[0]["jobopsScore"], rows[0]["jobopsCurrent"], rows[0]["jobopsReason"]) == (81, True, "fits")
    assert (rows[1]["jobopsScore"], rows[1]["jobopsCurrent"]) == (55, False)
    assert "jobopsScore" not in rows[2] and "jobopsScore" not in rows[3]
    # another model makes the current answer stale (it is asked again)
    rows2 = [row("cur")]
    assert jf.stamp(rows2, ctx("openai/another"), entries) == {"current": 0, "stale": 1, "none": 0} and rows2[0]["jobopsCurrent"] is False
    # a re-stamp drops a score whose answer is gone
    assert jf.stamp(rows, c, {}) == {"current": 0, "stale": 0, "none": 4} and "jobopsScore" not in rows[0]


def test_the_ad_and_cv_carry_no_owner_only_field_or_identifier():
    from calibration.prelabel import owner_leaks
    c = ctx()
    ad = c.ad(row(description="Own the roadmap. Contact jovana.testic@example.org or Jovana Testic."))
    assert set(ad) == {"title", "company", "location", "description", "truncated", "hash"}
    blob = json.dumps([ad, c.cv["text"], c.cv["location"]], ensure_ascii=False)
    for leaked in ("OWNER-NOTE-SECRET", "owner-only.example", "jovana.testic@example.org", "Jovana Testic", "123 4567", "jovana.example.org"):
        assert leaked not in blob
    assert "Nis, Serbia" in c.cv["text"] and "relocation: abroad" in c.cv["text"]  # the location line (owner 2026-12-01)
    assert owner_leaks(blob, PROFILE) == []


def test_a_request_that_fails_the_privacy_scan_is_never_sent():
    sent = []

    class Guard:
        def reserve(self, text):
            return 0.0

        def release(self, worst):
            pass

    leaky = {"k": {"system": None, "user": "Profile of jovana.testic@example.org", "schema": None}}
    result = jf.run([("k", row())], leaky, ctx(), PROFILE, Guard(), "openai", "gpt-6-luna", tier="standard", reask=False,
                    complete=lambda *a, **k: sent.append(1) or "{}")
    assert sent == [] and result["entries"] == {} and result["failed"] == {"privacyRefused": 1}


def test_nothing_is_sent_while_the_settings_switch_is_off(tmp_path, monkeypatch):
    import ai_gate
    import ai_selection
    import llm_client
    import pipeline_lock
    (tmp_path / "scored.json").write_text(json.dumps({"jobs": [row()]}), encoding="utf-8")
    (tmp_path / "profile.json").write_text(json.dumps(PROFILE), encoding="utf-8")
    (tmp_path / "intel.json").write_text(json.dumps(INTEL), encoding="utf-8")

    class Lock:
        def release(self):
            pass

    monkeypatch.setattr(pipeline_lock, "acquire", lambda: Lock())
    monkeypatch.setattr(ai_selection, "read", lambda: {"selection": {"provider": "openai", "model": "gpt-6-luna"}})
    monkeypatch.setattr(ai_gate, "load_settings", lambda: {**ai_gate.DEFAULT_SETTINGS, "allowJobopsFit": False, "runLimitUsd": 1.0, "runLimitAds": 10})
    monkeypatch.setattr(jf, "prompt_problem", lambda: None)
    monkeypatch.setattr(jf, "request_for", lambda c, r: {"system": None, "user": "prompt", "schema": None})
    monkeypatch.setattr(jf, "write_run_record", lambda fields: None)
    monkeypatch.setattr(llm_client, "complete_chat", lambda *a, **k: pytest.fail("a call was made"))
    store = tmp_path / "store.json"
    args = ["--scored", str(tmp_path / "scored.json"), "--profile", str(tmp_path / "profile.json"), "--intelligence", str(tmp_path / "intel.json"),
            "--store", str(store), "--confirm"]
    assert jf.main(args) == 0
    assert not store.exists()


def test_min_fit_score_and_the_switch_in_settings():
    import ai_gate
    assert ai_gate.DEFAULT_SETTINGS["minFitScore"] == 70 and ai_gate.DEFAULT_SETTINGS["allowJobopsFit"] is False
    for bad in (-1, 101, 70.5, "70", True):
        assert ai_gate.validate_settings({"minFitScore": bad})[1], bad
    assert ai_gate.validate_settings({"minFitScore": 0})[1] == [] and ai_gate.validate_settings({"minFitScore": 100})[1] == []
    old = ai_gate.public_settings(ai_gate.DEFAULT_SETTINGS)
    assert any("job-ops" in x for x in ai_gate._loosening(old, {**old, "allowJobopsFit": True}))   # turning it on needs the confirm
    assert ai_gate._loosening(old, {**old, "minFitScore": 40}) == []                             # the line is no spend loosening
    assert ai_gate.min_fit_score({"minFitScore": 300}) == 70 and ai_gate.min_fit_score({"minFitScore": 65}) == 65


def test_the_ranking_layer_settings_default_to_no_change_and_are_validated():
    """Owner brief 2026-12-01: weights 0, closed-ad switch off, no percentile: the list is as it was. None of them is a spend loosening."""
    import ai_gate
    d = ai_gate.DEFAULT_SETTINGS
    assert [d[k] for k in ("rankWeightAdAge", "rankWeightReposts", "rankWeightAuthUnconfirmed", "rankWeightModeNotStated")] == [0, 0, 0, 0]
    assert d["rankExcludeClosed"] is True and d["recommendedPercentile"] is None  # on by default (owner 2026-12-01); it removes nothing on today's data
    for key in ("rankWeightAdAge", "rankWeightReposts", "rankWeightAuthUnconfirmed", "rankWeightModeNotStated"):
        assert ai_gate.validate_settings({key: 2.5})[1] == [] and ai_gate.validate_settings({key: 0})[1] == []
        for bad in (-1, 101, "3", True, float("nan")):
            assert ai_gate.validate_settings({key: bad})[1], (key, bad)
    assert ai_gate.validate_settings({"recommendedPercentile": None})[1] == [] and ai_gate.validate_settings({"recommendedPercentile": 20})[1] == []
    for bad in (0, 101, 20.5, "20", True):
        assert ai_gate.validate_settings({"recommendedPercentile": bad})[1], bad
    assert ai_gate.validate_settings({"rankExcludeClosed": "yes"})[1]
    old = ai_gate.public_settings(d)
    assert ai_gate._loosening(old, {**old, "rankExcludeClosed": True, "rankWeightAdAge": 5, "recommendedPercentile": 10}) == []


# --- the repo's copy of the job-ops prompt (owner decision 2026-12-01: no dependency on ~/holojob-eval) -------------------------------------------
def test_the_prompt_copy_is_the_frozen_one():
    assert jf.copied_hash() == jf.SOURCE_HASH
    assert jf.prompt_problem() is None


@pytest.mark.skipif(not (adapters.BENCH / "job-ops").is_dir(), reason="benchmark clone not on this machine")
def test_a_request_from_the_copy_is_byte_identical_to_the_benchmarks():
    c = ctx()
    for r in (row("a1"), row("b2", location="", company="Beta d.o.o.")):
        assert adapters.jobops_request(c.cv, c.ad(r), read=jf.copied_lines) == adapters.jobops_request(c.cv, c.ad(r))


def test_a_changed_copy_stops_the_paid_run(tmp_path, monkeypatch):
    import shutil
    copy = tmp_path / "jobops_prompt"
    shutil.copytree(jf.PROMPT_DIR, copy)
    monkeypatch.setattr(jf, "PROMPT_DIR", copy)
    assert jf.prompt_problem() is None
    target = copy / "scorer.ts.57-184.txt"
    target.write_text(target.read_text(encoding="utf-8").replace("0-100", "0-10", 1), encoding="utf-8")
    assert "differs" in jf.prompt_problem()
    (copy / "manifest.json").unlink()
    assert "missing" in jf.prompt_problem()


# --- the Re-scrape step (owner decision 2026-12-01: job-ops is the single scoring path) ----------------------------------------------------------------
RUN_START = "2026-12-01T10:00:00+00:00"


def test_a_rescrape_asks_only_ads_with_no_answer_at_all_and_never_re_pays_a_stale_one():
    c = ctx()
    stale, new, old = row("stale1", firstSeen="2026-11-01T00:00:00+00:00"), row("new1", firstSeen="2026-12-01T10:05:00+00:00"), row("old1", firstSeen="2026-11-02T00:00:00+00:00")
    # an answer stored for the stale ad under an older text: its key differs from today's, its jobId is the same
    entries = {"older-key": {"score": 61, "jobId": "stale1", "at": "2026-11-30T00:00:00+00:00", "rawHash": "x"}}
    owner_run = jf.plan([stale, new, old], entries, c, None)
    assert {r["jobId"] for _, r in owner_run["todo"]} == {"stale1", "new1", "old1"}, "an owner run asks a stale answer again"
    found = jf.plan([stale, new, old], entries, c, None, rescrape=True, run_start=RUN_START)
    assert {r["jobId"] for _, r in found["todo"]} == {"new1", "old1"} and found["staleKept"] == 1
    assert {r["jobId"] for _, r in jf.plan([stale, new, old], entries, c, None, rescrape=True, group="new", run_start=RUN_START)["todo"]} == {"new1"}
    assert {r["jobId"] for _, r in jf.plan([stale, new, old], entries, c, None, rescrape=True, group="backlog", run_start=RUN_START)["todo"]} == {"old1"}


def test_a_rescrape_step_writes_no_activity_record_and_a_cancel_stops_new_calls(tmp_path, monkeypatch):
    import ai_gate
    import ai_selection
    import pipeline_lock
    (tmp_path / "scored.json").write_text(json.dumps({"jobs": [row()]}), encoding="utf-8")
    (tmp_path / "profile.json").write_text(json.dumps(PROFILE), encoding="utf-8")
    (tmp_path / "intel.json").write_text(json.dumps(INTEL), encoding="utf-8")

    class Lock:
        def release(self):
            pass

    handlers = {}
    monkeypatch.setattr(jf.signal, "signal", lambda sig, handler: handlers.update({sig: handler}))
    monkeypatch.setattr(jf, "WRITE_RECORD", True)
    monkeypatch.setattr(pipeline_lock, "acquire", lambda: Lock())
    monkeypatch.setattr(ai_selection, "read", lambda: {"selection": {"provider": "openai", "model": "gpt-6-luna"}})
    monkeypatch.setattr(ai_gate, "load_settings", lambda: {**ai_gate.DEFAULT_SETTINGS, "allowJobopsFit": False, "runLimitUsd": 1.0, "runLimitAds": 10})
    monkeypatch.setattr(jf, "write_run_record", lambda fields: pytest.fail("the Re-scrape record carries the step; it writes none of its own"))
    args = ["--rescrape", "--scored", str(tmp_path / "scored.json"), "--profile", str(tmp_path / "profile.json"), "--intelligence", str(tmp_path / "intel.json"),
            "--store", str(tmp_path / "store.json"), "--confirm"]
    assert jf.main(args) == 0
    assert handlers, "SIGTERM is handled: the calls in flight finish and are stored"
    monkeypatch.setattr(jf, "CANCELLED", type(jf.CANCELLED)())
    next(iter(handlers.values()))(15, None)
    assert jf.CANCELLED.is_set()
    result = jf.run([("k", row())], {"k": {"system": None, "user": "p", "schema": None}}, ctx(), PROFILE, None, "openai", "gpt-6-luna", tier="flex", reask=False,
                    complete=lambda *a, **k: pytest.fail("no call starts after a cancel"))
    assert result["calls"] == 0 and result["entries"] == {} and result["waiting"] == 1, "the ad is counted as waiting, nothing was sent"


def test_a_changed_cv_text_makes_every_stored_answer_stale_never_a_rescrape_candidate():
    """The owner will add the current role's domain and the Holojob project to the profile: every stored answer then keeps its score, shows Stale, and a Re-scrape
    does not ask it again (only the owner's own run of jobops_fit.py does). Decided by `stamp` (current only under the same CV hash, prompt hash and model;
    else the newest answer of the same jobId is stamped stale) and by `plan(rescrape=True)` (any stored answer of the jobId is no candidate)."""
    old = ctx()
    ad = row("a1")
    entries = {old.key(ad): {"score": 77, "reason": "r", "jobId": "a1", "at": "2026-12-01T10:00:00+00:00", "rawHash": jf.raw_hash(ad), "model": MODEL,
                             "cvSha": old.cv["sha256"], "promptHash": jf.prompt_hash(old.cv["sha256"])}}
    before = [dict(ad)]
    assert jf.stamp(before, old, entries) == {"current": 1, "stale": 0, "none": 0} and before[0]["jobopsCurrent"] is True
    changed_profile = json.loads(json.dumps(PROFILE))
    changed_profile["resume"]["parsedData"]["skills"].append("Logistics SaaS")  # a CV text change
    new = jf.Context(changed_profile, INTEL, MODEL)
    assert new.cv["sha256"] != old.cv["sha256"]
    after = [dict(ad)]
    assert jf.stamp(after, new, entries) == {"current": 0, "stale": 1, "none": 0}
    assert after[0]["jobopsScore"] == 77 and after[0]["jobopsCurrent"] is False, "the score stays, marked stale"
    owner_run = jf.plan([ad], entries, new, None)
    assert [r["jobId"] for _, r in owner_run["todo"]] == ["a1"], "the owner's own run asks it again"
    rescrape = jf.plan([ad], entries, new, None, rescrape=True, group="backlog", run_start=RUN_START)
    assert rescrape["todo"] == [] and rescrape["staleKept"] == 1, "a Re-scrape never re-pays it"


def test_the_cv_text_carries_the_profile_settings_the_benchmark_lacked_and_nothing_else_private():
    """Owner 2026-12-06: languages, education, work authorization and the allowed locations are sent with the CV; name, contacts, salary and preferred locations never."""
    from calibration.prelabel import owner_leaks
    profile = json.loads(json.dumps(PROFILE))
    profile["basicProfile"].update({"languages": [{"language": "English", "proficiency": "C1"}, {"language": "Serbian", "proficiency": "Native"}],
                                    "workAuthorization": {"holds": [{"jurisdiction": "RS", "basis": "citizen"}], "openToSponsorship": False, "b2bAvailable": True},
                                    "allowedLocations": ["Serbia", "Germany"], "preferredLocations": ["PREFERRED-PLACE"], "salaryExpectation": "SALARY-9999"})
    profile["resume"]["parsedData"]["education"] = ["MSc Computer Science, Example University, 2012"]
    c = jf.Context(profile, INTEL, MODEL)
    for line in ("English (C1)", "Serbian (Native)", "MSc Computer Science", "right to work in RS (citizen)", "B2B contractor", "Serbia, Germany"):
        assert line in c.cv["text"], line
    assert "PREFERRED-PLACE" not in c.cv["text"] and "SALARY-9999" not in c.cv["text"]
    assert owner_leaks(c.cv["text"], profile) == []
    assert c.cv["sha256"] != ctx().cv["sha256"], "the new input makes every stored answer stale once"


def test_a_re_score_of_scored_ads_leaves_unscored_ads_alone_and_takes_the_labelled_ones_even_when_blocked():
    c = ctx()
    scored, unscored, blocked = row("s1"), row("u1"), row("b1", blockedBy=["location"])
    entries = {"k1": {"score": 70, "jobId": "s1"}, "k2": {"score": 40, "jobId": "b1"}}
    plain = jf.plan([scored, unscored, blocked], entries, c, None, only_scored=True)
    assert [r["jobId"] for _, r in plain["todo"]] == ["s1"] and plain["noAnswer"] == 1 and plain["blocked"] == 1
    forced = jf.plan([scored, unscored, blocked], entries, c, None, only_scored=True, include_ids={"b1"})
    assert sorted(r["jobId"] for _, r in forced["todo"]) == ["b1", "s1"]


# --- an ad re-listed under a new id keeps its JobOps score (owner decision 2026-12-14) ------------------------------------------------------------------
def _answer(c, ad, score=91, at="2026-12-06T22:00:00+00:00", **over):
    return {"score": score, "reason": "r", "jobId": ad["jobId"], "at": at, "rawHash": jf.raw_hash(ad), "model": MODEL, "cvSha": c.cv["sha256"],
            "promptHash": jf.prompt_hash(c.cv["sha256"]), **over}


def _stamped(rows, c, entries):
    jf.stamp(rows, c, entries)
    return [(r.get("jobopsScore"), r.get("jobopsCurrent")) for r in rows]


def test_a_relisted_ad_with_the_same_text_and_configuration_keeps_its_score_as_current():
    c, old = ctx(), row("old")
    new = {**old, "jobId": "new"}
    entries = {"k": _answer(c, old)}
    assert _stamped([new], c, entries) == [(91, True)]


def test_the_fallback_by_text_follows_the_rules_of_the_id_lookup_never_makes_a_stale_answer_current():
    """For every change of configuration the re-listed ad gets exactly what the ad under its old id gets: a changed CV, prompt or model keeps the score stamped stale."""
    c, old = ctx(), row("old")
    new = {**old, "jobId": "new"}
    changed_profile = json.loads(json.dumps(PROFILE))
    changed_profile["resume"]["parsedData"]["skills"].append("Logistics SaaS")
    cases = {
        "changed CV": (jf.Context(changed_profile, INTEL, MODEL), {}),
        "changed prompt": (c, {"promptHash": "an-older-prompt"}),
        "changed model": (ctx("openai/another"), {}),
        "no model selection": (ctx(None), {}),
    }
    for name, (context, over) in cases.items():
        entries = {"k": _answer(c, old, **over)}
        assert _stamped([dict(new)], context, entries) == _stamped([dict(old)], context, entries) == [(91, False)], name


def test_a_changed_ad_text_finds_nothing_by_text():
    c, old = ctx(), row("old")
    edited = {**old, "jobId": "new", "description": old["description"] + " A new paragraph."}
    assert _stamped([edited], c, {"k": _answer(c, old)}) == [(None, None)]


def test_the_own_id_comes_before_the_fallback_and_the_newest_answer_of_the_text_wins():
    c, old = ctx(), row("old")
    new = {**old, "jobId": "new"}
    older, newest = _answer(c, old, 70, "2026-12-01T00:00:00+00:00"), _answer(c, old, 88, "2026-12-05T00:00:00+00:00", jobId="other-id")
    assert _stamped([dict(new)], c, {"a": older, "b": newest}) == [(88, True)]
    own = _answer(c, new, 60, "2026-11-01T00:00:00+00:00", cvSha="an-older-cv")  # an answer under its own id, stale: the id lookup keeps its place
    assert _stamped([dict(new)], ctx(None), {"a": older, "b": own}) == [(60, False)]
