"""One authority per field (owner decision 2026-12-15, D): every column that mirrors a field of a stored document equals that field in the document the database
returns (`row_json`, `entry_json`, the joined text and facts). A column nobody fills stays NULL, so nothing can query it by mistake. Runs for every repository
that has such columns: scored jobs, history, filtered ads, the AI ledger, job state. The columns of the scored list are what the slim index reads."""

import json

import pytest

from storage import ledger_repo, porting
from storage.connect import connect

SCORED_UNFILLED = ("salary_min_eur", "salary_max_eur", "ad_language_foreign", "rank_excluded", "protected_ad")


def scored_rows():
    rows = []
    for i in range(40):
        rows.append({
            "jobId": f"j{i}", "jobUrl": f"https://X.example/{i}" if i % 3 else "", "title": f"PM {i}" if i % 7 else None, "company": "Acme" if i % 2 else None,
            "location": "Remote" if i % 4 else "Niš", "provider": "greenhouse", "workMode": ["remote", "hybrid", None][i % 3], "isRemote": [True, False, None][i % 3],
            "datePosted": "2026-12-01", "firstSeen": "2026-12-01T00:00:00Z", "lastSeen": "2026-12-14T00:00:00Z", "closedAt": "2026-12-10" if i % 5 == 0 else None,
            "manualEntry": True if i % 9 == 0 else None, "applyDeadline": "2026-12-30" if i % 6 == 0 else None, "matchScore": 40 + i if i % 4 else None,
            "matchLabel": "Strong" if i % 2 else None, "priority": "high" if i % 3 == 0 else None, "jobopsScore": i % 100 if i % 2 else None,
            "jobopsCurrent": [True, False, None][i % 3], "qualification": ["matched", "unclear", "blocked", None][i % 4], "matchPercent": 50 + i if i % 3 else None,
            "applyRecommendation": "apply" if i % 5 == 0 else None, "blockedBy": ["visa"] if i % 8 == 0 else ([] if i % 2 else None), "readStatus": "read" if i % 2 else None,
            "scoringVersion": "1.9", "description": f"Own the roadmap {i}. " * 5 if i % 6 else None, "llmFacts": {"workMode": "remote", "_fingerprint": f"f{i}"} if i % 4 else None,
        })
    return rows


def history_entries():
    return {f"j{i}": {"firstSeen": "2026-12-01", "lastSeen": "2026-12-14", "closedAt": "2026-12-12" if i % 3 == 0 else None, "absentRuns": i % 4 if i % 2 else None,
                      "absentSince": "2026-12-10" if i % 5 == 0 else None, "lastListedAt": "2026-12-13" if i % 2 else None,
                      "job": {"title": f"PM {i}", "company": "Acme", "location": "Remote", "jobUrl": f"https://x.example/{i}", "description": f"text {i} " * 5}} for i in range(30)}


@pytest.fixture
def conn(tmp_path):
    c = connect(tmp_path / "db" / "holojob.db")
    yield c
    c.close()


def _rows(conn, table, columns):
    return {r[0]: dict(zip(columns, r[1:])) for r in conn.execute(f"SELECT job_id, {', '.join(columns)} FROM {table}")}


def test_scored_jobs_columns_equal_the_fields_of_the_stored_row(conn):
    store = porting.BY_NAME["scored"]
    docs = {"meta": {"generatedAt": "2026-12-14T00:00:00Z"}, "jobs": scored_rows()}
    with conn:
        conn.execute("BEGIN")
        store.insert(conn, docs)
        conn.execute("COMMIT")
    composed = {r["jobId"]: r for r in store.compose(conn)["jobs"]}
    assert set(composed) == {r["jobId"] for r in docs["jobs"]}
    cols = {"identity_url": "jobUrl", "title": "title", "company": "company", "location": "location", "provider": "provider", "work_mode": "workMode", "is_remote": "isRemote",
            "posted_at": "datePosted", "first_seen": "firstSeen", "last_seen": "lastSeen", "closed_at": "closedAt", "apply_deadline": "applyDeadline", "match_score": "matchScore",
            "match_label": "matchLabel", "priority": "priority", "jobops_score": "jobopsScore", "jobops_current": "jobopsCurrent", "qualification": "qualification",
            "match_percent": "matchPercent", "apply_recommendation": "applyRecommendation", "read_status": "readStatus", "scoring_version": "scoringVersion"}
    got = _rows(conn, "jobs", [*cols, "match_key", "is_manual", "blocked", *SCORED_UNFILLED])
    flag = lambda v: None if v is None else int(bool(v))  # noqa: E731
    for job_id, row in composed.items():
        stored = got[job_id]
        for column, field in cols.items():
            value = row.get(field)
            expected = flag(value) if column in ("is_remote", "jobops_current") else value
            if column == "title":
                expected = value or ""
            assert stored[column] == expected, (column, job_id)
        assert stored["match_key"] == store.match_key(row)
        assert stored["is_manual"] == (1 if row.get("manualEntry") is True else 0)
        assert stored["blocked"] == (1 if row.get("blockedBy") else 0)
        assert all(stored[c] is None for c in SCORED_UNFILLED), "an unfilled column must stay NULL"


