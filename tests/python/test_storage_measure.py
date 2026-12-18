"""The measurement copy and the comparison (plan section 10): the source is only read, the copy grows its job rows, and a failed criterion is reported."""

import importlib.util
import json
import sqlite3
from pathlib import Path

from storage.connect import connect

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_copy_multiplies_the_job_rows_and_leaves_the_source_alone(tmp_path):
    copy = load("measure_storage_copy")
    source = tmp_path / "source"
    database = source / "data" / "db" / "holojob.db"
    conn = connect(database)
    conn.execute("INSERT INTO filtered_ads (job_id, reason, row_json) VALUES ('a', 'r', ?)", (json.dumps({"jobId": "a", "jobUrl": "https://x.invalid/a"}),))
    conn.close()
    before = database.read_bytes()
    assert copy.build(source, tmp_path / "copy", 5)["quick_check"] == "ok"
    out = sqlite3.connect(tmp_path / "copy" / "data" / "db" / "holojob.db")
    rows = [json.loads(r[0]) for r in out.execute("SELECT row_json FROM filtered_ads ORDER BY job_id")]
    out.close()
    assert len(rows) == 5 and len({r["jobUrl"] for r in rows}) == 5 and database.read_bytes() == before


def test_each_criterion_passes_or_fails_and_a_missing_number_fails():
    compare = load("compare_storage_baseline").compare
    node = {"database": {"scales": {"1x": {"warm": {"q": {"median": 100}}, "status_update_ms": {"median": 3}, "row_update_ms": {"median": 2}, "peak_rss_mb": 500},
                                    "5x": {"warm": {"q": {"median": 999}}}}}}
    before = {"warm": {"q": {"median": 800}}}
    clean = {"ok": True, "integrity_check": ["ok"], "foreign_key_violations": 0, "verified": {"ok": True}}
    lines, passed = compare(before, {}, node, {}, clean)
    assert passed, lines
    node["database"]["scales"]["1x"]["warm"]["q"]["median"] = 301
    lines, passed = compare(before, {}, node, {}, clean)
    assert not passed and any(line.startswith("FAIL    q: 301 ms") for line in lines)
    node["database"]["scales"]["1x"]["warm"]["q"]["median"] = 100
    del node["database"]["scales"]["5x"]
    assert not compare(before, {}, node, {}, clean)[1]
    assert not compare(before, {}, node, {}, {**clean, "ok": False, "verified": {"ok": False}})[1]
