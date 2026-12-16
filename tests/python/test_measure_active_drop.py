"""scripts/measure_active_drop.py: the owner-run, counts-only account of why Active shrank. On two small databases: the clock alone moves ads out of Active
(an absent ad ages past the period), a closed ad is out for its own reason, and the output carries no id, title or company."""

import importlib.util
import json
from pathlib import Path

from storage import porting
from storage.connect import connect
from storage.tx import tx

ROOT = Path(__file__).resolve().parents[2]


def _script():
    spec = importlib.util.spec_from_file_location("_measure_active_drop", ROOT / "scripts" / "measure_active_drop.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _entry(job_id, **over):
    job = {"jobId": job_id, "title": f"SECRET-TITLE-{job_id}", "company": "SECRET-CO", "location": "Nis", "jobUrl": f"https://x.example/{job_id}", "provider": "jobspy", "description": "text"}
    return {"job": job, "provider": "jobspy", "firstSeen": "2026-12-01T00:00:00Z", "lastSeen": "2026-12-16T10:00:00Z", "seenUnder": "k", "lastRunId": "r1", **over}


def _db(path, entries):
    conn = connect(path)
    with tx(conn, "write"):
        porting.BY_NAME["history"].insert(conn, {"lastImport": {"runId": "r1", "meta": {"providers": ["jobspy"]}}, "jobs": entries})
    conn.close()


def test_the_clock_alone_moves_an_absent_ad_out_and_nothing_prints_an_ad(tmp_path, capsys):
    entries = {
        "found": _entry("found"),
        "absent": _entry("absent", lastRunId="r0", absentSince="2026-12-10T00:00:00Z", lastSeen="2026-12-10T00:00:00Z"),
        "closed": _entry("closed", lastRunId="r0", closedAt="2026-12-12T00:00:00Z"),
    }
    snap, cur = tmp_path / "cutover-20261216T120000000000Z.db", tmp_path / "db" / "holojob.db"
    _db(snap, entries)
    _db(cur, entries)
    (tmp_path / "ai").mkdir()
    (tmp_path / "ai" / "settings.json").write_text(json.dumps({"activeWindowDays": 7}), encoding="utf-8")
    assert _script().main(["--snapshot", str(snap), "--data-dir", str(tmp_path), "--now", "2026-12-20T12:00:00Z"]) == 0
    out = capsys.readouterr().out
    assert "A  snapshot data, at the snapshot's time: 3 ads known, 2 in Active" in out  # found + absent (6 days old); closed is out
    assert "B  snapshot data, now: 3 ads known, 1 in Active" in out  # the absent ad is 10 days old now
    assert "A -> B (only the clock moved): 1 ads left Active" in out
    assert "B -> C (only the data moved): 0 ads left Active" in out
    assert "SECRET" not in out and "x.example" not in out


def test_without_a_snapshot_only_the_clock_is_compared_and_a_missing_file_is_said(tmp_path, capsys):
    entries = {"found": _entry("found"), "absent": _entry("absent", lastRunId="r0", absentSince="2026-12-10T00:00:00Z", lastSeen="2026-12-10T00:00:00Z")}
    cur = tmp_path / "db" / "holojob.db"
    _db(cur, entries)
    (tmp_path / "ai").mkdir()
    (tmp_path / "ai" / "settings.json").write_text(json.dumps({"activeWindowDays": 7}), encoding="utf-8")
    argv = ["--snapshot", str(tmp_path / "gone.db"), "--data-dir", str(tmp_path), "--then", "2026-12-16T12:00:00Z", "--now", "2026-12-20T12:00:00Z"]
    assert _script().main(argv) == 0
    out = capsys.readouterr().out
    assert "does not exist" in out and "Then -> now (only the clock moved" in out and "1 ads left Active" in out
    assert "SECRET" not in out
