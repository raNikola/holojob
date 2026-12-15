"""job_state read for Python (SQLITE_MIGRATION_PLAN stage 2). Python never writes this store (the owner's statuses are Node's). Returns the document
the JSON file holds, whichever store is master, so a caller keeps reading `doc["jobs"]`."""

from __future__ import annotations

import json
from pathlib import Path

from . import storage_config
from .tx import tx


def load(data_dir) -> dict:
    """{version, updatedAt, jobs: {matchKey: {jobId, status, statusAt, keep}}}. A missing file or an empty table is the empty state."""
    data_dir = Path(data_dir)
    if storage_config.backend(data_dir, "job_state") == "json":
        try:
            doc = json.loads((data_dir / "jobs" / "job-state.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"version": 1, "updatedAt": None, "jobs": {}}
        return doc if isinstance(doc, dict) else {"version": 1, "updatedAt": None, "jobs": {}}
    conn = storage_config.open_store_db(data_dir)
    try:
        with tx(conn, "read"):
            jobs = {k: {"jobId": j, "status": s, "statusAt": at, "keep": bool(keep)}
                    for k, j, s, at, keep in conn.execute("SELECT match_key, job_id, status, status_at, keep FROM job_state ORDER BY rowid")}
            docs = {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM store_docs WHERE store = 'job_state'")}
    finally:
        conn.close()
    return {"version": docs.get("version", 1), "updatedAt": docs.get("updatedAt"), "jobs": jobs}
