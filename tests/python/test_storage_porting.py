"""Stage 1: the importer, verifier and exporter on SYNTHETIC data in a temp folder (never the real data folder).

Invariants: what goes in comes out equal (every store, per row, order and non-row parts), a changed or lost row is named by id, a bad
source refuses the import, the JSON files are never changed, nothing is overwritten, and the private modes hold."""

import json
import os
import stat

import pytest

from storage import porting
from storage.connect import connect


def _write(path, doc):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(doc if isinstance(doc, str) else json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")


@pytest.fixture
def data(tmp_path):
    d = tmp_path / "data"
    jobs = d / "jobs"
    _write(jobs / "scored_jobs.json", {"meta": {"generatedAt": "2026-12-01T00:00:00Z", "scoringVersion": "1.7", "weights": {"a": 0.5}}, "jobs": [
        {"jobId": "j2", "title": "Product Manager – Niš", "jobUrl": "HTTPS://x.example/2", "description": "Ünïcode ad text", "llmFacts": {"_fingerprint": "f1", "seniority": "senior"},
         "matchScore": 71.5, "isRemote": True, "jobopsScore": 80, "blockedBy": [], "extra": {"z": 1, "a": [1, 2]}},
        {"jobId": "j1", "title": "Other", "company": "Acme", "description": None, "matchScore": None},
        {"jobId": "j3", "title": "No facts", "description": "", "llmFacts": "odd shape"},
    ]})
    _write(jobs / "discovered_jobs.json", {"meta": {"runId": "r1"}, "jobs": [{"jobId": "d1", "title": "T", "description": "x"}]})
    _write(jobs / "manual_jobs.json", {"jobs": [{"jobId": "manual-1", "title": "M", "description": "d", "manualEntry": True}], "deleted": ["manual-0"]})
    _write(jobs / "job_history.json", {"version": 1, "updatedAt": "2026-12-01", "lastImport": {"runId": "r1", "meta": {"k": 1}}, "sourceRuns": {"p": {"b": [{"runId": "r1"}]}},
                                       "jobs": {"b": {"firstSeen": "a", "lastSeen": "b", "closedAt": None, "absentRuns": 2, "job": {"jobId": "b"}}, "a": {"firstSeen": "a", "lastSeen": "b"}}})
    _write(jobs / "filtered_ads.json", {"version": 1, "appliedRuns": ["r1"], "ads": {"f1": {"reason": "title_not_matched", "timesSeen": 2}}})
    _write(jobs / "job-state.json", {"version": 1, "updatedAt": None, "jobs": {"url:https://x/1": {"jobId": "j1", "status": "saved", "statusAt": None, "keep": True}}})
    _write(d / "ai" / "usage-ledger.jsonl",
           '{"v":1,"type":"call","id":"c1","ts":"2026-12-01T10:00:00Z","feature":"enrichment","provider":"p","model":"m","class":"paid","decision":"allowed","inputTokens":10,"outputTokens":5,"cost":0.1}\n'
           '{"v":1,"type":"result","id":"c1","ts":"2026-12-01T10:00:01Z","ok":true,"inputTokens":10,"outputTokens":5,"cost":0.2}\n\n'
           '{"v":1,"type":"call","id":"c2","ts":"2026-12-01T10:01:00Z","feature":"x","provider":"p","class":"free","decision":"refused","cost":null}\n')
    _write(d / "analytics" / "runs" / "2026-12-01T00-r1.json", {"runId": "r1", "trigger": "manual", "startedAt": "2026-12-01T00:00:00Z", "status": "ok", "sources": []})
    _write(d / "analytics" / "runs" / "2026-12-01T00-r1.events.jsonl", '{"type":"x"}\n')
    _write(d / "cache" / "fit3.json", {"k1": {"a": 1}, "k2": {"a": 2}})
    return d


def _build(data):
    conn, target = porting.open_new_database(data)
    porting.import_all(conn, data)
    return conn, target


def _snapshot(data):
    return {str(p.relative_to(data)): p.read_bytes() for p in sorted(data.rglob("*")) if p.is_file() and "db" not in p.relative_to(data).parts[:1] and not any("from-db" in part for part in p.parts)}


def test_import_then_verify_is_equal_for_every_store_and_leaves_the_files_alone(data):
    before = _snapshot(data)
    conn, target = _build(data)
    try:
        report = porting.verify(conn, data)
        assert report["ok"], report
        assert {s["store"]: s["source_rows"] for s in report["stores"]} == {"scored": 3, "discovered": 1, "manual": 1, "history": 2, "filtered": 1, "job_state": 1, "ledger": 3, "runs": 1}
        assert all(s["order_equal"] and s["extras_equal"] for s in report["stores"])
        ledger = next(s for s in report["stores"] if s["store"] == "ledger")
        assert ledger["source_sums"] == ledger["db_sums"] == {"cost_usd": pytest.approx(0.3)}
    finally:
        conn.close()
    assert _snapshot(data) == before  # no source file was written or removed
    assert stat.S_IMODE(os.stat(target).st_mode) == 0o600 and stat.S_IMODE(os.stat(target.parent).st_mode) == 0o700


def test_ad_text_and_facts_live_in_their_own_tables_not_in_the_row(data):
    conn, _ = _build(data)
    try:
        row_json = json.loads(conn.execute("SELECT row_json FROM jobs WHERE job_id='j2'").fetchone()[0])
        assert "description" not in row_json and "llmFacts" not in row_json
        assert conn.execute("SELECT description FROM job_text WHERE job_id='j2'").fetchone()[0] == "Ünïcode ad text"
        assert conn.execute("SELECT fingerprint FROM job_facts WHERE job_id='j2'").fetchone()[0] == "f1"
        # a null description and a facts value of an odd shape stay in the row itself, so nothing is lost or invented
        assert conn.execute("SELECT count(*) FROM job_text").fetchone()[0] == 2 and conn.execute("SELECT count(*) FROM job_facts").fetchone()[0] == 1
        assert json.loads(conn.execute("SELECT row_json FROM jobs WHERE job_id='j3'").fetchone()[0])["llmFacts"] == "odd shape"
    finally:
        conn.close()


@pytest.mark.parametrize("sql", [
    "UPDATE jobs SET row_json = replace(row_json, 'Other', 'Changed') WHERE job_id = 'j1'",
    "UPDATE job_text SET description = 'edited' WHERE job_id = 'j2'",
    "DELETE FROM job_history WHERE job_id = 'a'",
    "UPDATE ai_ledger SET cost_usd = 5, row_json = replace(row_json, '0.2', '5.0') WHERE id = 2",
    "UPDATE store_docs SET value_json = '{}' WHERE store = 'scored' AND key = 'meta'",
    "UPDATE job_state SET keep = 0",
])
def test_verify_names_a_changed_or_lost_row_and_fails(data, sql):
    conn, _ = _build(data)
    try:
        conn.execute(sql)
        report = porting.verify(conn, data)
        assert not report["ok"]
        bad = [s for s in report["stores"] if not s["ok"]]
        assert len(bad) == 1
        assert bad[0]["differing"] or bad[0]["missing"] or not bad[0]["extras_equal"] or bad[0]["source_sums"] != bad[0]["db_sums"]
    finally:
        conn.close()


def test_a_reordered_table_fails_the_order_check(data):
    conn, _ = _build(data)
    try:
        conn.execute("UPDATE jobs SET rowid = rowid + 10 WHERE job_id = 'j2'")
        scored = next(s for s in porting.verify(conn, data)["stores"] if s["store"] == "scored")
        assert not scored["ok"] and not scored["order_equal"] and not scored["differing"]
    finally:
        conn.close()


def test_export_writes_next_to_the_originals_and_reads_back_equal(data):
    before = _snapshot(data)
    conn, _ = _build(data)
    try:
        out = porting.export_all(conn, data)
    finally:
        conn.close()
    assert out["verified"]["ok"], out
    assert _snapshot(data) == before  # originals untouched
    for name in ("jobs/scored_jobs.json.from-db", "jobs/job-state.json.from-db", "ai/usage-ledger.jsonl.from-db", "analytics/runs.from-db/2026-12-01T00-r1.json"):
        f = data / name
        assert f.exists() and stat.S_IMODE(os.stat(f).st_mode) == 0o600, name


def test_a_damaged_export_fails_its_check(data):
    conn, _ = _build(data)
    try:
        porting.export_all(conn, data)
        f = data / "jobs" / "job-state.json.from-db"
        doc = json.loads(f.read_text())
        doc["jobs"]["url:https://x/1"]["status"] = "rejected"
        f.write_text(json.dumps(doc))
        report = porting.verify(conn, data, ["job_state"], files_from="export")
        assert not report["ok"] and report["stores"][0]["differing"] == ["url:https://x/1"]
    finally:
        conn.close()


@pytest.mark.parametrize("name,doc,needle", [
    ("jobs/scored_jobs.json", {"meta": {}, "jobs": [{"jobId": "x"}, {"jobId": "x"}]}, "duplicate"),
    ("jobs/scored_jobs.json", {"meta": {}, "jobs": [{"title": "no id"}]}, "no jobId"),
    ("jobs/job-state.json", {"jobs": {"k": {"jobId": "j", "status": "applied", "statusAt": None, "keep": False}}}, "stored shape"),
    ("jobs/job-state.json", {"jobs": {"k": {"jobId": "j", "status": "new", "statusAt": None, "keep": False, "note": "x"}}}, "stored shape"),
    ("ai/usage-ledger.jsonl", '{"type":"call","ts":"t"}\n{cut', "line 2"),
])
def test_a_source_that_does_not_fit_refuses_the_whole_import_and_names_where(data, name, doc, needle):
    _write(data / name, doc)
    conn, target = porting.open_new_database(data)
    try:
        with pytest.raises(porting.ImportRefused) as err:
            porting.import_all(conn, data)
        assert needle in str(err.value)
    finally:
        conn.close()
    dry = porting.dry_run(data)
    assert any(r["problems"] for r in dry)


def test_the_import_refuses_to_overwrite_an_existing_new_database(data):
    conn, _ = _build(data)
    conn.close()
    with pytest.raises(FileExistsError):
        porting.open_new_database(data)


def test_dry_run_and_cache_report_give_counts_only(data):
    report = porting.dry_run(data)
    assert {r["store"]: r["rows"] for r in report} == {"scored": 3, "discovered": 1, "manual": 1, "history": 2, "filtered": 1, "job_state": 1, "ledger": 3, "runs": 1}
    assert not any(r["problems"] for r in report)
    assert porting.cache_report(data) == [{"file": "fit3.json", "bytes": (data / "cache" / "fit3.json").stat().st_size, "entries": 2}]
    assert not (data / "db").exists()  # a dry run writes nothing


def test_a_missing_store_file_fails_the_verifier_unless_it_is_allowed_to_be_missing(data):
    (data / "jobs" / "manual_jobs.json").unlink()
    conn, _ = _build(data)
    try:
        assert conn.execute("SELECT count(*) FROM manual_jobs").fetchone()[0] == 0
        assert not porting.verify(conn, data)["ok"]  # an expected file is absent: nothing to verify it against
        assert porting.verify(conn, data, allow_missing=["manual"])["ok"]
        conn.execute("INSERT INTO manual_jobs (job_id, row_json, row_version) VALUES ('m', '{\"jobId\":\"m\"}', 1)")
        assert not porting.verify(conn, data, allow_missing=["manual"])["ok"]  # a row with no file to match it is a failure
    finally:
        conn.close()


def test_verifying_against_an_empty_data_dir_is_not_a_pass(data, tmp_path):
    conn, _ = _build(data)
    try:
        empty = tmp_path / "elsewhere"
        empty.mkdir()
        report = porting.verify(conn, empty, allow_missing=list(porting.BY_NAME))  # even with every store allowed to be missing
        assert not report["ok"] and "nothing was verified" in report["problem"]
    finally:
        conn.close()


def test_import_refuses_and_export_fails_when_there_is_nothing(tmp_path, capsys):
    from storage import porting_cli
    empty = tmp_path / "empty"
    empty.mkdir()
    assert porting_cli.import_main(["--data-dir", str(empty)]) == 1
    assert porting_cli.import_main(["--data-dir", str(empty), "--confirm"]) == 1
    assert not (empty / "db").exists()
    conn = connect(tmp_path / "x" / "holojob.db")
    conn.close()
    assert porting_cli.export_main(["--data-dir", str(empty), "--db", str(tmp_path / "x" / "holojob.db")]) == 1


def test_every_command_prints_the_data_dir_the_wall_time_and_the_peak_memory(data, capsys):
    from storage import porting_cli
    assert porting_cli.import_main(["--data-dir", str(data), "--confirm"]) == 0
    out = capsys.readouterr()
    assert str(data.resolve()) in out.out and "wall_seconds" in out.out and "peak_rss_mb" in out.out


def test_cli_dry_run_then_confirm_then_verify(data, capsys):
    from storage import porting_cli
    assert porting_cli.import_main(["--data-dir", str(data)]) == 0
    assert not (data / "db").exists()
    assert porting_cli.import_main(["--data-dir", str(data), "--confirm"]) == 0
    assert porting_cli.verify_main(["--data-dir", str(data)]) == 0
    assert porting_cli.export_main(["--data-dir", str(data)]) == 0
    out = capsys.readouterr().out
    assert "Ünïcode" not in out and "Acme" not in out  # reports carry counts and ids, never row values
