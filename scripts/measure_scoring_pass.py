#!/usr/bin/env python3
"""Scoring pass speed on a scratch copy of the data (no model call, no network; real data is only read).

    run LABEL [--python-src DIR] [--scratch DIR] [--workers N]
        one full scoring pass (`run_scoring.score`) on a COPY of the real data in a private temp dir, python code from DIR (default: this checkout's python/).
        Prints the time of each phase (role class, stamps, score_jobs, after-scoring stamps, write) and writes SCRATCH/sp-LABEL.json: per row and field a short hash
        (run times removed) and a digest, mode 600. Nothing of a row's content is written.
    profile [--rows N] [--scratch DIR]
        cProfile of `score_job` over N rows spread evenly over the same input (the corpus term rarity is built from all of them, as in a real pass); prints the share of the
        functions that matter, by cumulative time. Function names and times only.
    compare A B
        row-for-row comparison of two `run` outputs (ids and field names only; exit 1 if anything differs).

Same copy and hash machinery as measure_package9.py (the copy list is extended with the stamp caches a real pass reads: job-ops, qualification, fit assessments).
"""

from __future__ import annotations

import argparse
import cProfile
import json
import os
import pstats
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import measure_package2 as m2  # noqa: E402
import measure_package9 as m9  # noqa: E402
from measure_tmp import private_tempdir  # noqa: E402

m2.COPY_FILES = [*m2.COPY_FILES, "cache/jobops-fit.json", "cache/qualification.json", "cache/fit-assessments.json", "jobs/reading-answers.json", "jobs/kept_ads.json"]


def _timed(module, name: str, phases: dict):
    """Wrap `module.name` so its calls add to phases[name]."""
    original = getattr(module, name)

    def wrapper(*args, **kwargs):
        start = time.time()
        try:
            return original(*args, **kwargs)
        finally:
            phases[name] = phases.get(name, 0.0) + time.time() - start

    setattr(module, name, wrapper)


def _prepare(tmp: Path, src: Path):
    m2.ROOT = ROOT  # src/ and config/ come from this checkout
    m2.mirror(tmp)
    shutil.rmtree(tmp / "python")
    shutil.copytree(src, tmp / "python", ignore=shutil.ignore_patterns("__pycache__"))
    sys.path.insert(0, str(tmp / "python" / "job_scoring"))
    sys.path.append(str(tmp / "python"))
    import run_scoring  # imported from the copy: its ROOT is tmp

    assert Path(run_scoring.ROOT) == tmp, run_scoring.ROOT
    return run_scoring


def cmd_run(args) -> int:
    scratch = Path(args.scratch).resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    src = Path(args.python_src).resolve()
    with private_tempdir("holojob-sp-", dir=scratch) as tmp:
        run_scoring = _prepare(tmp, src)
        phases: dict[str, float] = {}
        for name in ("score_jobs", "write_text_with_backup"):
            _timed(run_scoring, name, phases)
        for module, name in ((run_scoring.role_class, "label"), (run_scoring.role_class, "ceiling"), (run_scoring.qualification, "stamp_quietly"),
                             (run_scoring.fit_assess, "stamp_quietly"), (run_scoring.jobops_fit, "stamp_quietly"), (run_scoring.manual_jobs, "with_manual")):
            _timed(module, name, phases)
        out = tmp / "scored.json"
        sys.argv = ["run_scoring.py", "--output", str(out), "--workers", str(args.workers)]
        ns = run_scoring.parse_args()
        t0 = time.time()
        code = run_scoring.score(ns)
        wall = time.time() - t0
        rows = json.loads(out.read_text(encoding="utf-8")).get("jobs") or []
        summary = m9._summary(args.label, rows, code, wall)
        summary["phases"] = {k: round(v, 1) for k, v in sorted(phases.items())}
        dest = scratch / f"sp-{args.label}.json"
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, sort_keys=True)
        print(f"{args.label}: exit={code} rows={len(rows)} pass={wall:.1f}s digest={summary['digest'][:12]}")
        for name, seconds in sorted(summary["phases"].items(), key=lambda item: -item[1]):
            print(f"  {name:24s} {seconds:8.1f} s")
    return 0


def cmd_profile(args) -> int:
    scratch = Path(args.scratch).resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    with private_tempdir("holojob-sp-", dir=scratch) as tmp:
        run_scoring = _prepare(tmp, ROOT / "python")
        import scorer

        captured: dict = {}
        real_score_jobs = scorer.score_jobs

        def sampled(jobs, intelligence, enhancer=None, workers=8):
            # Same corpus (term rarity over every row) as the real pass; the profile covers an even sample of the rows.
            idf = scorer.build_idf([job for job in jobs if scorer.row_state.in_idf_corpus(job)])
            step = max(1, len(jobs) // args.rows)
            sample = jobs[::step]
            prof = cProfile.Profile()
            start = time.time()
            prof.enable()
            for job in sample:
                scorer.score_job(job, intelligence, None, idf)
            prof.disable()
            captured.update(profile=prof, rows=len(sample), total=len(jobs), seconds=time.time() - start)
            raise SystemExit(0)  # the sample is all this command needs

        run_scoring.score_jobs = sampled
        out = tmp / "scored.json"
        sys.argv = ["run_scoring.py", "--output", str(out), "--workers", "1"]
        try:
            run_scoring.score(run_scoring.parse_args())
        except SystemExit:
            pass
        run_scoring.score_jobs = real_score_jobs
        prof = captured["profile"]
        print(f"profiled {captured['rows']} of {captured['total']} rows, {captured['seconds']:.1f} s under the profiler")
        stats = pstats.Stats(prof)
        stats.sort_stats("cumulative")
        rows = []
        for (filename, line, name), (_cc, nc, tt, ct, _callers) in stats.stats.items():
            if "python" in filename and "site-packages" not in filename:
                rows.append((ct, tt, nc, f"{Path(filename).name}:{name}"))
        total = max(r[0] for r in rows)
        print(f"{'cumulative':>11} {'share':>6} {'own':>8} {'calls':>9}  function")
        for ct, tt, nc, label in sorted(rows, reverse=True)[: args.top]:
            print(f"{ct:11.2f} {100 * ct / total:5.1f}% {tt:8.2f} {nc:9d}  {label}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run")
    run.add_argument("label")
    run.add_argument("--python-src", default=str(ROOT / "python"))
    run.add_argument("--scratch", default=str(ROOT / "logs"))
    run.add_argument("--workers", type=int, default=8)
    prof = sub.add_parser("profile")
    prof.add_argument("--rows", type=int, default=800)
    prof.add_argument("--top", type=int, default=40)
    prof.add_argument("--scratch", default=str(ROOT / "logs"))
    cmp_ = sub.add_parser("compare")
    cmp_.add_argument("a")
    cmp_.add_argument("b")
    args = ap.parse_args()
    if args.cmd == "run":
        return cmd_run(args)
    if args.cmd == "profile":
        return cmd_profile(args)
    return m9.cmd_compare(args)


if __name__ == "__main__":
    raise SystemExit(main())
