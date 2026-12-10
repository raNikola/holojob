"""The production fit assessment (P3, owner decisions 2026-11-30): answer keys and staleness, candidate selection, limits as stop points, the one standard
re-ask of a flex-unavailable call, and the stamp the list's tiers read. Synthetic data only; no network, nothing under the real data dir.
"""

from __future__ import annotations

import pytest

import fit_assess
import run_budget
from llm_client import FlexUnavailable, GuardrailRefused
from calibration import fit_p3

ROLES, COMPS, DOMAINS = fit_p3.lists()
TARGET = next(n for n, c in ROLES.items() if c == "target")
OTHER = next(n for n, c in ROLES.items() if c == "other")
AD = "We need someone to own the product roadmap. Requires stakeholder management. Requires discovery. Requires analytics. Senior role."
PROFILE = {"basicProfile": {"fullName": "Zorka Qwertic", "email": "zorka@example.test", "phone": "+381 64 555 0199"},
           "resume": {"parsedData": {"experienceDetail": [{"title": "Product Lead", "start": "2020", "end": "2024", "bullets": ["Owned the roadmap"]}],
                                     "links": []}}}
INTEL = {"candidateSummary": {"seniorityLevel": "senior"}, "roleStrategy": {"primaryTargetRoles": ["Product Manager"]}}


def ctx():
    return fit_assess.Context(PROFILE, INTEL, None)


def row(job_id="a1", **over):
    return {"jobId": job_id, "title": "Product Manager", "description": AD, "llmFacts": {"seniority": "senior"}, **over}


def reply(role=TARGET, statuses=("shown", "shown", "shown")):
    ids = [c["id"] for c in COMPS[:3]]
    quotes = ["stakeholder management", "discovery", "analytics"]
    return {"function": {"role": role, "quote": "own the product roadmap"}, "title": {"role": "Other", "quote": ""},
            "competencies": [{"id": i, "mark": "core", "quote": q, "status": s, "evidence": "H1.1" if s in ("shown", "transferable") else None}
                             for i, q, s in zip(ids, quotes, statuses)],
            "transfer": {"value": "direct", "quote": "own the product roadmap"}, "interests": {"value": "unclear", "quote": ""},
            "ad_level": {"value": "senior", "quote": "Senior role"}, "ad_domain": {"value": None, "quote": ""}}


# --- keys and staleness ----------------------------------------------------------------------------------------------------------------------------
def test_the_key_follows_the_ad_text_only():
    assert fit_assess.ad_key(row("a1")) == fit_assess.ad_key(row("b2", company="Other Co"))  # same text, same answer
    assert fit_assess.ad_key(row("a1")) != fit_assess.ad_key(row("a1", description=AD + " Remote."))


def test_an_answer_is_current_only_under_the_same_profile_and_prompt():
    c = ctx()
    entry = {"reply": reply(), "profileSha": c.block["sha256"], "promptVersion": c.version}
    assert fit_assess.is_current(entry, c.block["sha256"], c.version)
    assert not fit_assess.is_current({**entry, "profileSha": "other"}, c.block["sha256"], c.version)
    assert not fit_assess.is_current({**entry, "promptVersion": "other"}, c.block["sha256"], c.version)


def test_a_profile_change_changes_the_profile_hash():
    a = fit_assess.Context(PROFILE, INTEL, None).block["sha256"]
    b = fit_assess.Context(PROFILE, {**INTEL, "roleStrategy": {"primaryTargetRoles": ["Product Owner"]}}, None).block["sha256"]
    assert a != b


# --- candidate selection ---------------------------------------------------------------------------------------------------------------------------
def test_plan_asks_only_for_read_unblocked_ads_without_a_current_answer():
    c = ctx()
    current = row("cur", description=AD + " One.")
    stale = row("old", description=AD + " Two.")
    entries = {fit_assess.ad_key(current): {"reply": reply(), "profileSha": c.block["sha256"], "promptVersion": c.version},
               fit_assess.ad_key(stale): {"reply": reply(), "profileSha": "earlier", "promptVersion": c.version}}
    rows = [current, stale, row("new", description=AD + " Three."), row("dup", description=AD + " Three."),
            row("unread", description=AD + " Four.", llmFacts=None), row("blocked", description=AD + " Five."),
            row("empty", description=""), row("closed", description=AD + " Six.", isClosed=True)]
    prior = {"blocked": {"blockedBy": [{"kind": "language"}]}}
    out = fit_assess.plan(rows, entries, c.block["sha256"], c.version, prior)
    assert [r["jobId"] for _, r in out["todo"]] == ["old", "new"]  # the stale one is asked again; one call per ad text
    assert (out["current"], out["stale"], out["notRead"], out["blocked"], out["noText"], out["skipped"]) == (1, 1, 1, 1, 1, 1)


