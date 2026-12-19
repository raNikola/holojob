"""The scoring pass of measure_scoring_pass.py, in an interpreter of its own. Never run by hand.

measure_scoring_pass.py copies this file into the working copy and starts it there with `python -I -B`, so nothing but the standard library is
loaded before the pass: every project module then comes from the working copy's python/. Standard library imports only at the top level.

Guard (an audit hook, set before any project module is loaded): the pass may write only inside the working copy, may read only there, in the
interpreter's own folders and in the system time zones, and may not start another program. So the real data, the snapshot, the checkout and the
source tree are all out of reach. After the pass every loaded project module is checked against the source tree it must come from. Either
failure fails the run.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from pathlib import Path

# Audit events that name a file system path, with the position of each path argument.
PATH_EVENTS = {
    "open": (0,), "os.listdir": (0,), "os.scandir": (0,), "os.mkdir": (0,), "os.remove": (0,), "os.rmdir": (0,), "os.chmod": (0,),
    "os.truncate": (0,), "os.utime": (0,), "os.rename": (0, 1), "os.symlink": (0, 1), "os.link": (0, 1), "os.chown": (0,), "os.chdir": (0,),
    "shutil.copyfile": (0, 1), "shutil.copymode": (0, 1), "shutil.copystat": (0, 1), "shutil.copytree": (0, 1),
    "shutil.rmtree": (0,), "shutil.move": (0, 1), "sqlite3.connect": (0,),
}
SPAWN_EVENTS = {"subprocess.Popen", "os.system", "os.exec", "os.posix_spawn", "os.spawn"}
EXIT_REFUSED = 3
ZONEINFO = "/usr/share/zoneinfo"  # zoneinfo.ZoneInfo reads it


def library_dirs() -> list[str]:
    return sorted({os.path.realpath(p) for p in (sys.prefix, sys.base_prefix, sys.exec_prefix)})


class Refused(Exception):
    """The pass reached outside its working copy."""


def under(path: str, root: str) -> bool:
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def check_data_dir(data_dir, work, real_dirs) -> None:
    """Refuses a data folder that is (inside) a real one, or anywhere outside the working copy. Symlinks are followed."""
    resolved, work = os.path.realpath(data_dir), os.path.realpath(work)
    for real in real_dirs:
        if under(resolved, os.path.realpath(real)):
            raise Refused(f"the data folder is the real data folder: {resolved}")
    if not under(resolved, work):
        raise Refused(f"the data folder is outside the working copy: {resolved}")


def install_guard(work: str, violations_fd: int) -> None:
    readable = [*library_dirs(), ZONEINFO]

    def refuse(what: str):
        os.write(violations_fd, (what + "\n").encode("utf-8", "replace"))  # kept even if the pass swallows the exception, in any process
        raise Refused(what)

    def hook(event: str, args: tuple) -> None:
        if event in SPAWN_EVENTS:
            refuse(f"{event}: the pass may not start another program")
        positions = PATH_EVENTS.get(event)
        if not positions:
            return
        for position in positions:
            if position >= len(args) or args[position] is None or isinstance(args[position], int):
                continue
            raw = os.fsdecode(args[position])
            writing = event not in ("open", "os.listdir", "os.scandir") and not (event.startswith("shutil.copy") and position == 0)
            if event == "open":
                mode, flags = (args[1] if len(args) > 1 else None), (args[2] if len(args) > 2 else 0)
                writing = isinstance(mode, str) and any(c in mode for c in "wax+") or isinstance(flags, int) and bool(flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC))
            if event == "sqlite3.connect":
                if raw == ":memory:":
                    continue
                if raw.startswith("file:"):
                    from urllib.parse import unquote, urlsplit  # noqa: PLC0415
                    parts = urlsplit(raw)
                    raw, writing = unquote(parts.path), "mode=ro" not in parts.query
            path = os.path.realpath(raw)
            if under(path, work) or under(path, "/dev"):
                continue
            if writing:
                refuse(f"{event} {path}: a write outside the working copy")
            if not any(under(path, root) for root in readable):
                refuse(f"{event} {path}: a read outside the working copy")

    sys.addaudithook(hook)


def check_modules(work: str, manifest: dict) -> tuple[list[str], list[str]]:
    """(project modules loaded from the working copy, the problems). Every loaded module that is not the interpreter's own (standard library,
    site-packages) is a project module, and must be the working copy of a byte-identical file of the source tree (`manifest`: the tree's files and
    their sha256, made before the pass, so nothing here reads the source tree). One from anywhere else is a problem."""
    libraries = library_dirs()
    harness = os.path.join(work, "harness")
    good, bad = [], []
    for name, module in sorted(sys.modules.items()):
        places = [getattr(module, "__file__", None)] if getattr(module, "__file__", None) else list(getattr(module, "__path__", []) or [])
        for place in places:
            path = os.path.realpath(place)
            if under(path, harness):
                continue
            if under(path, work):
                relative = os.path.relpath(path, work)
                if os.path.isdir(path):
                    same = any(key.startswith(relative + os.sep) for key in manifest)
                else:
                    same = manifest.get(relative) == hashlib.sha256(Path(path).read_bytes()).hexdigest()
                (good if same else bad).append(name if same else f"{name}: not the source tree's {relative}")
            elif name != "__main__" and not any(under(path, lib) for lib in libraries):
                bad.append(f"{name}: loaded from {path}")
    return good, bad


def _timed(module, name: str, phases: dict):
    """Wrap `module.name` so its calls add to phases[name]."""
    original = getattr(module, name, None)
    if original is None:  # a step that no longer exists in this tree
        return

    def wrapper(*args, **kwargs):
        start = time.time()
        try:
            return original(*args, **kwargs)
        finally:
            phases[name] = phases.get(name, 0.0) + time.time() - start

    setattr(module, name, wrapper)


def _print_stats(prof, label, stats_of, top=30):
    import pstats  # noqa: PLC0415
    stats = pstats.Stats(prof)
    for key in ("tottime", "cumulative"):
        print(f"--- {label}, by {key}")
        rows = [(tt if key == "tottime" else ct, nc, f"{Path(f).name}:{ln}:{fn}") for (f, ln, fn), (_cc, nc, tt, ct, _c) in stats.stats.items()]
        for value, nc, name in sorted(rows, reverse=True)[:top]:
            print(f"{value:9.2f} s {nc:10d}  {name}")
    for wanted in stats_of:
        print(f"--- callers of {wanted}")
        stats.print_callers(wanted)


def run_pass(job: dict, run_scoring, work: Path) -> dict:
    import cProfile  # noqa: PLC0415
    import resource  # noqa: PLC0415

    phases: dict[str, float] = {}
    for name in ("score_jobs", "write_text_with_backup"):
        _timed(run_scoring, name, phases)
    for module, name in (("qualification", "stamp_quietly"), ("fit_assess", "stamp_quietly"), ("jobops_fit", "stamp_quietly"),
                         ("manual_jobs", "with_manual"), ("kept_ads", "with_kept"), ("pasted_descriptions", "apply"),
                         ("view_guard", "ensure_or_exit"), ("job_history", "load"), ("job_history", "open_search_rows"),
                         ("paid_journal", "lay_facts"), ("ceilings", "stamp_engine_coverage"), ("ceilings", "apply_unmet_ceiling"),
                         ("manual_jobs", "mark_missing_facts"), ("json", "loads"), ("json", "dumps")):
        if hasattr(run_scoring, module):
            _timed(getattr(run_scoring, module), name, phases)
    for name in ("local_enhancer", "_shadow_engine"):
        _timed(run_scoring, name, phases)
    if job["skipScoring"]:  # only the serial phases around the scoring: score_jobs returns copies of the rows (the output is NOT comparable)
        run_scoring.score_jobs = lambda jobs, intelligence, enhancer=None, workers=8: [dict(j) for j in jobs]
    sys.argv = ["run_scoring.py", "--output", str(work / "scored.json"), "--workers", str(job["workers"])]
    ns = run_scoring.parse_args()
    r0, c0 = resource.getrusage(resource.RUSAGE_SELF), resource.getrusage(resource.RUSAGE_CHILDREN)
    prof = cProfile.Profile() if job["profileParent"] else None
    t0 = time.time()
    if prof:
        prof.enable()
    code = run_scoring.score(ns)
    if prof:
        prof.disable()
    wall = time.time() - t0
    r1, c1 = resource.getrusage(resource.RUSAGE_SELF), resource.getrusage(resource.RUSAGE_CHILDREN)
    print(f"rusage parent: user {r1.ru_utime - r0.ru_utime:.1f} s, system {r1.ru_stime - r0.ru_stime:.1f} s, block reads {r1.ru_inblock - r0.ru_inblock}, block writes {r1.ru_oublock - r0.ru_oublock}, "
          f"max RSS {r1.ru_maxrss // 1024} MB; children (the scoring processes): user {c1.ru_utime - c0.ru_utime:.1f} s, system {c1.ru_stime - c0.ru_stime:.1f} s")
    if prof:
        _print_stats(prof, "parent process", ("mask_ad_contacts", "redact_cv_text"))
    return {"exit": code, "wall": wall, "phases": phases}


def run_profile(job: dict, run_scoring, work: Path) -> dict:
    import cProfile  # noqa: PLC0415
    import pstats  # noqa: PLC0415

    import scorer  # noqa: PLC0415

    captured: dict = {}

    def sampled(jobs, intelligence, enhancer=None, workers=8):
        # Same corpus (term rarity over every row) as the real pass; the profile covers an even sample of the rows.
        idf = scorer.build_idf([row for row in jobs if scorer.row_state.in_idf_corpus(row)])
        sample = jobs[::max(1, len(jobs) // job["rows"])]
        prof = cProfile.Profile()
        start = time.time()
        prof.enable()
        for row in sample:
            scorer.score_job(row, intelligence, None, idf)
        prof.disable()
        captured.update(profile=prof, rows=len(sample), total=len(jobs), seconds=time.time() - start)
        raise SystemExit(0)  # the sample is all this command needs

    run_scoring.score_jobs = sampled
    sys.argv = ["run_scoring.py", "--output", str(work / "scored.json"), "--workers", "1"]
    try:
        run_scoring.score(run_scoring.parse_args())
    except SystemExit:
        pass
    if not captured:
        print("the pass ended before the scoring: nothing to profile", file=sys.stderr)
        return {"exit": 1, "wall": 0.0, "phases": {}}
    print(f"profiled {captured['rows']} of {captured['total']} rows, {captured['seconds']:.1f} s under the profiler")
    stats = pstats.Stats(captured["profile"])
    rows = [(ct, tt, nc, f"{Path(f).name}:{name}") for (f, _ln, name), (_cc, nc, tt, ct, _callers) in stats.stats.items() if "python" in f and "site-packages" not in f]
    total = max(r[0] for r in rows)
    print(f"{'cumulative':>11} {'share':>6} {'own':>8} {'calls':>9}  function")
    for ct, tt, nc, label in sorted(rows, reverse=True)[: job["top"]]:
        print(f"{ct:11.2f} {100 * ct / total:5.1f}% {tt:8.2f} {nc:9d}  {label}")
    return {"exit": 0, "wall": captured["seconds"], "phases": {}}


def main() -> int:
    job = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    work = os.path.realpath(job["work"])
    sys.dont_write_bytecode = True
    os.chdir(work)
    violations = Path(work) / "violations.txt"
    violations_fd = os.open(violations, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    install_guard(work, violations_fd)
    sys.path.insert(0, os.path.join(work, "python", "job_scoring"))
    sys.path.append(os.path.join(work, "python"))
    try:
        check_data_dir(os.environ.get("HOLOJOB_DATA_DIR", ""), work, job["realData"])
        import run_scoring  # noqa: PLC0415  (from the working copy: its ROOT is the working copy)

        if os.path.realpath(run_scoring.ROOT) != work:
            raise Refused(f"run_scoring was loaded from {run_scoring.ROOT}, not from the working copy")
        check_data_dir(run_scoring.DATA_DIR, work, job["realData"])
        report = (run_profile if job["mode"] == "profile" else run_pass)(job, run_scoring, Path(work))
    except Refused as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return EXIT_REFUSED
    good, bad = check_modules(work, job["manifest"])
    print(f"module origin: {len(good)} project modules, all of them byte-identical copies from {job['tree']}; from anywhere else: {len(bad)}" if not bad else
          f"module origin: FAILED, {len(bad)} project modules not from {job['tree']}: " + "; ".join(bad[:10]))
    refused = violations.read_text(encoding="utf-8").splitlines()
    if refused:
        print(f"guard: FAILED, {len(refused)} refused accesses: " + "; ".join(refused[:5]))
    if bad or refused:
        return EXIT_REFUSED
    (Path(work) / "report.json").write_text(json.dumps({**report, "projectModules": len(good)}), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
