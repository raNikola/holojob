#!/usr/bin/env python3
"""Time and profile a call-free Reading pass of Re-scrape (owner brief 2026-12-14), on a scratch copy of the data. No model call, no network, no write to the real data.

    measure_reading_pass.py --snapshot DIR --scratch DIR [--python-src DIR]

The pass is the real code path of `enrich_jobs.py --rescrape ... --rank-ids ... --target N` with `--max-usd 0 --max-ads 0` (the budget used up, as in the 2nd and 3rd pass of
the 2026-12-09 run), so it plans, walks and writes its own files in the scratch copy and sends nothing; the sockets of this process are also closed (`connect` raises), so a call
could not leave even by mistake. First the fit-line step (`jobops_fit.py --emit-fit-ids / --emit-reading-ids`), then the reading step under cProfile. Prints seconds, rusage and
function names; no ad text. The scratch copy is removed on exit.
"""

from __future__ import annotations

import argparse
import cProfile
import os
import pstats
import resource
import socket
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import measure_scoring_pass as sp  # noqa: E402
from measure_tmp import private_tempdir  # noqa: E402


def _no_network(*_a, **_k):
    raise OSError("measure_reading_pass: no network")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--snapshot", required=True)
    ap.add_argument("--scratch", required=True)
    ap.add_argument("--python-src", default=str(ROOT / "python"))
    ap.add_argument("--top", type=int, default=25)
    args = ap.parse_args()
    socket.socket.connect = _no_network
    socket.socket.connect_ex = _no_network
    scratch = Path(args.scratch).resolve()
    with private_tempdir("holojob-rp-", dir=scratch) as tmp:
        sp._prepare(tmp, Path(args.python_src).resolve(), Path(args.snapshot).resolve())
        sys.path.insert(0, str(tmp / "python" / "job_scoring"))
        import enrich_jobs
        import jobops_fit

        data = tmp / "data"
        scored = data / "jobs" / "scored_jobs.json"
        fit_ids, rank_ids = tmp / "fit.json", tmp / "rank.json"
        run_start = datetime.now(timezone.utc).isoformat()
        t0 = time.time()
        code = jobops_fit.main(["--emit-fit-ids", str(fit_ids), "--min-fit-score", "70", "--emit-reading-ids", str(rank_ids), "--scored", str(scored),
                                "--group", "rank", "--run-start", run_start])
        print(f"fit-line: exit {code}, {time.time() - t0:.1f} s")
        sys.argv = ["enrich_jobs.py", "--rescrape", "--manual", "--workers", "8", "--max-usd", "0", "--max-ads", "0", "--run-start", run_start, "--group", "rank",
                    "--only-ids", str(fit_ids), "--rank-ids", str(rank_ids), "--target", "200", "--walk-cap", "0", "--scored", str(scored)]
        r0 = resource.getrusage(resource.RUSAGE_SELF)
        prof, t0 = cProfile.Profile(), time.time()
        prof.enable()
        try:
            code = enrich_jobs.main()
        finally:
            prof.disable()
        wall = time.time() - t0
        r1 = resource.getrusage(resource.RUSAGE_SELF)
        print(f"reading (call-free): exit {code}, {wall:.1f} s under the profiler; user {r1.ru_utime - r0.ru_utime:.1f} s, system {r1.ru_stime - r0.ru_stime:.1f} s, "
              f"block reads {r1.ru_inblock - r0.ru_inblock}, block writes {r1.ru_oublock - r0.ru_oublock}, max RSS {r1.ru_maxrss // 1024} MB")
        stats = pstats.Stats(prof)
        for key in ("tottime", "cumulative"):
            print(f"--- by {key}")
            rows = [(tt if key == "tottime" else ct, nc, f"{Path(f).name}:{ln}:{fn}") for (f, ln, fn), (_cc, nc, tt, ct, _c) in stats.stats.items()]
            for value, nc, label in sorted(rows, reverse=True)[: args.top]:
                print(f"{value:9.2f} s {nc:10d}  {label}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
