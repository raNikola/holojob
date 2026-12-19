"""No test may change the owner's real data (2026-11-09 incident: a test run emptied data/profile/candidate-profile.json).

The Python tests already point each writer at a temp directory; this is the check that catches the one that does not. At the start of
the session the owner-private paths below are listed with their size and modification time (os.stat only: no file is opened or read), and
at the end the session fails if any of them changed. Pipeline-written files (discovered/scored jobs, the ledger, caches) are not
listed: the owner's own scrape may change them while the tests run.
"""

from __future__ import annotations

import contextlib
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GUARDED_DIRS = ("data/profile", "data/intelligence", "data/applications")
GUARDED_FILES = ("data/jobs/manual_jobs.json", "data/jobs/job-state.json")


_OWNER_ROOT = Path("/mnt/storage/apps/holojob")
_ENV_DATA = os.environ.get("HOLOJOB_DATA_DIR")  # read when this module is imported, before conftest points the variable at a temp folder


def watched_roots() -> list[Path]:
    """The folders whose `data/` the owner's private files live in: this checkout (empty in a worktree), the owner's /mnt/storage/apps/holojob, and the folder
    HOLOJOB_DATA_DIR named when the run started (its parent, when it is called `data`, and it is not a temp folder). Without the owner's folder
    the check was vacuous in a worktree, which has no data/ of its own."""
    import tempfile

    roots = [ROOT, _OWNER_ROOT]
    if _ENV_DATA:
        data = Path(_ENV_DATA).resolve()
        if data.name == "data" and not str(data).startswith(tempfile.gettempdir() + os.sep):
            roots.append(data.parent)
    out: list[Path] = []
    for root in roots:
        if root.resolve() not in [seen.resolve() for seen in out]:
            out.append(root)
    return out


def fingerprint(root: Path | None = None) -> dict[str, tuple[int, int]]:
    """{path: (size, mtime_ns)} of every guarded file. Never opens a file. With a root: that root only, paths relative to it. Without one: every
    real root (`watched_roots`), paths relative to the checkout for the checkout and absolute for the others."""
    if root is None:
        merged: dict[str, tuple[int, int]] = {}
        for each in watched_roots():
            for key, value in fingerprint(each).items():
                merged[key if each == ROOT else str(each / key)] = value
        return merged
    found: dict[str, tuple[int, int]] = {}

    def add(path: Path) -> None:
        try:
            stat = path.stat()
        except OSError:
            return
        found[str(path.relative_to(root))] = (stat.st_size, stat.st_mtime_ns)

    with suspended():
        for directory in GUARDED_DIRS:
            base = root / directory
            for current, _dirs, files in os.walk(base):
                for name in files:
                    add(Path(current) / name)
        for file in GUARDED_FILES:
            add(root / file)
    return found


def changes(before: dict, after: dict) -> list[str]:
    """Paths that were added, removed or changed between two fingerprints (names only)."""
    return sorted(
        f"{'added' if path not in before else 'removed' if path not in after else 'changed'}: {path}"
        for path in set(before) | set(after)
        if before.get(path) != after.get(path)
    )


# --- The second guard: prevent, not detect (2026-12-15, TECH_DEBT TD-06) -------------------------------------------------------------
#
# The fingerprint above notices a change after the run. This one refuses the access itself: a Python audit hook that raises when any code
# opens, lists, creates, changes, moves or removes a path under a REAL data folder, in a test or in a Python process a test starts
# (tests/python/guard_site/sitecustomize.py installs it there). Reads are refused too: a test that reads the owner's file is not
# reproducible on any other machine and sends nothing to a model only by luck. The only exception is the tracked, synthetic
# data/examples/. The hook raises RealDataAccess and records the attempt, so code that swallows the exception (`except Exception: pass`)
# still fails the test: the autouse fixture in conftest.py asserts the record is empty at teardown.
#
# Which folders are real: <repo>/data, the production folder /mnt/storage/apps/holojob/data that the older scripts hard-code, and any folder named
# in HOLOJOB_REAL_DATA_DIRS (colon-separated). A test's own data folder is a temp directory and is not on that list.

PRODUCTION_DATA = "/mnt/storage/apps/holojob/data"
ALLOWED_READ = ("examples",)  # tracked, synthetic
# Audit events that take a path (position of the path arguments in the event's args). Only these touch the file system by name.
PATH_EVENTS = {
    "open": (0,), "os.listdir": (0,), "os.scandir": (0,), "os.mkdir": (0,), "os.remove": (0,), "os.rmdir": (0,), "os.chmod": (0,),
    "os.truncate": (0,), "os.utime": (0,), "os.rename": (0, 1), "os.symlink": (0, 1), "os.link": (0, 1), "os.chown": (0,),
    "shutil.copyfile": (0, 1), "shutil.copymode": (0, 1), "shutil.copystat": (0, 1), "shutil.copytree": (0, 1),
    "shutil.rmtree": (0,), "shutil.move": (0, 1), "os.chdir": (0,),
}
READ_ONLY_EVENTS = {"os.listdir", "os.scandir"}
_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC


