#!/usr/bin/env python3
"""Storage baseline, Python side (TD-01, owner brief 2026-12-15). READ ONLY on the data: files are opened for reading; nothing is written, copied or backed up.

Anything that would write production data (a single-job update, Recalculate scores, a history rebuild) is measured in memory only: load, transform, serialize the
whole structure, drop the text. Output: timings, byte counts, counts and peak memory. No id, title, company or text is printed.

Run it again after a storage migration with the same arguments and compare the same keys. Pair of `scripts/measure-storage-baseline.js` (the Node list route).

    .venv/bin/python scripts/measure_storage_baseline.py [--root /mnt/storage/apps/holojob] [--scales 1,2,3,5,10] [--repeats 3] [--min-avail-mb 6000] [--cases a,b] > baseline.json

Method
  * One child process per measurement (a fresh process is NOT a cold filesystem cache: the page cache is never dropped, the files are most likely cached).
  * The driver is a separate process: it watches MemAvailable and kills the child (SIGKILL, by its pid) when it falls under --min-avail-mb. Nothing stays running.
  * Scales above 1 are built in memory by repeating the records with new ids. Scales 1 and 2 run --repeats times (median and range), the others once; a scale whose
    predicted memory (the 1x peak times the scale, plus 10 %) would cross the margin is not run and is reported as skipped.
  * The synthetic text is serialized in memory and parsed again, so "parse at Nx" is the parse of an Nx document held in memory, not a disk read.
Cases: scored, history, recalc, history_filter, sqlite.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import platform
import resource
import signal
import sqlite3
import statistics
import subprocess
import sys
import time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

HERE = Path(__file__).resolve().parent
CODE = HERE.parent


def avail_mb() -> float:
    with open("/proc/meminfo") as f:
        for line in f:
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) / 1024
    return 0.0


def rss_mb() -> float:
    with open("/proc/self/status") as f:
        for line in f:
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) / 1024
    return 0.0


def peak_mb() -> dict:
    return {"self": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024), "children": round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024)}


class Clock:
    def __init__(self):
        self.t = {}

    def __call__(self, name):
        clock = self

        class _C:
            def __enter__(self):
                self.t0 = time.perf_counter()

            def __exit__(self, *exc):
                clock.t[name] = round((time.perf_counter() - self.t0) * 1000, 1)

        return _C()


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def with_ids(rows: list, copy: int) -> list:
    """A copy of `rows` with new ids (a JSON round trip: independent objects, so the memory is the real memory of a larger file)."""
    out = json.loads(json.dumps(rows))
    for r in out:
        r["jobId"] = f"{r['jobId']}~{copy}"
    return out


def scale_list(rows: list, scale: int) -> list:
    if scale <= 1:
        return rows
    text = json.dumps(rows)
    out = list(rows)
    for c in range(1, scale):
        part = json.loads(text)
        for r in part:
            r["jobId"] = f"{r['jobId']}~{c}"
        out.extend(part)
    return out


def scale_ledger(ledger: dict, scale: int) -> dict:
    if scale <= 1:
        return ledger
    text = json.dumps(ledger["jobs"])
    jobs = dict(ledger["jobs"])
    for c in range(1, scale):
        for k, v in json.loads(text).items():
            jobs[f"{k}~{c}"] = v
    return {**ledger, "jobs": jobs}


# ---------------------------------------------------------------- the cases (child side)

def case_scored(root: Path, scale: int) -> dict:
    sys.path.insert(0, str(CODE / "python/job_scoring"))
    import fast_json

    clock, out = Clock(), {}
    path = root / "data/jobs/scored_jobs.json"
    with clock("read_ms"):
        raw = path.read_bytes()
    out["file_bytes"] = len(raw)
    with clock("parse_1x_ms"):
        doc = json.loads(raw)
    out["rows_1x"] = len(doc["jobs"])
    out["rss_after_parse_1x_mb"] = round(rss_mb())
    del raw
    if scale > 1:
        doc = {"meta": doc["meta"], "jobs": scale_list(doc["jobs"], scale)}
    out["rows"] = len(doc["jobs"])
    out["rss_after_build_mb"] = round(rss_mb())
    with clock("serialize_prod_ms"):  # python/job_scoring/fast_json.dumps_scored: what run_scoring writes (indent 2, several processes)
        text = fast_json.dumps_scored(doc)
    out["serialized_bytes"] = len(text.encode("utf-8"))
    if scale == 1:
        with clock("serialize_plain_indent2_ms"):  # json.dumps(indent=2) in one process: what the other writers use
            json.dumps(doc, indent=2)
        with clock("serialize_compact_ms"):
            json.dumps(doc, separators=(",", ":"))
    # a single-job update = change one row, then the whole file again (the only way the file store can do it); in memory, the text is dropped
    doc["jobs"][len(doc["jobs"]) // 2]["status"] = "saved"
    with clock("single_update_serialize_ms"):
        text2 = fast_json.dumps_scored(doc)
    out["single_update_bytes_rewritten"] = len(text2.encode("utf-8"))
    with clock("hash_for_backup_check_ms"):  # the pre-rescore backup is read back and hash-checked (auto_backup.py): one sha256 pass of the same size
        hashlib.sha256(text2.encode("utf-8")).hexdigest()
    del doc, text2
    with clock("parse_at_scale_ms"):
        json.loads(text)
    out["rss_after_all_mb"] = round(rss_mb())
    return {"timings": clock.t, "info": out}


def case_history(root: Path, scale: int) -> dict:
    clock, out = Clock(), {}
    path = root / "data/jobs/job_history.json"
    with clock("read_ms"):
        raw = path.read_bytes()
    out["file_bytes"] = len(raw)
    with clock("parse_1x_ms"):
        ledger = json.loads(raw)
    out["entries_1x"] = len(ledger["jobs"])
    del raw
    ledger = scale_ledger(ledger, scale)
    out["entries"] = len(ledger["jobs"])
    with clock("serialize_prod_ms"):  # job_history.save: json.dumps(ledger, indent=2), the pure-Python encoder
        text = json.dumps(ledger, indent=2)
    out["serialized_bytes"] = len(text.encode("utf-8"))
    first = next(iter(ledger["jobs"]))
    ledger["jobs"][first]["lastSeen"] = ledger["jobs"][first].get("lastSeen")
    with clock("single_update_serialize_ms"):
        text2 = json.dumps(ledger, indent=2)
    out["single_update_bytes_rewritten"] = len(text2.encode("utf-8"))
    del text2, ledger
    with clock("parse_at_scale_ms"):
        json.loads(text)
    out["rss_after_all_mb"] = round(rss_mb())
    return {"timings": clock.t, "info": out}


def case_history_filter(root: Path, scale: int) -> dict:
    """History load and filter: the Python read of every ad behind the Jobs list (`all_ads.py`: classify each ledger entry, build the rows, serialize the answer)."""
    all_ads = load_module("all_ads", CODE / "python/job_discovery/all_ads.py")
    jobs = root / "data/jobs"
    clock, out = Clock(), {}
    with clock("read_ledger_ms"):  # read + parse, as the route's reader does
        ledger = all_ads.stored(root, "job_history", slim=True) or {"jobs": {}}  # None: no ledger yet
    with clock("read_filtered_ms"):
        store, state = all_ads.filtered_state(all_ads.stored(root, "filtered_ads"))
    ledger = scale_ledger(ledger, scale)
    out["entries"] = len(ledger["jobs"])
    with clock("build_rows_ms"):  # classify + row per entry
        answer = all_ads.build(ledger, store, state)
    out["rows"] = len(answer.get("rows", []))
    with clock("serialize_answer_ms"):  # what goes down the pipe to Node
        text = json.dumps(answer)
    out["answer_bytes"] = len(text)
    # a plain filter over the held ledger (open, one provider, seen in the last 14 days): the cost of a query the file store answers by a scan
    with clock("scan_filter_ms"):
        cutoff = "2026-12-01"
        n = sum(1 for e in ledger["jobs"].values() if not e.get("closedAt") and (e.get("lastSeen") or "") >= cutoff)
    out["scan_matches"] = n
    out["rss_after_all_mb"] = round(rss_mb())
    return {"timings": clock.t, "info": out}


def case_recalc(root: Path, scale: int) -> dict:
    """Recalculate scores without writing: load inputs, score_jobs (the transform), build the payload, serialize. Stamps (profile, job-ops, qualification), the engine
    shadow and the backup/disk write are NOT included (they read caches or write); `storage_overhead_*` and `transform_ms` are kept apart so the two can be compared."""
    for sub in ("job_scoring", "match_engine", "job_discovery", "llm"):
        sys.path.insert(0, str(CODE / "python" / sub))
    sys.path.insert(0, str(CODE / "python"))
    import fast_json
    import scorer
    import job_history

    clock, out = Clock(), {}
    with clock("storage_load_intelligence_ms"):
        intelligence = json.loads((root / "data/intelligence/candidate-intelligence.json").read_text(encoding="utf-8"))
    with clock("storage_load_discovered_ms"):
        discovered = json.loads((root / "data/jobs/discovered_jobs.json").read_text(encoding="utf-8"))
    with clock("storage_load_ledger_ms"):
        ledger = job_history.load(root / "data/jobs/job_history.json", read_only=True)
    jobs = discovered["jobs"]
    out["discovered_rows_1x"] = len(jobs)
    all_ads = load_module("all_ads_r", CODE / "python/job_discovery/all_ads.py")
    with clock("transform_open_search_rows_ms"):
        extra = job_history.open_search_rows(ledger, {j.get("jobId") for j in jobs}, wanted=all_ads.absent_test(ledger))
    jobs = [*jobs, *extra]
    out["rows_to_score_1x"] = len(jobs)
    del ledger
    jobs = scale_list(jobs, scale)
    out["rows_to_score"] = len(jobs)
    out["rss_before_scoring_mb"] = round(rss_mb())
    with clock("transform_score_jobs_ms"):  # Fit / Eligibility / caps: pure, no I/O
        scored = scorer.score_jobs(jobs, intelligence, None, workers=8)
    out["scored_rows"] = len(scored)
    payload = {"meta": {"generatedAt": "x", "jobCount": len(scored)}, "jobs": scored}
    with clock("storage_overhead_serialize_ms"):
        text = fast_json.dumps_scored(payload)
    out["output_bytes"] = len(text.encode("utf-8"))
    with clock("storage_overhead_hash_ms"):
        hashlib.sha256(text.encode("utf-8")).hexdigest()
    out["rss_after_all_mb"] = round(rss_mb())
    out["not_measured"] = "disk write, the pre-rescore backup copy (one read, one write, one read-back and hash of the old file), fsync, rename"
    return {"timings": clock.t, "info": out}


def case_sqlite(root: Path, scale: int) -> dict:
    """INDICATIVE ONLY: Python's built-in sqlite3 on `:memory:` loaded from the same rows. Not a migration test: no persistence, no durability, no disk I/O,
    one connection, no concurrent writer. The row has a few real columns (the ones the list filters and sorts by) and the full row as one JSON text."""
    clock, out = Clock(), {}
    doc = read_store(root / "data/jobs/scored_jobs.json")
    rows = scale_list(doc["jobs"], scale)
    del doc
    out["rows"] = len(rows)
    out["sqlite_version"] = sqlite3.sqlite_version
    db = sqlite3.connect(":memory:")
    db.execute("""CREATE TABLE jobs (jobId TEXT PRIMARY KEY, provider TEXT, title TEXT, company TEXT, location TEXT, isRemote INTEGER, datePosted TEXT, firstSeen TEXT,
                  lastSeen TEXT, isClosed INTEGER, status TEXT, matchScore INTEGER, jobopsScore INTEGER, matchLabel TEXT, readStatus TEXT, data TEXT) WITHOUT ROWID""")
    with clock("create_and_insert_ms"):  # includes the JSON text of every row
        db.executemany("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
            (r["jobId"], r.get("provider"), r.get("title"), r.get("company"), r.get("location"), int(bool(r.get("isRemote"))), r.get("datePosted"), r.get("firstSeen"),
             r.get("lastSeen"), int(bool(r.get("isClosed"))), r.get("status"), r.get("matchScore"), r.get("jobopsScore"), r.get("matchLabel"), r.get("readStatus"),
             json.dumps(r, separators=(",", ":"))) for r in rows))
        db.commit()
    with clock("build_indexes_ms"):
        db.execute("CREATE INDEX i_open_score ON jobs(isClosed, jobopsScore DESC)")
        db.execute("CREATE INDEX i_provider ON jobs(provider)")
        db.execute("CREATE INDEX i_last ON jobs(lastSeen)")
        db.execute("CREATE INDEX i_title ON jobs(title)")
        db.commit()
    out["db_bytes"] = db.execute("PRAGMA page_count").fetchone()[0] * db.execute("PRAGMA page_size").fetchone()[0]

    def timed(name, fn, n=7):
        runs = []
        for _ in range(n):
            t0 = time.perf_counter()
            fn()
            runs.append((time.perf_counter() - t0) * 1000)
        clock.t[name] = round(statistics.median(runs), 3)

    timed("q_list_page_ms", lambda: db.execute("SELECT jobId,title,company,location,jobopsScore,matchLabel FROM jobs WHERE isClosed=0 AND jobopsScore>=70 ORDER BY jobopsScore DESC, jobId LIMIT 50").fetchall())
    timed("q_search_title_ms", lambda: db.execute("SELECT jobId,title FROM jobs WHERE isClosed=0 AND title LIKE '%manager%' ORDER BY jobopsScore DESC LIMIT 50").fetchall())
    timed("q_sort_title_ms", lambda: db.execute("SELECT jobId,title FROM jobs WHERE isClosed=0 ORDER BY title LIMIT 50").fetchall())
    timed("q_counts_by_provider_ms", lambda: db.execute("SELECT provider, COUNT(*), SUM(jobopsScore>=70) FROM jobs WHERE isClosed=0 GROUP BY provider").fetchall())
    timed("q_recommended_count_ms", lambda: db.execute("SELECT COUNT(*) FROM jobs WHERE isClosed=0 AND jobopsScore>=70").fetchone())
    timed("q_one_full_row_ms", lambda: db.execute("SELECT data FROM jobs WHERE jobId=?", (rows[len(rows) // 2]["jobId"],)).fetchone())
    mid = rows[len(rows) // 3]["jobId"]
    timed("u_single_row_update_ms", lambda: db.execute("UPDATE jobs SET status='saved', data=json_set(data,'$.status','saved') WHERE jobId=?", (mid,)))
    # the same list query on the held Python list: what an in-memory scan costs here (not the Node route; context for the numbers above)
    def scan():
        hits = [r for r in rows if not r.get("isClosed") and (r.get("jobopsScore") or 0) >= 70]
        hits.sort(key=lambda r: (-(r.get("jobopsScore") or 0), r["jobId"]))
        return hits[:50]
    timed("python_scan_list_page_ms", scan, 3)
    out["rss_after_all_mb"] = round(rss_mb())
    return {"timings": clock.t, "info": out}


CASES = {"scored": case_scored, "history": case_history, "history_filter": case_history_filter, "recalc": case_recalc, "sqlite": case_sqlite}


# ---------------------------------------------------------------- the driver

def run_child(case: str, scale: int, root: Path, margin: float, timeout: int) -> dict:
    cmd = [sys.executable, str(Path(__file__).resolve()), "--child", case, "--scale", str(scale), "--root", str(root)]
    t0 = time.time()
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    low = avail_mb()
    killed = None
    while proc.poll() is None:
        a = avail_mb()
        low = min(low, a)
        if a < margin:
            killed = f"MemAvailable {round(a)} MB under the margin {round(margin)} MB"
        elif time.time() - t0 > timeout:
            killed = f"timeout {timeout}s"
        if killed:
            os.killpg(proc.pid, signal.SIGKILL)
            break
        time.sleep(0.2)
    out, err = proc.communicate()
    wall = round(time.time() - t0, 1)
    if killed:
        return {"aborted": killed, "wall_s": wall, "min_avail_mb": round(low)}
    if proc.returncode != 0:
        return {"failed": err.strip().splitlines()[-1][:200] if err.strip() else f"exit {proc.returncode}", "wall_s": wall}
    res = json.loads(out.strip().splitlines()[-1])
    res["wall_s"], res["min_avail_mb"] = wall, round(low)
    return res


def summarize(runs: list[dict]) -> dict:
    ok = [r for r in runs if "timings" in r]
    if not ok:
        return {"runs": runs}
    keys = ok[0]["timings"].keys()
    return {
        "info": ok[0]["info"],
        "timings_ms": {k: {"median": statistics.median(r["timings"][k] for r in ok), "min": min(r["timings"][k] for r in ok), "max": max(r["timings"][k] for r in ok)} for k in keys},
        "peak_rss_mb": {"median": statistics.median(r["peak_mb"]["self"] for r in ok), "max": max(r["peak_mb"]["self"] for r in ok), "children_max": max(r["peak_mb"]["children"] for r in ok)},
        "wall_s": [r["wall_s"] for r in ok], "min_avail_mb": min(r["min_avail_mb"] for r in ok), "n": len(ok),
    }


def environment(root: Path, margin: float) -> dict:
    cpu = next((l.split(":", 1)[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")), "?")
    mem = {l.split(":")[0]: int(l.split()[1]) // 1024 for l in open("/proc/meminfo") if l.split(":")[0] in ("MemTotal", "MemAvailable", "SwapTotal")}
    jobs = root / "data/jobs"
    big = {p.name: p.stat().st_size for p in sorted(jobs.iterdir()) if p.is_file() and p.stat().st_size > 10_000_000 and ".bak" not in p.name and "pre-" not in p.name}
    return {"date": time.strftime("%Y-%m-%d %H:%M:%S"), "cpu": cpu, "cpus": os.cpu_count(), "mem_mb": mem, "python": platform.python_version(), "sqlite": sqlite3.sqlite_version,
            "min_avail_mb_margin": margin, "stores_over_10mb_bytes": big, "page_cache": "not dropped: a fresh process is not a cold filesystem cache"}


def database_sizes(root: Path) -> dict | None:
    """Size of the database and its WAL, and row counts (plan section 10). Read only; None without a database."""
    path = root / "data/db/holojob.db"
    if not path.is_file():
        return None
    wal = path.with_name(path.name + "-wal")
    out = {"database_bytes": path.stat().st_size, "wal_bytes": wal.stat().st_size if wal.is_file() else 0}
    db = sqlite3.connect(f"file:{path.resolve()}?mode=ro", uri=True, timeout=10)
    try:
        present = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        out["rows"] = {t: db.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("jobs", "job_history", "filtered_ads", "ai_ledger", "paid_answers", "applications") if t in present}
    finally:
        db.close()
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", type=Path, default=Path("/mnt/storage/apps/holojob"))
    ap.add_argument("--scales", default="1,2,3,5,10")
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--min-avail-mb", type=float, default=6000)
    ap.add_argument("--timeout", type=int, default=1500)
    ap.add_argument("--cases", default=",".join(CASES))
    ap.add_argument("--child")
    ap.add_argument("--scale", type=int, default=1)
    args = ap.parse_args()
    if args.child:
        res = CASES[args.child](args.root, args.scale)
        res["peak_mb"] = peak_mb()
        print(json.dumps(res))
        return 0
    result = {"environment": environment(args.root, args.min_avail_mb), "database": database_sizes(args.root), "cases": {}}
    for case in args.cases.split(","):
        result["cases"][case] = {}
        one_x_peak = None
        for scale in (int(s) for s in args.scales.split(",")):
            key = f"{scale}x"
            if one_x_peak is not None:
                predicted = one_x_peak * scale * 1.1
                if avail_mb() - predicted < args.min_avail_mb:
                    result["cases"][case][key] = {"skipped": f"predicted peak about {round(predicted)} MB, only {round(avail_mb())} MB available over a {round(args.min_avail_mb)} MB margin"}
                    continue
            runs = [run_child(case, scale, args.root, args.min_avail_mb, args.timeout) for _ in range(args.repeats if scale <= 2 else 1)]
            result["cases"][case][key] = summarize(runs)
            ok = [r for r in runs if "peak_mb" in r]
            if scale == 1 and ok:
                one_x_peak = max(r["peak_mb"]["self"] for r in ok)
            if any("aborted" in r for r in runs):
                break
            print(f"# {case} {key} done", file=sys.stderr, flush=True)
    print(json.dumps(result, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
