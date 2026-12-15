"""Access to `scored_jobs.json` and `manual_jobs.json` whichever store is master (stage 4a). Every program that used to open these two files goes through here.

Master in the database (flag `sqlite`, canonical `<data>/jobs/<name>` path only): reads come from the database in one transaction, a write replaces the store in one
transaction and the frozen file is never touched. Otherwise the plain file, exactly as before. `storage.master` is imported lazily: this module is loaded by file path in
places where python/ is not on sys.path.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

_FLAGS = {"scored_jobs.json": "scored_jobs", "manual_jobs.json": "manual_jobs"}


def _master():
    python_dir = str(Path(__file__).resolve().parents[1])
    if python_dir not in sys.path:
        sys.path.append(python_dir)
    from storage import master  # noqa: PLC0415
    return master


def flag_of(path) -> str | None:
    return _FLAGS.get(Path(path).name)


def is_master(path) -> bool:
    flag = flag_of(path)
    return flag is not None and _master().jobs_dir(path, flag) is not None


def read(path) -> dict:
    """The document: the database's when master, else the parsed file (FileNotFoundError / ValueError as reading the file raises)."""
    flag = flag_of(path)
    return _master().read_jobs_file(path, flag) if flag else json.loads(Path(path).read_text(encoding="utf-8"))


def exists(path) -> bool:
    flag = flag_of(path)
    return _master().jobs_file_exists(path, flag) if flag else Path(path).exists()


def write(path, doc: dict) -> bool:
    """True when the database took the document (master); False: the caller writes the file as before."""
    flag = flag_of(path)
    return bool(flag) and _master().write_jobs_file(path, flag, doc)


def stamp(path) -> str:
    flag = flag_of(path)
    if flag:
        return _master().jobs_stamp(path, flag)
    p = Path(path)
    if not p.exists():
        return "none"
    st = p.stat()
    return f"{st.st_mtime_ns}:{st.st_size}"
