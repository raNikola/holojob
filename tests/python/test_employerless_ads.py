"""An ad with no employer ("Unknown": Djinni, RemoteOK, WWR, "YC Startup") is never grouped with another, followed or muted (owner brief 2026-12-10, B2)."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "python"
sys.path.insert(0, str(ROOT / "job_scoring"))
sys.path.insert(0, str(ROOT / "job_discovery"))

import company_mutes  # noqa: E402
import dedupe_jobs  # noqa: E402
import employer_key  # noqa: E402
import repost_counter as rc  # noqa: E402

TEXT = "We are hiring a product manager to own the roadmap and work with engineering every day. " * 5


def test_the_placeholder_test_is_one_definition_and_mute_refuses_it():
    for name in ("Unknown", "unknown", "  UNKNOWN ", "YC Startup", "", "!!!", None):
        assert employer_key.is_placeholder(name), name
        assert company_mutes.is_placeholder(name), name
        assert not company_mutes.is_muted(name, {"unknown", "yc startup"}), name
    assert not employer_key.is_placeholder("Acme") and company_mutes.PLACEHOLDERS == employer_key.PLACEHOLDERS


def test_two_ads_with_no_employer_are_never_the_same_posting():
    job = {"title": "Product Manager", "company": "Unknown", "description": TEXT}
    assert dedupe_jobs.posting_key(job) is None
    assert dedupe_jobs.posting_key({**job, "company": "Acme"}) is not None


def test_two_ads_with_no_employer_are_never_reposts_of_each_other():
    def ad(url, day):
        return {"firstSeen": day, "job": {"title": "Senior Product Manager", "company": "Unknown", "jobUrl": url, "datePosted": day}}
    assert rc.count_reposts({"a": ad("https://djinni.co/jobs/1", "2026-01-01"), "b": ad("https://djinni.co/jobs/2", "2026-02-01")})["groups"] == []
