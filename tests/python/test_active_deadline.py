"""A deadline that has not passed keeps an ad in Active (owner decision 2026-12-18): the Python mirror of `composeJobList` (scripts/measure_active_drop.py) gives the same
membership as the screen's rule on the shared cases of tests/fixtures/active-deadline.json."""

import importlib.util
import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "tests" / "fixtures" / "active-deadline.json").read_text(encoding="utf-8"))
NOW = datetime.fromisoformat(CASES["now"].replace("Z", "+00:00"))


def _script():
    spec = importlib.util.spec_from_file_location("_measure_active_drop", ROOT / "scripts" / "measure_active_drop.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _at(days):
    return (NOW + timedelta(days=days)).isoformat()


def _data():
    rows = [{"jobId": ad["id"], "class": ad["class"], "title": ad["id"], "company": "Acme", "jobUrl": f"https://x.example/{ad['id']}", "provider": ad.get("provider", "jobspy"),
             "copyGroup": ad.get("copyGroup"), "firstSeen": _at(-ad.get("firstSeenDaysAgo", ad["seenDaysAgo"])), "lastSeen": _at(-ad["seenDaysAgo"]),
             "expiresAt": None if ad["deadlineInDays"] is None else _at(ad["deadlineInDays"])} for ad in CASES["ads"]]
    return {"rows": rows, "state": {}, "applied": {ad["id"] for ad in CASES["ads"] if ad.get("applied")}}


@pytest.fixture(scope="module")
def verdict():
    return _script().membership(_data(), NOW.timestamp(), CASES["windowDays"])


@pytest.mark.parametrize("ad", CASES["ads"], ids=lambda ad: ad["id"])
def test_membership_is_the_screens(ad, verdict):
    assert (verdict[ad["id"]] == "active") is ad["active"]


def test_the_owner_count_script_prints_counts_only(tmp_path, capsys):
    from storage import porting  # noqa: PLC0415
    from storage.connect import connect  # noqa: PLC0415
    from storage.tx import tx  # noqa: PLC0415

    def entry(job_id, **job):
        ad = {"jobId": job_id, "title": f"SECRET-TITLE-{job_id}", "company": "SECRET-CO", "jobUrl": f"https://x.example/{job_id}", "provider": "infostud", **job}
        return {"job": ad, "provider": "infostud", "firstSeen": _at(-30), "lastSeen": _at(-30), "absentSince": _at(-29), "seenUnder": "k", "lastRunId": "r0"}

    conn = connect(tmp_path / "db" / "holojob.db")
    with tx(conn, "write"):
        porting.BY_NAME["history"].insert(conn, {"lastImport": {"runId": "r1", "meta": {"providers": ["infostud"]}},
                                                 "jobs": {"later": entry("later", expiresAt=_at(40)), "plain": entry("plain")}})
    conn.close()
    spec = importlib.util.spec_from_file_location("_measure_deadline_hold", ROOT / "scripts" / "measure_deadline_hold.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.main(["--data-dir", str(tmp_path), "--now", CASES["now"]]) == 0
    out = capsys.readouterr().out
    assert "1 with a known deadline, 1 of them not passed (1 more than 14 days ahead)" in out
    assert "In Active without the rule: 0; with it: 1." in out and "Ads the rule keeps in Active: 1 " in out
    assert "SECRET" not in out and "x.example" not in out