def test_the_fit_backlog_offers_every_active_tier_but_blocked():
    ledger = {i: {"job": {"description": "x"}} for i in ("s", "w", "n", "b")}
    active = [{"id": "s", "group": "strong"}, {"id": "w", "group": "weak"}, {"id": "n", "group": "notRead"}, {"id": "b", "group": "blocked"}]
    args = dict(ledger=ledger, list_ids=set(), excluded_ids=set(), has_text=lambda i, e: True)
    assert run_budget.backlog_candidates(active, **args) == ["s"]  # rule A unchanged without the fit
    assert run_budget.backlog_candidates(active, **args, tiers=run_budget.FIT_BACKLOG_TIERS) == ["s", "w", "n"]


# --- the paid run: limits and the flex re-ask -------------------------------------------------------------------------------------------------------
class Guard:
    def __init__(self, n=99):
        self.n, self.reserved = n, 0

    def reserve(self, prompt):
        if self.reserved >= self.n:
            raise GuardrailRefused("the next call could pass the $0.05 cap")
        self.reserved += 1
        return 0.0

    def release(self, worst):
        pass


def send_of(n):
    rows = [row(f"j{i}", description=AD + f" Ad {i}.") for i in range(n)]
    return [(fit_assess.ad_key(r), r) for r in rows], {fit_assess.ad_key(r): f"prompt {i}" for i, r in enumerate(rows)}


def test_a_flex_unavailable_call_is_asked_once_at_standard_when_allowed():
    send, prompts = send_of(1)
    tiers = []

    def complete(prompt, schema=None, model=None, provider=None, service_tier=None):
        tiers.append(service_tier)
        if service_tier == "flex":
            raise FlexUnavailable("flex processing is unavailable right now (HTTP 429, no charge)")
        return reply()

    out = fit_assess.run(send, prompts, PROFILE, Guard(), "openai", "m", profile_sha="p", version="v", tier="flex", reask=True, workers=1, complete=complete)
    assert tiers == ["flex", "standard"]
    assert (out["flexUnavailable"], out["reasked"], out["reaskedOk"], len(out["entries"])) == (1, 1, 1, 1)


def test_without_the_setting_a_flex_unavailable_call_is_never_asked_at_standard():
    send, prompts = send_of(1)
    tiers = []

    def complete(prompt, schema=None, model=None, provider=None, service_tier=None):
        tiers.append(service_tier)
        raise FlexUnavailable("flex processing is unavailable right now (HTTP 503, no charge)")

    out = fit_assess.run(send, prompts, PROFILE, Guard(), "openai", "m", profile_sha="p", version="v", tier="flex", reask=False, workers=1, complete=complete)
    assert tiers == ["flex"] and out["reasked"] == 0 and not out["entries"] and out["failed"] == {"FlexUnavailable": 1}


def test_the_re_ask_counts_against_the_same_limit():
    send, prompts = send_of(1)

    def complete(prompt, schema=None, model=None, provider=None, service_tier=None):
        if service_tier == "flex":
            raise FlexUnavailable("flex processing is unavailable right now (HTTP 429, no charge)")
        return reply()

    out = fit_assess.run(send, prompts, PROFILE, Guard(n=1), "openai", "m", profile_sha="p", version="v", tier="flex", reask=True, workers=1, complete=complete)
    assert not out["entries"] and out["stopped"] and run_budget.stop_code(out["stopped"]) == run_budget.STOP_RUN_USD


def test_a_limit_stops_the_run_and_says_how_many_wait():
    send, prompts = send_of(5)
    out = fit_assess.run(send, prompts, PROFILE, Guard(n=2), "openai", "m", profile_sha="p", version="v", tier="standard", reask=False, workers=1,
                         complete=lambda *a, **k: reply())
    assert len(out["entries"]) == 2 and out["waiting"] == 3 and run_budget.stop_code(out["stopped"]) == run_budget.STOP_RUN_USD


def test_three_failures_in_a_row_stop_the_run():
    send, prompts = send_of(6)

    def complete(*a, **k):
        raise RuntimeError("provider down")

    out = fit_assess.run(send, prompts, PROFILE, Guard(), "openai", "m", profile_sha="p", version="v", tier="standard", reask=False, workers=1, complete=complete)
    assert run_budget.stop_code(out["stopped"]) == run_budget.STOP_FAILURES and out["waiting"] == 3


