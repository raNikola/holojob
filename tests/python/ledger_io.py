"""The job history lives in the database (stage 7). For tests that keep speaking of its file path: `read_json` reads the document that path stands
for, and `cut_over_ledger` imports a fixture file a test has just written."""

import json
from pathlib import Path

from seed_store import cut_over
from storage import master

__all__ = ["read_json", "ledger_text", "cut_over_ledger"]

read_json = master.read_json


def ledger_text(path) -> str:
    """The stored document as one stable text, for "nothing changed" comparisons."""
    return json.dumps(read_json(path), sort_keys=True)


def cut_over_ledger(path) -> None:
    """A fixture file under a `jobs` folder, imported. A file the importer refuses fails the test."""
    cut_over(Path(path).parent.parent, "job_history")
