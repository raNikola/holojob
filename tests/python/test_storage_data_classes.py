"""The data-class map (python/storage/data_classes.py) is complete and respected, and all database access goes through the repositories."""

import re
import sys
import tempfile
from pathlib import Path

import pytest

from storage import data_classes as dc, porting

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def schema():
    conn, _ = porting.open_new_database(Path(tempfile.mkdtemp()))
    out = {}
    for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"):
        out[table] = [row[1] for row in conn.execute(f"PRAGMA table_info({table})")]
    conn.close()
    return out


def test_every_table_and_every_column_of_a_mixed_table_is_classified(schema):
    assert set(schema) == set(dc.TABLES), "a table was added or removed: classify it in data_classes.py"
    for table, kind in dc.TABLES.items():
        assert kind in ("catalog", "analysis", "private", "operational", "mixed")
        if kind == "mixed":
            assert set(schema[table]) == set(dc.MIXED[table]), f"{table}: a column is not classified"


def test_catalog_and_analysis_tables_hold_no_private_column(schema):
    private_words = re.compile(r"status|keep|note|score|fit|label|priority|blocked|protected|manual|applic|answer|state|owner|rank|qualif|match_percent|recommend")
    for table, kind in dc.TABLES.items():
        if kind not in ("catalog", "analysis"):
            continue
        for column in schema[table]:
            assert dc.column_class(table, column) in ("catalog", "analysis")
            if column not in dc.KEY_COLUMNS | dc.DOCUMENT_COLUMNS:
                assert not private_words.search(column), f"{table}.{column} reads like a private column in a {kind} table"
    # the mixed `jobs` table: every private column is listed as private, none is hiding under catalog
    for column in ("match_score", "jobops_score", "blocked", "protected_ad", "is_manual", "priority", "qualification"):
        assert dc.JOBS_COLUMNS[column] == "private"


# --- one door to the database ------------------------------------------------------------------------------------------------------------------

PY_RAW = re.compile(r"^\s*(import sqlite3|from sqlite3)|\.execute\(\s*f?[\"'](SELECT|INSERT|UPDATE|DELETE|CREATE|PRAGMA|ALTER|DROP)")
JS_RAW = re.compile(r"\.prepare\(|db\.exec\(|node:sqlite|/driver\.js")
JS_REPOSITORIES = {
    "scripts/master-store.js", "scripts/auth/store.js",  # the auth store: the only module that touches the account, session and event tables
     "scripts/job-state-store.js", "scripts/ad-owner-store.js", "scripts/candidate-store.js", "scripts/db/scored-slim.js",
    "scripts/ai-memory-store.js", "scripts/server-imports.js",
    "scripts/smoke-node-sqlite.js",  # the one-off smoke check of the driver
}


def test_only_the_repositories_touch_the_database():
    offenders = []
    for path in (ROOT / "python").rglob("*.py"):
        rel = str(path.relative_to(ROOT))
        if rel.startswith("python/storage/") or rel.startswith("python/job_discovery/providers/stapply"):  # stapply: DuckDB, not this database
            continue
        if PY_RAW.search(path.read_text(encoding="utf-8", errors="replace").replace("\r", "")) and any(PY_RAW.search(line) for line in path.read_text(encoding="utf-8", errors="replace").splitlines()):
            offenders.append(rel)
    for base in ("scripts", "src"):
        for path in (ROOT / base).rglob("*"):
            rel = str(path.relative_to(ROOT))
            if path.suffix not in (".js", ".mjs") or rel.startswith("scripts/db/") or rel in JS_REPOSITORIES or "node_modules" in rel or rel.startswith("scripts/measure"):
                continue
            if any(JS_RAW.search(line.split(" //")[0]) for line in path.read_text(encoding="utf-8", errors="replace").splitlines()):
                offenders.append(rel)
    assert not offenders, "raw database access outside the repositories: " + ", ".join(sorted(offenders))