def test_the_owner_identifier_in_a_prompt_is_never_sent():
    send, prompts = send_of(1)
    key = send[0][0]
    prompts[key] += " write to zorka@example.test"
    sent = []
    out = fit_assess.run(send, prompts, PROFILE, Guard(), "openai", "m", profile_sha="p", version="v", tier="standard", reask=False, workers=1,
                         complete=lambda *a, **k: sent.append(1) or reply())
    assert not sent and out["failed"].get("privacyRefused") == 1


def test_a_paid_answer_is_current_on_the_next_plan_and_stamp(tmp_path):
    # Regression 2026-11-30: run() stored answers without profileSha / promptVersion, so all 960 paid answers read as stale and the next run would
    # have asked (and paid) for every one of them again. The whole write path: answer -> store on disk -> read back -> plan and stamp.
    c = ctx()
    send, prompts = send_of(3)
    out = fit_assess.run(send, prompts, PROFILE, Guard(), "openai", "m", profile_sha=c.block["sha256"], version=c.version, tier="standard",
                         reask=False, workers=1, complete=lambda *a, **k: reply())
    store = tmp_path / "fit-assessments.json"
    assert fit_assess.merge_into_store(store, out["entries"]) == 3
    entries = fit_assess.read_store(store)
    rows = [r for _, r in send]
    again = fit_assess.plan(rows, entries, c.block["sha256"], c.version, {})
    assert (again["todo"], again["current"], again["stale"]) == ([], 3, 0)
    counts = fit_assess.stamp(rows, fit_assess.Context(PROFILE, INTEL, None), entries)  # a fresh context, as a later scoring run builds it
    assert counts["current"] == 3 and all(r["fitCurrent"] is True for r in rows)


def test_a_legacy_answer_is_re_keyed_only_when_asked_after_the_last_input_change():
    from datetime import datetime, timezone
    changed = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
    entries = {"after": {"reply": reply(), "at": "2026-11-30T13:00:00+00:00"},
               "before": {"reply": reply(), "at": "2026-11-30T11:00:00+00:00"},
               "keyed": {"reply": reply(), "at": "2026-11-30T13:00:00+00:00", "profileSha": "old", "promptVersion": "old"},
               "no-reply": {"at": "2026-11-30T13:00:00+00:00"}, "no-time": {"reply": reply(), "at": "later"}}
    out, counts = fit_assess.restamp_legacy(entries, "sha", "ver", changed)
    assert set(out) == {"after"} and out["after"]["profileSha"] == "sha" and out["after"]["promptVersion"] == "ver"
    assert counts == {"restamped": 1, "alreadyKeyed": 1, "askedBeforeAChange": 1, "unusable": 2}
    assert "profileSha" not in entries["after"]  # the input is not changed in place


# --- the stamp the tiers read ------------------------------------------------------------------------------------------------------------------------
def test_the_stamp_gives_the_tier_and_marks_a_stale_answer():
    c = ctx()
    current, stale, none = row("cur", description=AD + " One."), row("old", description=AD + " Two."), row("none", description=AD + " Three.")
    entries = {fit_assess.ad_key(current): {"reply": reply(), "profileSha": c.block["sha256"], "promptVersion": c.version, "at": "t"},
               fit_assess.ad_key(stale): {"reply": reply(), "profileSha": "earlier", "promptVersion": c.version, "at": "t"}}
    counts = fit_assess.stamp([current, stale, none], c, entries)
    assert current["fitTier"] in ("strong", "possible") and current["fitCurrent"] is True
    assert stale["fitCurrent"] is False and "fitTier" not in none
    assert counts["current"] == 1 and counts["stale"] == 1 and counts["none"] == 1


def test_the_stamp_carries_the_code_computed_coverage_and_track_the_list_ranks_by():
    from calibration import fit_p3
    c = ctx()
    target, other = row("tg", description=AD + " Cov."), row("ot", description=AD + " Trk.")
    entries = {fit_assess.ad_key(target): {"reply": reply(), "profileSha": c.block["sha256"], "promptVersion": c.version},
               fit_assess.ad_key(other): {"reply": reply(role=OTHER), "profileSha": c.block["sha256"], "promptVersion": c.version}}
    fit_assess.stamp([target, other], c, entries)
    ratings, _ = fit_assess.assess(target, entries[fit_assess.ad_key(target)], c)
    expected = fit_p3.coverage(ratings["C"])
    assert target["fitCoverage"]["value"] == expected["coverage"] and target["fitCoverage"]["core"] == expected["core"]
    assert target["fitTrack"] == "core" and other["fitTrack"] == "different"
    # an answer that is gone leaves no coverage behind
    fit_assess.stamp([target], c, {})
    assert "fitCoverage" not in target and "fitTrack" not in target


