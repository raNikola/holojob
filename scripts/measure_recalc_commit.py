#!/usr/bin/env python3
"""The length of Recalculate's final commit if the scored store were master (owner decision 2026-12-15, D). TEMP DATA ONLY, synthetic rows.

    measure_recalc_commit.py ROOT_DIR [ROWS] [SCALE]

Builds ROWS scored rows (about 5 KB of ad text, 12 facts each, like the real file), imports them, then times the whole-store replace Recalculate would do in ONE
write transaction (`store.clear` + `store.insert`), at 1x and at SCALE x the rows: seconds, WAL size just after the commit and after a passive checkpoint, database size.
A second connection reads during the commit to show readers are not blocked (WAL)."""
import json
import os
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
os.environ.setdefault("HOLOJOB_DB_ISOLATION", "1")
from storage import porting  # noqa: E402
from storage.connect import connect  # noqa: E402


def rows(n, offset=0):
    text = "Own the roadmap and the discovery work with engineering and design teams across the product. " * 52
    return [{"jobId": f"j{offset + i:07d}", "jobUrl": f"https://x.example/{offset + i}", "title": f"Product Manager {i}", "company": f"Acme {i % 800}", "location": "Remote",
             "provider": "greenhouse", "isRemote": True, "firstSeen": "2026-12-01T00:00:00Z", "lastSeen": "2026-12-14T00:00:00Z", "matchScore": 40 + i % 55, "qualification": "matched",
             "description": text + str(i), "llmFacts": {"workMode": "remote", "_fingerprint": f"f{i}", "mustHaves": [f"requirement {k} of ad {i}" for k in range(12)]},
             "requirementMarks": [{"req": f"r{k}", "mark": "yes"} for k in range(12)]} for i in range(n)]


def size(path):
    return round(path.stat().st_size / 1e6, 1) if path.exists() else 0.0


def run(root: Path, n: int):
    db_file = root / f"scored-{n}.db"
    conn = connect(db_file)
    store = porting.BY_NAME["scored"]
    doc = {"meta": {"generatedAt": "2026-12-14T00:00:00Z"}, "jobs": rows(n)}
    out = {"rows": n, "json_mb": round(len(json.dumps(doc)) / 1e6, 1)}
    t0 = time.perf_counter()
    conn.execute("BEGIN IMMEDIATE")
    store.insert(conn, doc)
    conn.execute("COMMIT")
    out["first_import_s"] = round(time.perf_counter() - t0, 2)
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    # the Recalculate commit: every row replaced (new text hash and new facts for the rows it touches; here all of them, the worst case)
    doc2 = {"meta": {"generatedAt": "2026-12-14T01:00:00Z"}, "jobs": [{**r, "matchScore": (r["matchScore"] or 0) + 1} for r in doc["jobs"]]}
    reads = []
    stop = threading.Event()

    def reader():
        rc = connect(db_file, read_only=True)
        while not stop.is_set():
            t = time.perf_counter()
            rc.execute("SELECT count(*), max(match_score) FROM jobs").fetchone()
            reads.append(time.perf_counter() - t)
            time.sleep(0.05)
        rc.close()
    thread = threading.Thread(target=reader)
    thread.start()
    t0 = time.perf_counter()
    conn.execute("BEGIN IMMEDIATE")
    store.clear(conn)
    store.insert(conn, doc2)
    conn.execute("COMMIT")
    out["replace_commit_s"] = round(time.perf_counter() - t0, 2)
    out["wal_mb_after_commit"] = size(Path(f"{db_file}-wal"))
    stop.set()
    thread.join()
    out["reader_max_ms_during_commit"] = round(max(reads) * 1000, 1) if reads else None
    t0 = time.perf_counter()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    out["checkpoint_s"] = round(time.perf_counter() - t0, 2)
    out["wal_mb_after_checkpoint"] = size(Path(f"{db_file}-wal"))
    out["db_mb"] = size(db_file)
    conn.close()
    return out


def seed(data: Path, n: int) -> None:
    """For scripts/measure-slim-index.mjs: a scored file of N synthetic rows, the shadow filled from it, the flag set."""
    from storage import shadow  # noqa: PLC0415
    assert str(data.resolve()) != "/srv/holojob/data"
    (data / "jobs").mkdir(parents=True, exist_ok=True)
    (data / "config").mkdir(parents=True, exist_ok=True)
    (data / "jobs" / "scored_jobs.json").write_text(json.dumps({"meta": {"generatedAt": "2026-12-14T00:00:00Z"}, "jobs": rows(n)}))
    (data / "config" / "storage.json").write_text(json.dumps({"scored_jobs": "shadow"}))
    print(shadow.refresh(data))


if __name__ == "__main__":
    if sys.argv[1] == "--seed":
        seed(Path(sys.argv[2]), int(sys.argv[3]))
        sys.exit(0)
    root = Path(sys.argv[1])
    root.mkdir(parents=True, exist_ok=True)
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 19500
    scale = int(sys.argv[3]) if len(sys.argv) > 3 else 5
    assert str(root.resolve()) != "/srv/holojob/data"
    for count in (n, n * scale):
        print(json.dumps(run(root, count)), flush=True)
