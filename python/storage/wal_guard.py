"""The check before a new master cutover (owner decision 2026-12-15): the WAL-reset bug of SQLite 3.7.0 to 3.51.2 (python/storage/sqlite_guard.py).

A cutover refuses when ANY of these is affected: this process's own SQLite, a writer version recorded in `db_writers` (every process that wrote to the database
recorded its library once), or the libraries of the image itself, asked of the image with `podman run` (never only the host .venv: a cutover with the server
stopped has no container record yet). If the image cannot be asked, the cutover refuses too. An explicit override (`--allow-affected-sqlite REASON`) writes a
warning run record that the Activity screen shows, and is never part of a deploy block.
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
from pathlib import Path

from . import storage_config, writers
from .sqlite_guard import describe, is_affected

DEFAULT_IMAGE = "localhost/holojob:latest"
PY = "import sqlite3; print(sqlite3.sqlite_version)"
NODE = "const s=require('node:sqlite');console.log(new s.DatabaseSync(':memory:').prepare('select sqlite_version() v').get().v)"


class WalGuardRefused(Exception):
    pass


def image_versions(image: str, run=subprocess.run) -> dict:
    """The SQLite versions of the image's own Python and Node, asked of the image (`podman run --rm`, nothing mounted, nothing written)."""
    out = {}
    for runtime, entry, args in (("python", "python", ["-c", PY]), ("node", "node", ["-e", NODE])):
        try:
            done = run(["podman", "run", "--rm", "--security-opt", "label=disable", "--entrypoint", entry, image, *args], capture_output=True, text=True, timeout=120)
        except (OSError, subprocess.SubprocessError) as err:
            raise WalGuardRefused(f"the image {image} could not be asked for its {runtime} SQLite ({type(err).__name__}); a cutover is refused without that answer") from err
        version = (done.stdout or "").strip().splitlines()[-1:] or [""]
        if done.returncode != 0 or not version[0][:1].isdigit():
            raise WalGuardRefused(f"the image {image} gave no {runtime} SQLite version (exit {done.returncode}); a cutover is refused without that answer")
        out[runtime] = version[0]
    return out


def recorded_writers(data_dir: Path) -> list[dict]:
    file = storage_config.database_path(data_dir)
    if not file.exists():
        return []
    conn = sqlite3.connect(f"file:{file.resolve()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        return writers.rows(conn)
    finally:
        conn.close()


def check(data_dir: Path, image: str | None = None, *, probe=None) -> dict:
    """Raises WalGuardRefused naming every affected writer; returns what was checked when none is."""
    problems = []
    own = sqlite3.sqlite_version
    if is_affected(own):
        problems.append(f"this process (host python): {describe(own)}")
    seen = recorded_writers(Path(data_dir))
    for row in seen:
        if row["affected"]:
            problems.append(f"recorded writer {row['runtime']} on the {row['origin']} ({row['starts']} start(s), last {row['last_seen']}): {describe(row['sqlite_version'])}")
    try:
        in_image = (probe or image_versions)(image or os.environ.get("HOLOJOB_IMAGE") or DEFAULT_IMAGE)
    except WalGuardRefused as err:
        problems.append(str(err))
        in_image = {}
    for runtime, version in in_image.items():
        if is_affected(version):
            problems.append(f"the image's own {runtime}: {describe(version)}; rebuild it with a fixed SQLite (Dockerfile)")
    if problems:
        raise WalGuardRefused("; ".join(problems))
    return {"host_python": own, "image": in_image, "recorded_writers": [(r["runtime"], r["origin"], r["sqlite_version"]) for r in seen]}


def record_override(data_dir: Path, reason: str, problems: str) -> str:
    """A visible Activity warning: a minimal run record of type `storage` (no sources, status ok) whose issue names the override and what it overrode."""
    from job_discovery import run_log  # noqa: PLC0415
    os.environ.setdefault("HOLOJOB_ANALYTICS_DIR", str(Path(data_dir) / "analytics"))
    run_id = "wal" + os.urandom(4).hex()
    record = run_log.new_record(run_id, "manual")
    record["runType"] = "storage"
    run_log.add_issue(record, "warning", f"A store was moved to the database although SQLite is affected by the WAL-reset bug (owner override: {reason[:120]}). {problems[:300]}")
    run_log.finish(record, exit_ok=True, sources_expected=False)
    run_log.save(record)
    return run_id


__all__ = ["WalGuardRefused", "check", "image_versions", "record_override", "recorded_writers", "json"]
