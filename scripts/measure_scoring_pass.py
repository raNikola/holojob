#!/usr/bin/env python3
"""Scoring pass speed, and the same rows before and after (no model call, no network; real data is only read).

    snapshot DEST
        copy what a scoring pass reads into the empty folder DEST (700 / 600): the database with SQLite's online backup (consistent while the
        server runs), config/ (with storage.json) and the JSON inputs. It holds private data: delete it when the measurement is done.
    run LABEL [--python-src DIR] [--data-snapshot DIR] [--scratch DIR] [--workers N]
        one full scoring pass (`run_scoring.score`) on a fresh working copy of the snapshot, made for this run alone, in an interpreter of its
        own. Code from DIR (default: this checkout's python/), with the src/ and db/ beside DIR. The pass may only read and write inside its working copy
        and every project module it loads must come from that tree; otherwise the run fails. Prints the time of each phase and writes
        SCRATCH/sp-LABEL.json: per row and field a short hash (run times removed) and a digest, mode 600. Nothing of a row's content is written.
    profile [--rows N] [--python-src DIR] [--data-snapshot DIR]
        cProfile of `score_job` over N rows spread evenly over the same input. Function names and times only.
    compare A B
        row-for-row comparison of two `run` outputs (ids and field names only; exit 1 if anything differs).

The old tree to compare against is commit bae298c (main before the whole package of TD-18, TD-11, TD-10, TD-17 and the notifications), so equal
rows show that none of those changes alters any score, not only TD-17:

    git archive bae298c python src db | tar -x -C OLD        then: run before --python-src OLD/python
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
# Nothing of the project is imported here: measure_reading_pass.py loads a pass into this same interpreter, from a tree of its choice.
from measure_tmp import PATH_OVERRIDES, harden, private_tempdir  # noqa: E402

PRODUCTION_DATA = "/mnt/storage/apps/holojob/data"
CHILD = Path(__file__).resolve().with_name("scoring_pass_child.py")
# The files of the data folder a scoring pass reads, beside config/ and the database. Secrets, backups, staging, resumes and applications are never copied.
DATA_FILES = (
    "intelligence/candidate-intelligence.json", "profile/candidate-profile.json", "profile/confirmed-facts.json",
    "jobs/discovered_jobs.json", "jobs/job_history.json", "jobs/manual_jobs.json", "jobs/job-state.json", "jobs/filtered_ads.json", "jobs/scored_jobs.json",
    "jobs/rescored_kept.json", "jobs/kept_ads.json", "jobs/pasted_descriptions.json", "jobs/reading-answers.json", "jobs/reading-answers.journal",
    "cache/llm_fit.json", "cache/fit3.json", "cache/jobops-fit.json", "cache/qualification.json", "cache/fit-assessments.json",
    "cache/fit3.json.journal", "cache/jobops-fit.json.journal", "cache/qualification.json.journal", "cache/fit-assessments.json.journal",
    "cache/engine.json", "cache/engine-calibration.json", "cache/requirement-frames.json", "cache/competency-evidence.json",
    "ai/settings.json", "ai/pricing-overrides.json", "competency-aliases.json", "profile-enrichment.json", "requirement-remap.json",
)
DATABASE = "db/holojob.db"


def real_data_dirs() -> list[str]:
    """Every folder that is the owner's data: the one HOLOJOB_DATA_DIR names, this checkout's, and the production one."""
    named = os.environ.get("HOLOJOB_DATA_DIR")
    return sorted({os.path.realpath(p) for p in (named, ROOT / "data", PRODUCTION_DATA) if p})


def source_data() -> Path:
    return Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data").resolve()


def take_snapshot(source: Path, dest: Path) -> None:
    """What a scoring pass reads of `source`, into the new or empty folder `dest`. The source is only read."""
    if not source.is_dir():
        raise SystemExit(f"no data folder at {source}")
    if dest == source or source in dest.parents:
        raise SystemExit("the snapshot may not be inside the data folder")
    if dest.exists() and any(dest.iterdir()):
        raise SystemExit(f"{dest} is not empty: a snapshot goes into a new folder")
    dest.mkdir(parents=True, exist_ok=True)
    os.chmod(dest, 0o700)
    for rel in DATA_FILES:
        if (source / rel).exists():
            (dest / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source / rel, dest / rel)
    if (source / "config").is_dir():
        shutil.copytree(source / "config", dest / "config", ignore=shutil.ignore_patterns("secrets"), dirs_exist_ok=True)
    if (source / DATABASE).exists():
        (dest / DATABASE).parent.mkdir(parents=True, exist_ok=True)
        os.close(os.open(dest / DATABASE, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        live = sqlite3.connect((source / DATABASE).as_uri() + "?mode=ro", uri=True, timeout=30)  # never a file copy of a live WAL database
        copy = sqlite3.connect(dest / DATABASE)
        try:
            live.backup(copy)
            copy.execute("PRAGMA journal_mode = DELETE")  # one quiet file: each run copies it as it is
        finally:
            copy.close()
            live.close()
    harden(dest)


def prepare_working_copy(work: Path, python_src: Path, snapshot: Path) -> Path:
    """work/{python,src,db,config} from the tree that holds `python_src`, work/data from the snapshot. Returns that tree."""
    tree = python_src.parent
    missing = [name for name, path in (("python", python_src), ("src", tree / "src"), ("db/migrations", tree / "db" / "migrations")) if not path.is_dir()]
    if missing:
        raise SystemExit(f"{tree} lacks {', '.join(missing)}: give a whole tree (git archive REV python src db)")
    if not (snapshot / "intelligence").is_dir():
        raise SystemExit(f"{snapshot} holds no snapshot (see `snapshot`)")
    ignore = shutil.ignore_patterns("__pycache__", "node_modules")
    shutil.copytree(python_src, work / "python", ignore=ignore)
    for name in ("src", "db", "config"):
        if (tree / name).is_dir():
            shutil.copytree(tree / name, work / name, ignore=ignore)
    shutil.copytree(snapshot, work / "data")
    harden(work / "data")
    return tree


def tree_manifest(tree: Path) -> dict[str, str]:
    """{path relative to the tree: sha256} of every file under its python/."""
    return {str(p.relative_to(tree)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (tree / "python").rglob("*") if p.is_file() and "__pycache__" not in p.parts}


def _prepare(tmp: Path, src: Path, snapshot: Path | None = None):
    """The working copy loaded into THIS interpreter (measure_reading_pass.py). `run` does not use it: its pass has an interpreter of its own."""
    if not snapshot:
        snapshot = tmp / "snapshot"
        take_snapshot(source_data(), snapshot)
    prepare_working_copy(tmp, src, snapshot)
    for name in PATH_OVERRIDES:
        os.environ.pop(name, None)
    os.environ["HOLOJOB_DATA_DIR"] = str(tmp / "data")  # the copied python resolves its data folder from this: it must never be the real one
    sys.path.insert(0, str(tmp / "python" / "job_scoring"))
    sys.path.append(str(tmp / "python"))
    import run_scoring  # imported from the copy: its ROOT is tmp

    assert Path(run_scoring.ROOT) == tmp, run_scoring.ROOT
    return run_scoring


def _run_child(args, tmp: Path, mode: str) -> int:
    """A working copy of its own in `tmp`, then the pass in a fresh interpreter. Returns the child's exit code."""
    if any(Path(real) == tmp or Path(real) in tmp.parents for real in real_data_dirs()):
        raise SystemExit("the scratch folder may not be inside the real data folder")
    if args.data_snapshot:
        snapshot = Path(args.data_snapshot).resolve()
    else:
        snapshot = tmp / "snapshot"
        take_snapshot(source_data(), snapshot)
    work = tmp / "work"
    work.mkdir(mode=0o700)
    tree = prepare_working_copy(work, Path(args.python_src).resolve(), snapshot)
    (work / "harness").mkdir()
    shutil.copy2(CHILD, work / "harness" / CHILD.name)
    (work / "tmp").mkdir()
    job = {"mode": mode, "work": str(work), "tree": str(tree), "manifest": tree_manifest(tree), "realData": real_data_dirs(),
           "workers": getattr(args, "workers", 1), "skipScoring": getattr(args, "skip_scoring", False), "profileParent": getattr(args, "profile_parent", False),
           "rows": getattr(args, "rows", 0), "top": getattr(args, "top", 0)}
    (work / "job.json").write_text(json.dumps(job), encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k not in PATH_OVERRIDES}
    env.update(HOLOJOB_DATA_DIR=str(work / "data"), TMPDIR=str(work / "tmp"))
    sys.stdout.flush()
    return subprocess.run([sys.executable, "-I", "-B", str(work / "harness" / CHILD.name), str(work / "job.json")], env=env, cwd=work).returncode


