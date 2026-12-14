"""`json.dumps(payload, indent=2)` for the scored file, byte for byte, with the rows encoded in several processes.

`indent` makes the standard library use its pure-Python encoder, which took about 25 s for the 19,500 scored rows. The scored file is `{"meta": {...}, "jobs": [row, ...]}`
and the text `json.dumps` writes for it is the text of `meta` and of each row, each indented by its depth, joined by the same separators; so each row is encoded alone (in a worker
process) and put in place. The result is the same string as `json.dumps(payload, indent=2)` (tests/python/test_fast_json.py compares them); anything that is not exactly
that shape, a small list, other threads in the process or no fork goes to `json.dumps` itself (scoring pass speed, owner brief 2026-12-14).
"""

from __future__ import annotations

import json
import multiprocessing
import os
import threading

MIN_ROWS = 400
MAX_PROCESSES = 8
_CHUNK_ROWS = 256
_ROWS: list | None = None  # set before the workers fork, so the rows are not pickled on the way in


def _indented(text: str, pad: str) -> str:
    """`text` (a document `json.dumps(..., indent=2)` wrote) as it reads one level deeper: every line, the first included, gets `pad`."""
    return pad + text.replace("\n", "\n" + pad)


def _encode_range(bounds: tuple[int, int]) -> list[str]:
    return [_indented(json.dumps(row, indent=2), "    ") for row in _ROWS[bounds[0]:bounds[1]]]


def dumps_scored(payload: dict) -> str:
    """Equal to `json.dumps(payload, indent=2)`."""
    global _ROWS
    rows = payload.get("jobs") if isinstance(payload, dict) else None
    override = os.environ.get("HOLOJOB_SCORING_PROCESSES", "").strip()  # the same switch as the scoring pass (1 = in this process)
    processes = max(1, min(int(override) if override.isdigit() else MAX_PROCESSES, os.cpu_count() or 1, MAX_PROCESSES))
    if (not isinstance(rows, list) or list(payload) != ["meta", "jobs"] or not isinstance(payload["meta"], dict) or len(rows) < MIN_ROWS or processes <= 1
            or threading.active_count() > 1 or "fork" not in multiprocessing.get_all_start_methods()):
        return json.dumps(payload, indent=2)
    _ROWS = rows
    try:
        ranges = [(start, min(start + _CHUNK_ROWS, len(rows))) for start in range(0, len(rows), _CHUNK_ROWS)]
        with multiprocessing.get_context("fork").Pool(processes) as pool:
            encoded = [text for chunk in pool.map(_encode_range, ranges, chunksize=1) for text in chunk]
    finally:
        _ROWS = None
    meta = _indented(json.dumps(payload["meta"], indent=2), "  ")[2:]  # the first line follows the key, not a margin
    return '{\n  "meta": ' + meta + ',\n  "jobs": [\n' + ",\n".join(encoded) + "\n  ]\n}"
