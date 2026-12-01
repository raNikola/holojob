"""Benchmark fit comparison: what leaves the server (synthetic data only; no model, no data/ access)."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import measure_bench_fit as mbf  # noqa: E402
from calibration.bench_fit import adapters as ad  # noqa: E402

OWNER = {"basicProfile": {"fullName": "Jovana Testic", "email": "jovana.testic@example.org", "phone": "+381 64 123 4567"},
         "resume": {"parsedData": {"links": ["https://jovana-testic.example.org"]}}}


def _row():
    return {"jobId": "x1", "title": "Senior Product Manager", "company": "Acme", "location": "Remote",
            "description": "<p>Own the roadmap.</p> Questions: hr@acme.example, +44 20 7946 0958. Ping Jovana Testic at jovana.testic@example.org",
            "notes": "OWNER-NOTE-SECRET", "extraLinks": ["https://owner-only.example/link"], "sourceUrl": "https://owner-only.example/src",
            "matchScore": 77, "fitReason": "FITREASON-SENTINEL"}


def test_an_ad_carries_public_fields_only_and_no_contact_or_owner_identifier():
    from redact import identity_of
    out = mbf.ad_of(_row(), identity_of(OWNER))
    assert set(out) == {"title", "company", "location", "description", "truncated", "hash"}
    sent = " ".join(str(v) for v in out.values())
    for leaked in ("hr@acme.example", "7946", "jovana.testic@example.org", "Jovana Testic", "<p>"):
        assert leaked not in sent


@pytest.mark.skipif(not (ad.BENCH / "jobsync").is_dir(), reason="benchmark clones not on this machine")
def test_no_request_of_any_candidate_holds_owner_only_fields_or_identifiers():
    from calibration.prelabel import owner_leaks
    from redact import identity_of
    cv = {"text": "Current role:\n  Product Manager", "location": "Nis, Serbia · relocation: abroad · work mode: remote", "focus": {"job_titles": ["Product Manager"], "seniority": "senior", "summary": "s", "key_skills": ["a"]},
          "skills": ["a"]}
    a = mbf.ad_of(_row(), identity_of(OWNER))
    for c in ad.CANDIDATES:
        r = ad.REQUEST[c](cv, a)
        text = (r["system"] or "") + r["user"]
        for owner_only in ("OWNER-NOTE-SECRET", "owner-only.example", "FITREASON-SENTINEL"):
            assert owner_only not in text, (c, owner_only)
        assert owner_leaks(text, OWNER) == [], c


def test_a_paid_run_needs_confirm_and_a_cap():
    assert mbf.main(["run", "--candidate", "jobsync"]) == 2
    assert mbf.main(["run", "--candidate", "jobsync", "--confirm"]) == 2
    assert mbf.main(["run", "--candidate", "jobsync", "--max-usd", "0.1"]) == 2
