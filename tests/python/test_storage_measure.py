"""The measurement copy and the comparison (plan section 10): the source is only read, the copy grows its job rows, and a failed criterion is reported."""

import importlib.util
import json
import sqlite3
from pathlib import Path

import pytest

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


CLEAN_VERIFY = {"ok": True, "integrity_check": ["ok"], "foreign_key_violations": 0, "verified": {"ok": True}}


def database_node(search_ms, history_5x_ms, rss_mb, update_ms, job_rows=100):
    one = {"warm": {"search": {"median": search_ms}}, "status_update_ms": {"median": update_ms}, "row_update_ms": {"median": 0.1}, "peak_rss_mb": rss_mb,
           "cold_ms": 900, "after_scoring_write_first_request_ms": 950}
    return {"database": {"job_rows": job_rows, "scales": {"1x": one, "5x": {"warm": {"history": {"median": history_5x_ms}}}}}}


def json_file_keys(search_ms, history_5x_ms, rss_mb, job_rows):
    return {"warm": {"search": {"median": search_ms}}, "growth": {"scale_5x": {"history_ms": {"median": history_5x_ms}}},
            "cold": {"node_peak_rss_mb": rss_mb}, "files": {"scored_rows": job_rows}}


def json_file_python(update_ms):
    return {"cases": {"scored": {"1x": {"timings_ms": {"single_update_serialize_ms": {"median": update_ms}}}}}}


def test_a_legacy_before_run_is_read_from_its_json_file_keys():
    compare = load("compare_storage_baseline").compare
    lines, _ = compare(json_file_keys(801, 4001, 2001, 19000), json_file_python(2201), database_node(250, 900, 700, 3), {}, CLEAN_VERIFY)
    text = "\n".join(lines)
    for expected in ("(before: 801 ms;", "(before: 4001 ms;", "(before: 2201 ms;", "(before: 2001 MB;", "before 19000, after 100"):
        assert expected in text, expected


def test_a_database_before_run_is_never_read_from_the_json_file_keys():
    """The 2026-12-18 invalid comparison: a run taken on the database also carries JSON-file values, and they were printed as its "before"."""
    compare = load("compare_storage_baseline").compare
    before = {**json_file_keys(507, 3451, 1885, 22096), **database_node(392, 4432, 1268, 0.5, job_rows=25351)}
    before_python = {"database": {}, **json_file_python(2605)}
    lines, _ = compare(before, before_python, database_node(465, 4604, 1183, 0.6, job_rows=25351), {"database": {}}, CLEAN_VERIFY)
    text = "\n".join(lines)
    for expected in ("(before: 392 ms;", "(before: 4432 ms;", "(before: 0.5 ms;", "(before: 1268 MB;", "before 25351, after 25351"):
        assert expected in text, expected
    for json_value in ("507", "3451", "1885", "22096", "2605"):
        assert json_value not in text, json_value


def test_a_value_the_database_before_run_lacks_is_not_taken_from_its_json_file_keys():
    compare = load("compare_storage_baseline").compare
    before = {**json_file_keys(507, 3451, 1885, 22096), "database": {"scales": {"1x": {"skipped": "no memory"}}}}
    lines, _ = compare(before, {"database": {}, **json_file_python(2605)}, database_node(100, 900, 700, 3), {"database": {}}, CLEAN_VERIFY)
    text = "\n".join(lines)
    assert "search: 100 ms (before: not measured;" in text
    for json_value in ("507", "3451", "1885", "22096", "2605"):
        assert json_value not in text, json_value


def test_a_query_measured_only_after_is_still_judged():
    compare = load("compare_storage_baseline").compare
    lines, passed = compare({"warm": {}}, {}, database_node(301, 900, 700, 3), {}, CLEAN_VERIFY)
    assert not passed and any(line.startswith("FAIL    search: 301 ms") for line in lines)


def test_sides_of_different_kinds_are_refused():
    module = load("compare_storage_baseline")
    database, legacy = database_node(100, 900, 700, 3), json_file_keys(801, 4001, 2001, 19000)
    for before, before_python, after in (
        (database, json_file_python(2201), database),  # a database node run beside the Python file of a JSON-file run
        (legacy, {"database": {}}, database),
        (database, {"database": {}}, legacy),          # nothing to read on the after side
        (legacy, {}, legacy),
    ):
        with pytest.raises(module.Refused):
            module.compare(before, before_python, after, {}, CLEAN_VERIFY)


def test_the_command_refuses_without_printing_a_comparison(tmp_path, capsys):
    """The default --before-python is the 2026-12-15 one, so giving only a database --before-node must not compare."""
    files = {"before-node": database_node(100, 900, 700, 3), "before-python": json_file_python(2201), "after-node": database_node(100, 900, 700, 3),
             "after-python": {"database": {}}, "verify": CLEAN_VERIFY}
    argv = []
    for name, doc in files.items():
        (tmp_path / f"{name}.json").write_text(json.dumps(doc), encoding="utf-8")
        argv += [f"--{name}", str(tmp_path / f"{name}.json")]
    assert load("compare_storage_baseline").main(argv) == 2
    printed = capsys.readouterr()
    assert printed.out == "" and "Refused" in printed.err


def test_the_history_filter_case_reads_the_database(tmp_path, monkeypatch):
    """Stage 7 removed the file reader this case used; the data folder here has a database and no job files."""
    baseline = load("measure_storage_baseline")
    database = tmp_path / "data" / "db" / "holojob.db"
    connect(database).close()
    (tmp_path / "data" / "config").mkdir(mode=0o700)
    (tmp_path / "data" / "config" / "storage.json").write_text(json.dumps({"job_history": "sqlite", "filtered_ads": "sqlite"}))
    result = baseline.case_history_filter(tmp_path, 1)
    assert {"read_ledger_ms", "read_filtered_ms", "build_rows_ms", "serialize_answer_ms", "scan_filter_ms"} == set(result["timings"])
    assert result["info"]["entries"] == 0