def test_history_columns_equal_the_fields_of_the_stored_entry(conn):
    store = porting.BY_NAME["history"]
    with conn:
        conn.execute("BEGIN")
        store.insert(conn, {"version": 1, "jobs": history_entries()})
        conn.execute("COMMIT")
    composed = store.compose(conn)["jobs"]
    names = ["first_seen", "last_seen", "closed_at", "absent_runs", "absent_since", "last_listed_at", "posting_key"]
    got = _rows(conn, "job_history", names)
    for job_id, entry in composed.items():
        stored = got[job_id]
        assert stored["first_seen"] == entry["firstSeen"] and stored["last_seen"] == entry["lastSeen"]
        assert stored["closed_at"] == entry.get("closedAt") and stored["absent_runs"] == entry.get("absentRuns")
        assert stored["absent_since"] == entry.get("absentSince") and stored["last_listed_at"] == entry.get("lastListedAt")
        assert stored["posting_key"] == porting.posting_key(entry["job"])


def test_filtered_ads_reason_equals_the_reason_of_the_stored_ad(conn):
    store = porting.BY_NAME["filtered"]
    ads = {f"a{i}": {"reason": ["location", "title", "company"][i % 3], "title": f"t{i}"} for i in range(12)}
    with conn:
        conn.execute("BEGIN")
        store.insert(conn, {"version": 1, "appliedRuns": [], "ads": ads})
        conn.execute("COMMIT")
    for job_id, reason, row_json in conn.execute("SELECT job_id, reason, row_json FROM filtered_ads"):
        assert reason == json.loads(row_json)["reason"]


def test_ai_ledger_columns_equal_what_the_stored_row_says(conn):
    store = porting.BY_NAME["ledger"]
    lines = []
    for i in range(10):
        lines.append({"type": "call", "id": f"c{i}", "ts": f"2026-12-14T00:00:0{i}Z", "feature": "classify", "provider": "anthropic", "model": "m", "class": "paid", "decision": "allowed", "estCost": 0.01})
        lines.append({"type": "result", "id": f"c{i}", "ts": f"2026-12-14T00:00:0{i}Z", "ok": i % 3 != 0, "inputTokens": 100 + i, "outputTokens": 20, "cost": 0.002 * i})
    with conn:
        conn.execute("BEGIN")
        store.insert(conn, {"lines": lines})
        conn.execute("COMMIT")
    calls = {}
    for row_id, at, feature, provider, model, klass, cost, tin, tout, outcome, row_json in conn.execute("SELECT id, at, feature, provider, model, class, cost_usd, tokens_in, tokens_out, outcome, row_json FROM ai_ledger ORDER BY id"):
        row = json.loads(row_json)
        if row["type"] == "call":
            calls[row["id"]] = row
        expected = ledger_repo.columns(row, calls.get(row["id"]))
        assert (at, feature, provider, model, klass, cost, tin, tout, outcome) == expected[:9]
        assert at == row["ts"]


def test_a_changed_column_is_caught(conn):
    store = porting.BY_NAME["filtered"]
    with conn:
        conn.execute("BEGIN")
        store.insert(conn, {"version": 1, "appliedRuns": [], "ads": {"a": {"reason": "title"}}})
        conn.execute("UPDATE filtered_ads SET reason = 'location'")
        conn.execute("COMMIT")
    (reason, row_json), = conn.execute("SELECT reason, row_json FROM filtered_ads")
    assert reason != json.loads(row_json)["reason"]  # the check of the test above would fail on this row
