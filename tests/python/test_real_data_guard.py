"""The guard that fails a test run when real data changed (tests/python/real_data_guard.py)."""

from __future__ import annotations

import os
import time

import real_data_guard as guard


def _root(tmp_path):
    (tmp_path / "data/profile").mkdir(parents=True)
    (tmp_path / "data/applications/files").mkdir(parents=True)
    (tmp_path / "data/intelligence").mkdir(parents=True)
    (tmp_path / "data/jobs").mkdir(parents=True)
    (tmp_path / "data/profile/candidate-profile.json").write_text('{"a": 1}')
    (tmp_path / "data/applications/applications.json").write_text("{}")
    (tmp_path / "data/intelligence/candidate-intelligence.json").write_text("{}")
    (tmp_path / "data/jobs/manual_jobs.json").write_text("{}")
    return tmp_path


def test_a_run_that_touches_nothing_reports_no_change(tmp_path):
    root = _root(tmp_path)
    assert guard.changes(guard.fingerprint(root), guard.fingerprint(root)) == []


def test_emptied_rewritten_added_and_removed_files_are_each_reported(tmp_path):
    root = _root(tmp_path)
    before = guard.fingerprint(root)
    time.sleep(0.01)
    (root / "data/profile/candidate-profile.json").write_text("")  # the 2026-11-09 incident
    (root / "data/applications/files/new.pdf").write_text("x")
    (root / "data/intelligence/candidate-intelligence.json").unlink()
    (root / "data/jobs/manual_jobs.json").write_text("{}")  # same size, new mtime: still a write
    moved = guard.changes(before, guard.fingerprint(root))
    assert moved == [
        "added: data/applications/files/new.pdf",
        "changed: data/jobs/manual_jobs.json",
        "changed: data/profile/candidate-profile.json",
        "removed: data/intelligence/candidate-intelligence.json",
    ]


def test_files_the_pipeline_writes_are_not_guarded(tmp_path):
    root = _root(tmp_path)
    before = guard.fingerprint(root)
    (root / "data/jobs/scored_jobs.json").write_text("{}")
    (root / "data/cache").mkdir()
    (root / "data/cache/engine.json").write_text("{}")
    assert guard.changes(before, guard.fingerprint(root)) == []


def test_the_fingerprint_never_opens_a_file(tmp_path):
    root = _root(tmp_path)
    path = root / "data/profile/candidate-profile.json"
    os.chmod(path, 0o000)
    try:
        assert "data/profile/candidate-profile.json" in guard.fingerprint(root)  # stat works where open() would fail
    finally:
        os.chmod(path, 0o600)


def test_a_missing_data_folder_is_an_empty_fingerprint(tmp_path):
    assert guard.fingerprint(tmp_path) == {}


# --- the second guard: a test cannot reach the real data folder at all (TECH_DEBT TD-06) ---------------------------------------------

import subprocess
import sys
from pathlib import Path

import pytest

REAL_DATA = guard.ROOT / "data"
GUARD_SITE = Path(__file__).resolve().parent / "guard_site"


@pytest.mark.parametrize("attempt", [
    lambda p: open(p / "profile" / "candidate-profile.json"),               # a read
    lambda p: open(p / "profile" / "probe.json", "w"),                      # a write
    lambda p: os.listdir(p / "intelligence"),                               # a listing
    lambda p: os.mkdir(p / "probe-dir"),
    lambda p: os.rename(p / "a", p / "b"),
    lambda p: Path(p / "jobs" / "scored_jobs.json").read_text(),
], ids=["read", "write", "listdir", "mkdir", "rename", "pathlib-read"])
def test_any_access_to_the_real_data_folder_is_refused_before_the_file_system_sees_it(attempt):
    with guard.expecting() as seen:
        with pytest.raises(guard.RealDataAccess, match="real data folder"):
            attempt(REAL_DATA)
    assert len(seen) == 1 and "real_data_guard" not in seen[0].split("(from")[0]


def test_the_production_folder_is_refused_too():
    with guard.expecting() as seen:
        with pytest.raises(guard.RealDataAccess):
            open("/mnt/storage/apps/holojob/data/jobs/scored_jobs.json")
    assert seen


def test_a_refusal_the_code_swallows_is_still_recorded_and_so_still_fails_the_test():
    """`except Exception: pass` in the code under test cannot hide it: the autouse fixture asserts the record is empty at teardown."""
    with guard.expecting() as seen:
        try:
            open(REAL_DATA / "profile" / "candidate-profile.json")
        except Exception:  # what the product code does in 21 places
            pass
    assert len(seen) == 1


