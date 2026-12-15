"""Measure how long a database snapshot takes on a SYNTHETIC database of realistic size (SQLITE_MIGRATION_PLAN section 7).

Everything is generated here from random text in a fresh temp folder; no file under data/ is read, and nothing real is copied. The row counts
and sizes follow docs/redesign/STORAGE_BASELINE.md (scored 19.5 k rows / 284 MB, history 20.7 k / 172 MB, discovered 4.1 k / 28 MB, filtered 8 MB);
the ledger, paid-answer and run counts were never measured (private folders) and are ESTIMATES, set below and changeable by flags.

    .venv/bin/python scripts/measure_snapshot_time.py [--scale 1.0] [--keep-dir]

Prints counts, sizes and seconds only. The temp folder is removed at the end unless --keep-dir.
"""

from __future__ import annotations

import argparse
import os
import random
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from storage import connect, create_snapshot, tx  # noqa: E402
from storage.isolation import real_data_roots  # noqa: E402

# (rows, bytes per row of the big text column) per table. Bytes per row = table size / rows from the baseline.
SHAPE = {
    "jobs": (19_500, 6_500),  # row_json; job_text (5.5 KB) and job_facts (1.5 KB) per job are added below: 13.5 KB a job in all = 284 MB / 19.5 k less indexes
    "job_history": (20_700, 8_300),
    "discovered_jobs": (4_055, 6_900),
    "filtered_ads": (2_000, 4_000),  # 8 MB in the baseline; the row count is an estimate
    "job_state": (3_000, 0),  # estimate
    "ai_ledger": (20_000, 300),  # estimate
    "paid_answers": (40_000, 1_500),  # estimate
    "runs": (500, 2_000),  # estimate
}


def blob(rng: random.Random, size: int) -> str:
    return rng.randbytes(max(size // 2, 1)).hex()[:size]


def build(conn, scale: float, rng: random.Random) -> None:
    def n(table: str) -> int:
        return int(SHAPE[table][0] * scale)

    def chunks(total: int, size: int = 500):
        for start in range(0, total, size):
            yield range(start, min(start + size, total))

    for part in chunks(n("jobs")):
        with tx(conn, "write"):
            conn.executemany(
                "INSERT INTO jobs (job_id, match_key, title, match_score, jobops_score, row_json, row_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 't')",
                [(f"j{i}", f"k{i}", f"Title {i}", rng.random() * 100, rng.randint(0, 100), blob(rng, SHAPE["jobs"][1])) for i in part],
            )
            conn.executemany("INSERT INTO job_text (job_id, description, text_hash) VALUES (?, ?, ?)", [(f"j{i}", blob(rng, 5_500), f"h{i}") for i in part])
            conn.executemany("INSERT INTO job_facts (job_id, fingerprint, facts_json, row_version) VALUES (?, ?, ?, 1)", [(f"j{i}", f"f{i}", blob(rng, 1_500)) for i in part])
    for part in chunks(n("job_history")):
        with tx(conn, "write"):
            conn.executemany(
                "INSERT INTO job_history (job_id, first_seen, last_seen, entry_json, row_version) VALUES (?, 't', 't', ?, 1)",
                [(f"j{i}", blob(rng, SHAPE["job_history"][1])) for i in part],
            )
    for part in chunks(n("discovered_jobs")):
        with tx(conn, "write"):
            conn.executemany("INSERT INTO discovered_jobs (job_id, row_json, row_version) VALUES (?, ?, 1)", [(f"j{i}", blob(rng, SHAPE["discovered_jobs"][1])) for i in part])
    for part in chunks(n("filtered_ads")):
        with tx(conn, "write"):
            conn.executemany("INSERT INTO filtered_ads (job_id, reason, row_json) VALUES (?, 'r', ?)", [(f"j{i}", blob(rng, SHAPE["filtered_ads"][1])) for i in part])
    for part in chunks(n("job_state")):
        with tx(conn, "write"):
            conn.executemany("INSERT INTO job_state (match_key, job_id, status) VALUES (?, ?, 'saved')", [(f"k{i}", f"j{i}") for i in part])
    for part in chunks(n("ai_ledger")):
        with tx(conn, "write"):
            conn.executemany(
                "INSERT INTO ai_ledger (at, feature, class, cost_usd, outcome, row_json) VALUES (?, 'f', 'c', 0.01, 'ok', ?)",
                [(f"2026-12-{1 + i % 28:02d}", blob(rng, SHAPE["ai_ledger"][1])) for i in part],
            )
    for part in chunks(n("paid_answers")):
        with tx(conn, "write"):
            conn.executemany(
                "INSERT INTO paid_answers (feature, answer_key, answer_json, created_at, row_version) VALUES ('f', ?, ?, 't', 1)",
                [(f"a{i}", blob(rng, SHAPE["paid_answers"][1])) for i in part],
            )
    for part in chunks(n("runs")):
        with tx(conn, "write"):
            conn.executemany("INSERT INTO runs (run_id, kind, started_at, record_json) VALUES (?, 'k', 't', ?)", [(f"r{i}", blob(rng, SHAPE["runs"][1])) for i in part])


def mb(path: Path) -> float:
    return path.stat().st_size / 1e6


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scale", type=float, default=1.0, help="multiply every row count (the baseline's 5x point is --scale 5)")
    parser.add_argument("--keep-dir", action="store_true")
    args = parser.parse_args()

    work = Path(tempfile.mkdtemp(prefix="holojob-snapshot-measure-")).resolve()
    if any(str(work) == r or str(work).startswith(r + os.sep) for r in real_data_roots()):
        raise SystemExit("refusing to run under the real data folder")
    print(f"synthetic database in a temp folder (removed at the end); scale {args.scale}")
    try:
        file = work / "holojob.db"
        conn = connect(file)
        started = time.monotonic()
        build(conn, args.scale, random.Random(1))
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        print(f"built in {time.monotonic() - started:.1f} s; database {mb(file):.0f} MB; rows " + ", ".join(f"{t} {conn.execute(f'SELECT count(*) FROM {t}').fetchone()[0]}" for t in SHAPE))

        raw = work / "raw-vacuum.db"
        started = time.monotonic()
        conn.execute("VACUUM INTO ?", (str(raw),))
        print(f"VACUUM INTO alone: {time.monotonic() - started:.1f} s ({mb(raw):.0f} MB)")
        raw.unlink()

        folder = work / "snapshots"
        for group, times in (("cutover", 1), ("recalculate", 4)):
            for attempt in range(1, times + 1):
                result = create_snapshot(conn, folder, group)
                print(f"snapshot {group} #{attempt} (copy + verify + retention): {result['seconds']:.1f} s, {result['bytes'] / 1e6:.0f} MB, removed {len(result['removed'])} older")
        print(f"files kept: {sorted(p.name[:11] for p in folder.iterdir())}")
        conn.close()
    finally:
        if not args.keep_dir:
            shutil.rmtree(work)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
