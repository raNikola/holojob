"""A confirmed duplicate is paid for once (owner decision 2026-12-06).

Two ads are one posting on the same address, or the same title, company and text (`dedupe_jobs.posting_key`, the one definition). Each paid step asks
about one copy and gives the others the answer already paid for. Nothing here merges rows, changes a status or calls a model.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import job_history
import pasted_descriptions

_spec = importlib.util.spec_from_file_location("_same_posting_dedupe", Path(__file__).resolve().parents[1] / "job_discovery" / "dedupe_jobs.py")
_dedupe = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_dedupe)


def keys(row: dict) -> set[str]:
    """What makes this row the same posting as another. Empty: it stands alone.

    Copies share one paid answer only when they also have the same location (owner decision 2026-12-06, task 3): the location is part of every key.
    """
    place = _dedupe._norm(row.get("location"))
    out = {_dedupe.posting_key(row)}
    if (row.get("jobUrl") or "").strip():
        out.add(_dedupe._exact_key(row))
    return {f"{key}|loc:{place}" for key in out if key}


class Index:
    def __init__(self, rows) -> None:
        self._by_key: dict[str, dict[str, dict]] = {}
        for row in rows:
            for key in keys(row):
                self._by_key.setdefault(key, {})[str(row.get("jobId"))] = row

    def siblings(self, row: dict) -> list[dict]:
        """The other ads of this row's posting."""
        mine = str(row.get("jobId"))
        found = {i: other for key in keys(row) for i, other in self._by_key.get(key, {}).items() if i != mine}
        return [found[i] for i in sorted(found)]


def pool(rows: list[dict], jobs_path: Path) -> Index:
    """`rows` and every ledger ad they do not hold (read only): a copy that left the list still has its paid answer."""
    present = {str(r.get("jobId")) for r in rows}
    ledger = job_history.load(job_history.ledger_path(jobs_path), read_only=True).get("jobs") or {}
    overlay = pasted_descriptions.load(pasted_descriptions.path_for(jobs_path))
    others = [pasted_descriptions.effective({**e["job"], "jobId": i, **({"llmFacts": e["llmFacts"]} if e.get("llmFacts") else {})}, overlay)
              for i, e in ledger.items() if i not in present and isinstance(e, dict) and isinstance(e.get("job"), dict)]
    return Index([*rows, *others])


def one_each(items: list, row_of) -> tuple[list, list[tuple]]:
    """(the first item of each posting in their own order, [(first, copy)] for the rest)."""
    owner: dict[str, object] = {}
    first, copies = [], []
    for item in items:
        mine = keys(row_of(item))
        held = next((owner[k] for k in mine if k in owner), None)
        if held is None:
            first.append(item)
            held = item
        else:
            copies.append((held, item))
        for key in mine:
            owner.setdefault(key, held)
    return first, copies