def test_a_stored_role_class_is_no_second_opinion_for_p3():
    """Owner decision 2026-12-10: the role class is retired and nothing reads it, so P3 reads the same answer the same way with or without one."""
    c = ctx()
    classed, alone = row("cl", description=AD + " A.", roleClass="other"), row("al", description=AD + " B.")
    entries = {fit_assess.ad_key(r): {"reply": reply(role=OTHER), "profileSha": c.block["sha256"], "promptVersion": c.version} for r in (classed, alone)}
    fit_assess.stamp([classed, alone], c, entries)
    assert classed["fitCategory"] == alone["fitCategory"] == "Possible"
    assert classed["fitSecondOpinion"] == alone["fitSecondOpinion"] == "pending"


def test_p3_gives_no_role_class_and_drops_one_it_gave_before():
    """Owner decision 2026-12-01: P3 influences nothing. Its stamp gives no class, removes a class an earlier stamp took from P3, and keeps a Fit 3 one."""
    c = ctx()
    bare = row("bare", description=AD + " C.")
    classed = row("cls", description=AD + " D.", roleClass="adjacent", roleName="Project Manager")
    from_p3 = row("old", description=AD + " E.", roleClass="target", roleName="Product Manager", roleClassSource="fit")
    entries = {fit_assess.ad_key(r): {"reply": reply(), "profileSha": c.block["sha256"], "promptVersion": c.version} for r in (bare, classed, from_p3)}
    fit_assess.stamp([bare, classed, from_p3], c, entries)
    assert "roleClass" not in bare and "roleClassSource" not in bare
    assert classed["roleClass"] == "adjacent" and "roleClassSource" not in classed
    assert "roleClass" not in from_p3 and "roleClassSource" not in from_p3
    assert bare["fitCategory"]  # the old category is still stamped, for Job Details only


def test_no_paid_p3_call_whatever_the_stored_switch_says(monkeypatch):
    """Owner decision 2026-12-01: P3 is retired; a stored allowFitAssessment true sends nothing."""
    import ai_gate
    assert ai_gate.fit_assessment_allowed({**ai_gate.DEFAULT_SETTINGS, "allowFitAssessment": True}) is False
    assert ai_gate.validate_settings({"allowFitAssessment": True})[1] == []  # still accepted (older images' files and commands keep working)


# --- hand-entered jobs and the single-ad scoring paths (2026-11-30) ------------------------------------------------------------------------------
def test_a_hand_entered_job_is_assessed_without_a_reading():
    c = ctx()
    manual = row("manual-1", description=AD + " Hand.", llmFacts=None, manualEntry=True)
    unread = row("d1", description=AD + " Disc.", llmFacts=None)
    out = fit_assess.plan([manual, unread], {}, c.block["sha256"], c.version, {})
    assert [r["jobId"] for _, r in out["todo"]] == ["manual-1"] and out["notRead"] == 1


def test_stamp_quietly_reads_nothing_without_a_store_and_never_raises():
    rows = [row("a", description=AD + " Q.")]
    assert fit_assess.stamp_quietly(rows, INTEL, PROFILE) is None and "fitCategory" not in rows[0]  # no store (conftest: a temp path)
    fit_assess.store_path().write_text("not json")
    assert fit_assess.stamp_quietly(rows, INTEL, PROFILE) is None  # unreadable store: nothing stamped, no exception


def test_stamp_quietly_stamps_a_stored_answer_and_leaves_others_not_read(monkeypatch):
    import profile_enrichment
    monkeypatch.setattr(profile_enrichment, "load", lambda *a, **k: None)
    c = ctx()
    known, unknown = row("k", description=AD + " K."), row("u", description=AD + " U.")
    fit_assess.merge_into_store(fit_assess.store_path(), {fit_assess.ad_key(known): {"reply": reply(), "profileSha": c.block["sha256"],
                                                                                    "promptVersion": c.version}})
    counts = fit_assess.stamp_quietly([known, unknown], INTEL, PROFILE)
    assert counts["current"] == 1 and counts["none"] == 1
    assert known["fitCategory"] in ("Excellent", "Strong", "Possible") and "fitCategory" not in unknown


@pytest.mark.parametrize("category,tier", [("Excellent", "strong"), ("Strong", "strong"), ("Possible", "possible"), ("Weak", "weak"), ("Irrelevant", "weak")])
def test_the_tier_of_each_category(category, tier):
    assert fit_assess.TIER_OF[category] == tier