def test_a_relative_path_and_a_dotdot_path_that_resolve_there_are_refused(tmp_path, monkeypatch):
    monkeypatch.chdir(guard.ROOT)
    with guard.expecting() as seen:
        with pytest.raises(guard.RealDataAccess):
            open("data/profile/candidate-profile.json")
        with pytest.raises(guard.RealDataAccess):
            open(tmp_path / ".." / ".." / ".." / ".." / ".." / ".." / ".." / ".." / REAL_DATA.relative_to("/") / "x")
    assert len(seen) == 2


def test_the_tracked_synthetic_examples_may_be_read_and_nothing_else_next_to_them(tmp_path):
    assert (REAL_DATA / "examples" / "candidate-profile.example.json").read_text()
    with guard.expecting():
        with pytest.raises(guard.RealDataAccess):
            open(REAL_DATA / "examples" / "candidate-profile.example.json", "w")  # even the examples are not writable
        with pytest.raises(guard.RealDataAccess):
            open(REAL_DATA / "examples-private" / "x")


def test_an_ordinary_temp_path_is_untouched(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "x.json").write_text("{}")  # a folder that is merely called data is fine
    assert (tmp_path / "data" / "x.json").read_text() == "{}"


def test_every_test_has_its_own_empty_data_folder_that_is_not_the_real_one(holojob_data_dir):
    assert os.environ["HOLOJOB_DATA_DIR"] == str(holojob_data_dir)
    assert guard.judge("open", (str(holojob_data_dir / "jobs" / "x"), "w")) is None
    assert sorted(p.name for p in holojob_data_dir.iterdir()) == sorted(("profile", "intelligence", "jobs", "config", "analytics", "ai", "cache", "applications"))
    assert not any(p.is_file() for p in holojob_data_dir.rglob("*"))
    assert os.environ["HOLOJOB_CONFIG_DIR"] == str(holojob_data_dir / "config")


def test_a_python_process_a_test_starts_is_guarded_too(tmp_path):
    code = f"open({str(REAL_DATA / 'profile' / 'candidate-profile.json')!r})"
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=dict(os.environ))
    assert done.returncode != 0 and "real data folder" in done.stderr
    assert os.environ["HOLOJOB_TEST_GUARD"] == "1" and str(GUARD_SITE) in os.environ["PYTHONPATH"]


def test_monkeypatch_undo_is_refused_because_it_would_undo_the_isolation_too(monkeypatch):
    """The root cause of the two flaky tests: `monkeypatch.undo()` also removed the temp pipeline lock and run-log folders, so the rest of
    the test used the real ones and two xdist workers fought over the real lock ("A job run is in progress")."""
    monkeypatch.setenv("HOLOJOB_TEST_PROBE", "1")
    with pytest.raises(AssertionError, match="isolation"):
        monkeypatch.undo()
    with monkeypatch.context() as scoped:
        scoped.setenv("HOLOJOB_TEST_PROBE", "2")
    assert os.environ["HOLOJOB_TEST_PROBE"] == "1" and os.environ["HOLOJOB_PIPELINE_LOCK"]


def test_the_default_fingerprint_watches_the_owners_folder_and_the_named_data_folder_not_only_this_checkout(monkeypatch, tmp_path):
    """In a worktree there is no data/ of its own: the check must still look where the owner's files are (paths only here, nothing is read)."""
    roots = [str(r) for r in guard.watched_roots()]
    assert "/mnt/storage/apps/holojob" in roots
    monkeypatch.setattr(guard, "_ENV_DATA", "/home/someone/proj/data")
    assert "/home/someone/proj" in [str(r) for r in guard.watched_roots()]
    monkeypatch.setattr(guard, "_ENV_DATA", str(tmp_path / "data"))  # a temp folder (a test's own data dir) is never mistaken for the real one
    assert str(tmp_path) not in [str(r) for r in guard.watched_roots()]


def test_a_worktrees_own_empty_data_folder_does_not_hide_the_owners_files(monkeypatch, tmp_path):
    """Temp folders in place of both roots: a change to the owner's profile is reported although this checkout's data/ holds nothing."""
    worktree, owner = tmp_path / "worktree", tmp_path / "owner"
    (worktree / "data").mkdir(parents=True)
    profile = owner / "data" / "profile" / "candidate-profile.json"
    profile.parent.mkdir(parents=True)
    profile.write_text("{}")
    monkeypatch.setattr(guard, "ROOT", worktree)
    monkeypatch.setattr(guard, "_OWNER_ROOT", owner)
    monkeypatch.setattr(guard, "_ENV_DATA", None)
    before = guard.fingerprint()
    profile.write_text('{"changed": true}')
    assert guard.changes(before, guard.fingerprint()) == [f"changed: {profile}"]
