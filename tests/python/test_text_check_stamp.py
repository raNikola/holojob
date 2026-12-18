"""The per-ad text-check stamp (`textCheck`, owner brief 2026-11-27 item 2). What would hurt: a stamp that disagrees with the run tally the owner reads, a stamp that
survives a text it never read (a pasted text, a replaced one), a stamp that reaches a fingerprint or key (a paid re-read of every stamped ad), or one that
changes what is kept. Every path is under tmp_path."""

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))

import job_derived  # noqa: E402
import job_history as jh  # noqa: E402
import description_overlay  # noqa: E402
import pasted_descriptions  # noqa: E402
from dedupe_jobs import posting_key  # noqa: E402
from job_fingerprint import job_fingerprint  # noqa: E402
from match_engine import fit3  # noqa: E402
from providers import role_filter  # noqa: E402
from ledger_io import cut_over_ledger

PHRASE = "You will act as the Product Owner of our platform."
NOW = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc).isoformat()


def ad(title, description, job_id="a1"):
    return {"jobId": job_id, "provider": "jobspy", "title": title, "company": "Acme", "location": "Berlin", "description": description, "jobUrl": f"https://x/{job_id}"}


def apply(ledger, job, pasted=None):
    return jh.apply_run(ledger, [job], now=NOW, providers_returned={"jobspy": 1}, key="k", role_key=posting_key, pasted=pasted)


def test_the_stamps_equal_the_tally_and_a_re_evaluation_removes_a_stale_one():
    cases = [("Implementation Lead", PHRASE), ("Implementation Lead", ""), ("Implementation Lead", "Onboarding and rollouts."), ("Product Owner", "anything"),
             ("Account Manager", PHRASE), ("Implementation Lead", "   ")]
    jobs = [ad(title, text, f"j{i}") for i, (title, text) in enumerate(cases)]
    jobs[3]["textCheck"] = role_filter.KEPT_BY_TEXT  # a stale stamp on an ad that now matches by title
    role_filter.begin_text_check("s")
    reasons = [role_filter.assess_job(job) for job in jobs]
    role_filter.begin_text_check(None)
    counts = role_filter.text_check_counts("s")
    stamps = [job.get("textCheck") for job, reason in zip(jobs, reasons) if reason is None]
    assert stamps.count(role_filter.KEPT_BY_TEXT) == counts["keptByText"] == 1
    assert stamps.count(role_filter.KEPT_NO_TEXT) == counts["keptNoText"] == 2
    assert all(job.get("textCheck") is None for job, reason in zip(jobs, reasons) if reason is not None)  # a dropped ad is not stamped
    assert jobs[3].get("textCheck") is None  # the title match lost the stale stamp
    assert reasons == [role_filter.role_drop_reason(t, "", (), d) for t, d in cases]  # the decision itself is the one it always was


def test_the_stamp_is_in_no_fingerprint_and_no_class_key():
    plain, stamped = ad("Implementation Lead", PHRASE), {**ad("Implementation Lead", PHRASE), "textCheck": "keptByText"}
    assert job_fingerprint(plain) == job_fingerprint(stamped)
    assert fit3.classification_key(plain, {}, []) == fit3.classification_key(stamped, {}, [])


def test_the_three_places_that_spell_the_field_agree():
    assert role_filter.TEXT_CHECK_FIELD == jh.TEXT_CHECK_FIELD == "textCheck"
    assert job_derived.TEXT_CHECK_VALUES == (role_filter.KEPT_BY_TEXT, role_filter.KEPT_NO_TEXT)
    overlaid = description_overlay.effective({"jobId": "a1", "textCheck": "keptByText", "description": "x"}, {"a1": {"text": "mine"}})
    assert "textCheck" not in overlaid


def test_the_ledger_keeps_the_stamp_of_the_text_it_keeps_and_drops_it_for_a_text_it_did_not_check():
    ledger = jh.empty_ledger() if hasattr(jh, "empty_ledger") else {"jobs": {}}
    first = ad("Implementation Lead", PHRASE)
    role_filter.assess_job(first)
    apply(ledger, first)
    assert ledger["jobs"]["a1"]["job"]["textCheck"] == "keptByText"
    # Found again with an empty text: the stored full text stays, so the stamp it earned stays (the new empty text is not what is kept).
    again = ad("Implementation Lead", "")
    role_filter.assess_job(again)
    assert again["textCheck"] == "keptNoText"
    out, _ = apply(ledger, again)
    assert ledger["jobs"]["a1"]["job"]["description"] == PHRASE and ledger["jobs"]["a1"]["job"]["textCheck"] == "keptByText"
    assert out[0]["textCheck"] == "keptByText"
    # Found again with a new text that matches by title: the stamp is gone.
    matched = ad("Product Owner", "A different text, long enough to replace the stored one entirely. " * 5)
    role_filter.assess_job(matched)
    apply(ledger, matched)
    assert "textCheck" not in ledger["jobs"]["a1"]["job"]


def test_a_pasted_or_employer_text_clears_the_stamp_everywhere_it_is_read(tmp_path):
    ledger = {"jobs": {}}
    job = ad("Implementation Lead", PHRASE)
    role_filter.assess_job(job)
    out, _ = apply(ledger, job, pasted={"a1": {"text": "The owner's own text."}})
    assert "textCheck" not in ledger["jobs"]["a1"]["job"] and "textCheck" not in out[0]
    row = {"jobId": "a1", "description": PHRASE, "textCheck": "keptByText"}
    assert pasted_descriptions.apply([row], ads={"a1": {"text": "mine"}}) == 1 and "textCheck" not in row
    # The read-time answer: a stamp stored before the owner pasted is not shown for the owner's text.
    data = tmp_path / "data" / "jobs"
    data.mkdir(parents=True)
    (data / "job_history.json").write_text(json.dumps({"jobs": {"a1": {"firstSeen": "2026-11-01", "job": {**ad("Implementation Lead", PHRASE), "textCheck": "keptByText"}}}}))
    cut_over_ledger(data / "job_history.json")
    assert job_derived.derived(tmp_path, "a1")["textCheck"] == "keptByText"
    (data / "pasted_descriptions.json").write_text(json.dumps({"ads": {"a1": {"text": "Mine.", "pastedAt": "2026-11-27"}}}))
    assert job_derived.derived(tmp_path, "a1")["textCheck"] is None
