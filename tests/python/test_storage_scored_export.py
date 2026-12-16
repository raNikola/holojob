"""The scored list's reverse export is written and verified row by row (the rollback check peaked at 3,672 MB as one document), is the stored document, and still catches a damaged row."""

import json
import tempfile
import tracemalloc
from pathlib import Path

from storage import porting
from storage.tx import tx


def _db(n=5, text="x"):
    d = Path(tempfile.mkdtemp())
    conn, _ = porting.open_new_database(d)
    jobs = [{"jobId": f"s{i}", "title": f"PM é {i}", "jobUrl": f"https://x.example/{i}", "matchScore": i, "description": f"{text} {i}\nline two", "llmFacts": {"_fingerprint": f"f{i}", "must": [f"m{i}"]}} for i in range(n)]
    jobs.append({"jobId": "plain", "title": "No text, no facts"})
    doc = {"meta": {"generatedAt": "2026-12-01T00:00:00Z", "count": len(jobs)}, "jobs": jobs}
    with tx(conn, "write"):
        porting.BY_NAME["scored"].insert(conn, doc)
    return d, conn, doc


def test_the_streamed_export_is_the_stored_document_and_verifies():
    d, conn, doc = _db()
    result = porting.export_all(conn, d, ["scored"])
    assert result["verified"]["ok"] is True
    assert json.loads(Path(result["written"][0]["path"]).read_text(encoding="utf-8")) == doc


def test_the_database_side_computed_row_by_row_equals_the_one_from_the_composed_document():
    _, conn, _ = _db()
    store = porting.BY_NAME["scored"]
    assert store.side_from_db(conn) == porting._side(store, store.compose(conn))


def test_a_damaged_row_of_the_export_fails_the_check():
    d, conn, _ = _db()
    path = Path(porting.export_all(conn, d, ["scored"], verify_after=False)["written"][0]["path"])
    path.write_text(path.read_text(encoding="utf-8").replace("PM é 2", "PM é X"), encoding="utf-8")
    check = porting.verify(conn, d, ["scored"], files_from="export")
    assert check["ok"] is False and check["stores"][0]["differing"] == ["s2"]


def test_the_export_does_not_hold_the_list_in_memory():
    d, conn, _ = _db(n=3000, text="word " * 400)  # about 6 MB of text
    tracemalloc.start()
    porting.export_all(conn, d, ["scored"])
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert peak < 3 * 1024 * 1024, f"peak {peak} bytes: the export or its check held the list"
