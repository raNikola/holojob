"""The ledger's reverse export is written and verified entry by entry (the rollback check peaked at 2.1 GB as one document), and it still catches a damaged line."""

import json
import tempfile
from pathlib import Path

from storage import porting
from storage.tx import tx


def _db():
    d = Path(tempfile.mkdtemp())
    conn, _ = porting.open_new_database(d)
    jobs = {f"h{i}": {"firstSeen": "2026-11-01", "lastSeen": "2026-12-01", "job": {"jobId": f"h{i}", "title": f"PM é {i}", "description": f"text {i}\nline two"}, "facts": {"a": [1]}} for i in range(5)}
    doc = {"version": 1, "generation": 3, "jobs": jobs}
    with tx(conn, "write"):
        porting.BY_NAME["history"].insert(conn, doc)
    return d, conn, doc


def test_the_streamed_export_is_the_stored_document_and_verifies():
    d, conn, doc = _db()
    result = porting.export_all(conn, d, ["history"])
    assert result["verified"]["ok"] is True
    assert json.loads(Path(result["written"][0]["path"]).read_text(encoding="utf-8")) == doc


def test_a_damaged_line_of_the_export_fails_the_check():
    d, conn, _ = _db()
    path = Path(porting.export_all(conn, d, ["history"], verify_after=False)["written"][0]["path"])
    path.write_text(path.read_text(encoding="utf-8").replace("PM é 2", "PM é X"), encoding="utf-8")
    check = porting.verify(conn, d, ["history"], files_from="export")
    assert check["ok"] is False and check["stores"][0]["differing"] == ["h2"]
