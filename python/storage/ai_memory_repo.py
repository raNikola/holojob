"""AI Memory in the database (docs/plans/ai-memory-server.md; the server store is scripts/ai-memory-store.js, table `ai_memory`, flag `ai_memory`).

Python only needs it for the owner's cutover command: export the row to a file and check the file against the row. Counts and hashes only; nothing is printed from the document.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from job_scoring.atomic_write import make_private_dirs, write_private_text

from . import storage_config

FILE = "ai/ai-memory.json"


def read_row(data_dir) -> dict | None:
    conn = storage_config.open_store_db(Path(data_dir))
    try:
        row = conn.execute("SELECT body, rev, sha256 FROM ai_memory WHERE id = 'memory'").fetchone()
        return None if row is None else {"body": row[0], "rev": row[1], "sha256": row[2]}
    finally:
        conn.close()


def export(data_dir, suffix: str) -> dict:
    """Write the stored document to `data/ai/ai-memory.json<suffix>` and read it back. No row: nothing is written and the export is verified as empty."""
    row = read_row(data_dir)
    if row is None:
        return {"rows": 0, "file": None, "verified": True}
    path = Path(data_dir) / (FILE + suffix)
    make_private_dirs(path.parent)
    write_private_text(path, row["body"])
    text = path.read_text(encoding="utf-8")
    ok = hashlib.sha256(text.encode("utf-8")).hexdigest() == row["sha256"] and isinstance(json.loads(text), dict)
    return {"rows": 1, "rev": row["rev"], "file": path.name, "verified": ok}