def cmd_snapshot(args) -> int:
    dest = Path(args.dest).resolve()
    take_snapshot(source_data(), dest)
    print(f"snapshot of {sum(1 for p in dest.rglob('*') if p.is_file())} files in {dest} (database {'included' if (dest / DATABASE).exists() else 'not present'})")
    return 0


def cmd_run(args) -> int:
    scratch = Path(args.scratch).resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    dest = scratch / f"sp-{args.label}.json"
    dest.unlink(missing_ok=True)  # a failed run leaves no result of an earlier one to compare
    with private_tempdir("holojob-sp-", dir=scratch) as tmp:
        code = _run_child(args, tmp, "run")
        if code:
            print(f"{args.label}: FAILED (exit {code}); nothing written", file=sys.stderr)
            return code
        import measure_package9 as m9  # the row hashes; imported only now, this process runs no pass

        report = json.loads((tmp / "work" / "report.json").read_text(encoding="utf-8"))
        written = (tmp / "work" / "scored.json").read_text(encoding="utf-8")
        rows = json.loads(written).get("jobs") or []
        summary = m9._summary(args.label, rows, report["exit"], report["wall"])
        # "jobs" is the last key of the file and holds no run time, so these bytes are the same from run to run when the rows and the writer are the same.
        summary["orderSha"] = hashlib.sha256("\n".join(str(r.get("jobId") or r.get("id")) for r in rows).encode()).hexdigest()
        summary["jobsBytesSha"] = hashlib.sha256(written[written.index('"jobs": ['):].encode("utf-8")).hexdigest()
        summary["jobsBytes"] = len(written) - written.index('"jobs": [')
        summary["phases"] = {k: round(v, 1) for k, v in sorted(report["phases"].items())}
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, sort_keys=True)
        print(f"{args.label}: exit={report['exit']} rows={len(rows)} pass={report['wall']:.1f}s digest={summary['digest'][:12]}")
        for name, seconds in sorted(summary["phases"].items(), key=lambda item: -item[1]):
            print(f"  {name:24s} {seconds:8.1f} s")
    return 0


