"""Test isolation for the database (SQLITE_MIGRATION_PLAN section 4, owner decision 2026-12-15). Twin of scripts/db/isolation.js.

The audit-hook guard of tests/python/real_data_guard.py does not see sqlite3's file access, so connect() refuses the real data folder
itself while isolation is active. This only adds a refusal; the guard's own checks are not touched. Isolation is active when
PYTEST_CURRENT_TEST, VITEST or HOLOJOB_DB_ISOLATION=1 is set, or HOLOJOB_DATA_DIR names a folder that is not itself a real one. Real
folders: <repo>/data, /mnt/storage/apps/holojob/data and HOLOJOB_REAL_DATA_DIRS, symlinks followed, so `..` or a link does not get around it.
"""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PRODUCTION_DATA = "/mnt/storage/apps/holojob/data"


class RealDatabaseRefused(Exception):
    """connect() was asked for a path in the real data folder while tests or the isolation guard are active."""


def real_data_roots() -> list[str]:
    raw = [str(ROOT / "data"), PRODUCTION_DATA, *[p for p in os.environ.get("HOLOJOB_REAL_DATA_DIRS", "").split(":") if p]]
    return sorted({os.path.abspath(p) for p in raw} | {os.path.realpath(p) for p in raw})


def _under(path: str, roots: list[str]) -> str | None:
    return next((root for root in roots if path == root or path.startswith(root + os.sep)), None)


def isolation_active() -> bool:
    env = os.environ
    if env.get("PYTEST_CURRENT_TEST") or env.get("VITEST") or env.get("HOLOJOB_DB_ISOLATION") == "1":
        return True
    data_dir = env.get("HOLOJOB_DATA_DIR")
    return bool(data_dir) and _under(os.path.realpath(data_dir), real_data_roots()) is None


def assert_not_real_database(file: str | os.PathLike) -> None:
    """Raises RealDatabaseRefused when isolation is active and `file` is (or links into) a real data folder. Opens and creates nothing."""
    name = os.fspath(file)
    if name == ":memory:" or not isolation_active():
        return
    roots = real_data_roots()
    # realpath follows the links of the part that exists and keeps the rest, so a database that does not exist yet is judged by its folder.
    hit = _under(os.path.abspath(name), roots) or _under(os.path.realpath(name), roots)
    if hit:
        raise RealDatabaseRefused(
            f"Refused: the database path is under the real data folder ({os.path.basename(hit)}/...) while tests or the isolation guard are active. "
            "Use a temp folder (HOLOJOB_DATA_DIR)."
        )
