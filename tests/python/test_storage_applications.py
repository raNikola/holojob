"""Stage 6: the application tracker (applications.json, settings.json) as master in the database: exact import, mirrored columns equal the stored fields, the
rollback gives back a verified file, and nothing outside the access layer opens the tracker's files by name. Temp data only."""

import json
import re
from pathlib import Path

import pytest

from storage import cutover, master, storage_config as sc
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]


def _app(n, job="j1"):
    return {"id": f"app-{n:016x}", "createdAt": f"2026-11-0{n}T10:00:00.000Z", "origin": "user", "posting": {"jobId": job, "title": "PM"}, "attempt": {"channel": "x"}, "legacy": None,
            "events": [{"id": f"app-{n:016x}:1", "seq": 1, "type": "applied", "at": f"2026-11-0{n}T10:00:00.000Z", "date": "2026-11-03", "source": "user", "data": {}},
                       {"id": f"app-{n:016x}:2", "seq": 2, "type": "note_added", "at": f"2026-11-0{n}T11:00:00.000Z", "data": {"text": "n"}}]}


@pytest.fixture
def data(tmp_path, monkeypatch):
    data = tmp_path / "data"
    (data / "applications").mkdir(parents=True)
    (data / "jobs").mkdir()
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(data / "jobs" / ".pipeline.lock"))
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)
    return data


def test_exact_import_columns_and_rollback(data):
    doc = {"version": 1, "updatedAt": "2026-11-03T12:00:00.000Z", "requests": {"r1": "app-0000000000000001"}, "applications": {a["id"]: a for a in (_app(1), _app(2, "j2"))}}
    settings = {"trackingEnabled": True, "stages": ["a", "b"], "changes": []}
    (data / "applications" / "applications.json").write_text(json.dumps(doc))
    (data / "applications" / "settings.json").write_text(json.dumps(settings))
    cutover.cutover(data, "applications")
    cutover.cutover(data, "application_settings")
    assert master.read(data, "applications") == doc and master.read(data, "application_settings") == settings
    conn = connect(sc.database_path(data), read_only=True)
    assert conn.execute("SELECT COUNT(*) FROM application_events").fetchone()[0] == 4
    # the mirrored columns equal the stored fields
    for app_id, job_id, created, record in conn.execute("SELECT application_id, job_id, created_at, record_json FROM applications"):
        stored = json.loads(record)
        assert (app_id, job_id, created) == (stored["id"], stored["posting"]["jobId"], stored["createdAt"]) and "events" not in stored
    for event_id, at, kind, event in conn.execute("SELECT event_id, at, type, event_json FROM application_events"):
        stored = json.loads(event)
        assert (event_id, at, kind) == (stored["id"], stored["at"], stored["type"])
    conn.close()
    assert cutover.rollback_check(data, "applications")["verified"]["ok"] is True
    cutover.rollback(data, "applications")
    assert json.loads((data / "applications" / "applications.json").read_text()) == doc and sc.backend(data, "applications") == "json"


def test_an_event_log_with_a_gap_is_refused_at_the_cutover(data):
    app = _app(1)
    app["events"][1]["seq"] = 3
    (data / "applications" / "applications.json").write_text(json.dumps({"version": 1, "updatedAt": None, "requests": {}, "applications": {app["id"]: app}}))
    with pytest.raises(cutover.CutoverRefused, match="out of sequence"):
        cutover.cutover(data, "applications")
    assert sc.backend(data, "applications") == "json"


NAMES = re.compile(r"applications/(applications|settings)\.json|'applications\.json'|\"applications\.json\"|applications\.json'")
ACCESS = re.compile(r"read_text|read_bytes|open\(|readFileSync|writeFileSync|existsSync|json\.loads|write_text|statSync|copyFile|\.exists\(\)")
REVIEWED = {
    "scripts/application-store.js", "scripts/master-store.js", "scripts/backup-handler.js", "scripts/job-list.js", "scripts/export-application-job-ids.js",
    "scripts/export-applications-snapshot.js",  # the owner's one-off file snapshot of the store folder
    "python/job_discovery/older_key_retention.py",  # reads the hash through _master_store_sha first
}


def test_no_other_line_opens_the_tracker_files_by_name():
    offenders = []
    for base in ("python", "scripts"):
        for path in (ROOT / base).rglob("*"):
            rel = str(path.relative_to(ROOT))
            if path.suffix not in (".py", ".js", ".mjs") or rel in REVIEWED or "node_modules" in rel or rel.startswith(("python/calibration/", "scripts/measure", "scripts/analyze", "scripts/check_ceiling", "scripts/coverage_check", "scripts/harvest_ats", "scripts/storage_")):
                continue
            for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                code = line.split("#")[0] if path.suffix == ".py" else line.split(" //")[0]
                if NAMES.search(code) and ACCESS.search(code) and not code.strip().startswith("*"):
                    offenders.append(f"{rel}:{number}")
    assert not offenders, "these open the tracker files directly (go through application-store.js / master-store.js): " + ", ".join(offenders)