def cmd_profile(args) -> int:
    scratch = Path(args.scratch).resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    with private_tempdir("holojob-sp-", dir=scratch) as tmp:
        return _run_child(args, tmp, "profile")


def cmd_compare(args) -> int:
    import measure_package9 as m9
    return m9.cmd_compare(args)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    inputs = argparse.ArgumentParser(add_help=False)
    inputs.add_argument("--python-src", default=str(ROOT / "python"), help="python/ of the tree to run; its src/ and db/ are used too (old tree: git archive bae298c python src db)")
    inputs.add_argument("--data-snapshot", default=None, help="the input: a folder made by `snapshot` (without it, one is made from the data folder for this run)")
    inputs.add_argument("--scratch", default=str(ROOT / "logs"))
    run = sub.add_parser("run", parents=[inputs])
    run.add_argument("label")
    run.add_argument("--workers", type=int, default=8)
    run.add_argument("--skip-scoring", action="store_true", help="do not score (rows are copied): times the serial phases only")
    run.add_argument("--profile-parent", action="store_true", help="cProfile of the pass's main process (the serial phases; the scoring processes are not profiled)")
    snap = sub.add_parser("snapshot")
    snap.add_argument("dest")
    prof = sub.add_parser("profile", parents=[inputs])
    prof.add_argument("--rows", type=int, default=800)
    prof.add_argument("--top", type=int, default=40)
    cmp_ = sub.add_parser("compare")
    cmp_.add_argument("a")
    cmp_.add_argument("b")
    args = ap.parse_args()
    return {"run": cmd_run, "snapshot": cmd_snapshot, "profile": cmd_profile, "compare": cmd_compare}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
