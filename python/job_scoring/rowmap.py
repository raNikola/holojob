"""`[function(row) for row in rows]` in several processes, for a pure function of one row (scoring pass speed, owner brief 2026-12-14).

Same guards as the scoring pool (`scorer.score_each`): a plain loop below `MIN_ROWS` rows, with one process (`HOLOJOB_SCORING_PROCESSES=1`), when the process has other threads, or
without fork. The rows are shared with the workers by fork (not pickled on the way in), the answers come back in input order, and an exception in a row ends the call, as in the loop.
The function must not change a row and must give the same answer in any process (no clock, no random, no file it writes).
"""

from __future__ import annotations

import multiprocessing
import os
import threading

MIN_ROWS = 400
MAX_PROCESSES = 8
_CHUNK_ROWS = 256
_SHARED: tuple | None = None  # (function, rows), set before the workers fork


def _apply_range(bounds: tuple[int, int]) -> list:
    function, rows = _SHARED
    return [function(row) for row in rows[bounds[0]:bounds[1]]]


def map_rows(function, rows: list) -> list:
    global _SHARED
    override = os.environ.get("HOLOJOB_SCORING_PROCESSES", "").strip()  # the scoring pass's switch (1 = in this process)
    processes = max(1, min(int(override) if override.isdigit() else MAX_PROCESSES, os.cpu_count() or 1, MAX_PROCESSES))
    if processes <= 1 or len(rows) < MIN_ROWS or threading.active_count() > 1 or "fork" not in multiprocessing.get_all_start_methods():
        return [function(row) for row in rows]
    _SHARED = (function, rows)
    try:
        ranges = [(start, min(start + _CHUNK_ROWS, len(rows))) for start in range(0, len(rows), _CHUNK_ROWS)]
        with multiprocessing.get_context("fork").Pool(processes) as pool:
            return [answer for chunk in pool.map(_apply_range, ranges, chunksize=1) for answer in chunk]
    finally:
        _SHARED = None