class RealDataAccess(Exception):
    """A test (or a process a test started) reached the real data folder."""


VIOLATIONS: list[str] = []  # names relative to the data folder, never content
_installed = False
_expecting: list[list[str]] = []


def real_roots() -> list[str]:
    roots = {str(ROOT / "data"), PRODUCTION_DATA}
    roots.update(p for p in os.environ.get("HOLOJOB_REAL_DATA_DIRS", "").split(":") if p)
    return sorted({os.path.realpath(r) for r in roots} | {os.path.abspath(r) for r in roots})


def _under(path: str, roots: list[str]) -> str | None:
    for root in roots:
        if path == root or path.startswith(root + os.sep):
            return root
    return None


def _as_path(value) -> str | None:
    if isinstance(value, int) or value is None:
        return None  # a file descriptor was opened by a call that was checked
    try:
        return os.fsdecode(value)
    except TypeError:
        return None


def judge(event: str, args: tuple, roots: list[str] | None = None) -> str | None:
    """The reason the access is refused, or None. Pure, so a test can try it without opening anything."""
    positions = PATH_EVENTS.get(event)
    if not positions:
        return None
    roots = roots or real_roots()
    for position in positions:
        if position >= len(args):
            continue
        raw = _as_path(args[position])
        if raw is None:
            continue
        if not os.path.isabs(raw) and os.sep not in raw:
            continue  # a bare name may be relative to a directory descriptor (shutil.rmtree), which the event does not carry
        absolute = os.path.abspath(raw)
        root = _under(absolute, roots) or _under(os.path.realpath(absolute), roots)
        if root is None:
            continue
        relative = os.path.relpath(os.path.realpath(absolute), root)
        reading = event in READ_ONLY_EVENTS or (event == "open" and not _opens_for_write(args)) or (position == 0 and event.startswith("shutil.copy"))
        if reading and relative.split(os.sep)[0] in ALLOWED_READ:
            continue
        return f"{event} {absolute} (real folder {root})"
    return None


def _opens_for_write(args: tuple) -> bool:
    mode = args[1] if len(args) > 1 else None
    flags = args[2] if len(args) > 2 else 0
    if isinstance(mode, str) and any(c in mode for c in "wax+"):
        return True
    return isinstance(flags, int) and bool(flags & _WRITE_FLAGS)


_suspended = False


@contextlib.contextmanager
def suspended():
    """Only the fingerprint above (it lists names and stats, never opens a file) runs inside this."""
    global _suspended
    _suspended = True
    try:
        yield
    finally:
        _suspended = False


def _hook(event: str, args: tuple) -> None:
    if _suspended or event not in PATH_EVENTS:
        return
    reason = judge(event, args, _roots_cache)
    if reason is None:
        return
    reason = f"{reason} (from {_caller()}; env DATA={os.environ.get('HOLOJOB_DATA_DIR')} CONFIG={os.environ.get('HOLOJOB_CONFIG_DIR')})"
    (_expecting[-1] if _expecting else VIOLATIONS).append(reason)
    raise RealDataAccess(f"Refused: a test reached the real data folder ({reason}). Point the code at the test's own data folder (HOLOJOB_DATA_DIR).")


_roots_cache: list[str] = []


def _caller() -> str:
    """The innermost frames in the repo's own code (python/, scripts/, tests/): who reached for the real folder."""
    frame = sys._getframe(2)
    found = []
    while frame and len(found) < 4:
        name = frame.f_code.co_filename
        if name.startswith(str(ROOT)) and "real_data_guard" not in name and "/.venv/" not in name:
            found.append(f"{os.path.relpath(name, ROOT)}:{frame.f_lineno}")
        frame = frame.f_back
    return " < ".join(found) or "?"


def install() -> None:
    """Idempotent. An audit hook cannot be removed; it is cheap for a path outside the real folders."""
    global _installed, _roots_cache
    if _installed:
        return
    _roots_cache = real_roots()
    sys.addaudithook(_hook)
    _installed = True


@contextlib.contextmanager
def expecting():
    """For the test that proves the guard fires: the refusals inside the block are returned, not counted as a failure."""
    seen: list[str] = []
    _expecting.append(seen)
    try:
        yield seen
    finally:
        _expecting.pop()
