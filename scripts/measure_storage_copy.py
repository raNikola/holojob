#!/usr/bin/env python3
"""The throwaway copy the storage baseline measures against, and its concurrent reader (plan section 10). Standard library only: it runs inside the
measuring container. The source is only read; the copy holds private data, lives in a private temporary folder and is removed by the caller.

    measure_storage_copy.py build SOURCE_ROOT DEST_ROOT SCALE    # DEST_ROOT/data as SOURCE_ROOT/data, the job rows SCALE times
    measure_storage_copy.py read-loop DATABASE STOP_FILE         # reads the whole job list in a transaction until STOP_FILE exists
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

# (table, parents first; JSON column with the paths in it that carry the id or address of the ad)
TABLES = (("jobs", "row_json", ("$.jobId", "$.jobUrl")), ("job_text", None, ()), ("job_facts", None, ()), ("job_history", "entry_json", ("$.job.jobId", "$.job.jobUrl")),
          ("history_text", None, ()), ("filtered_ads", "row_json", ("$.jobId", "$.jobUrl")))


def copy_files(source: Path, dest: Path) -> None:
    for folder, pattern in (("config", "*.json"), ("applications", "*.json"), ("jobs", "*.json"), ("ai", "settings.json"), ("db", "holojob.db"), ("db", "holojob.db-wal")):
        for path in sorted((source / folder).glob(pattern)):
            if path.is_file() and not path.is_symlink():
                (dest / folder).mkdir(parents=True, exist_ok=True, mode=0o700)
                shutil.copyfile(path, dest / folder / path.name)
                os.chmod(dest / folder / path.name, 0o600)


def grow_database(db: sqlite3.Connection, scale: int) -> None:
    present = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    for table, json_column, paths in TABLES:
        if table not in present:
            continue
        columns = [r[1] for r in db.execute(f"PRAGMA table_info({table})")]
        for copy in range(1, scale):
            values = []
            for column in columns:
                if column in ("job_id", "identity_url", "match_key"):
                    values.append(f"{column} || '~{copy}'")
                elif column == json_column:
                    expression = column
                    for path in paths:  # only where the path holds a value: json_set would otherwise add it
                        expression = f"CASE WHEN json_extract({column}, '{path}') IS NULL THEN {expression} ELSE json_set({expression}, '{path}', json_extract({column}, '{path}') || '~{copy}') END"
                    values.append(expression)
                else:
                    values.append(column)
            db.execute(f"INSERT INTO {table} ({', '.join(columns)}) SELECT {', '.join(values)} FROM {table} WHERE instr(job_id, '~') = 0")


def grow_file(path: Path, scale: int) -> None:
    """A job file that is still the master of its store (flag not sqlite): the same ads again under new ids."""
    if not path.is_file():
        return
    doc = json.loads(path.read_text(encoding="utf-8"))
    key = "jobs" if "jobs" in doc else "ads"
    text = json.dumps(doc[key])
    for copy in range(1, scale):
        part = json.loads(text)
        items = part.items() if isinstance(part, dict) else ((None, row) for row in part)
        for name, row in items:
            ad = row.get("job", row)
            for field in ("jobId", "jobUrl"):
                if ad.get(field):
                    ad[field] = f"{ad[field]}~{copy}"
            if name is None:
                doc[key].append(row)
            else:
                doc[key][f"{name}~{copy}"] = row
    path.write_text(json.dumps(doc), encoding="utf-8")


def build(source_root: Path, dest_root: Path, scale: int) -> dict:
    source, dest = source_root / "data", dest_root / "data"
    if dest.resolve() == source.resolve() or dest.exists():
        raise SystemExit("refused: the destination must be a new folder")
    copy_files(source, dest)
    flags = json.loads((dest / "config" / "storage.json").read_text()) if (dest / "config" / "storage.json").is_file() else {}
    if scale > 1:
        for flag, name in (("scored_jobs", "scored_jobs.json"), ("job_history", "job_history.json"), ("filtered_ads", "filtered_ads.json")):
            if flags.get(flag) != "sqlite":
                grow_file(dest / "jobs" / name, scale)
    database, check, rows = dest / "db" / "holojob.db", None, 0
    if database.is_file():
        db = sqlite3.connect(database)
        try:
            check = db.execute("PRAGMA quick_check").fetchone()[0]
            if scale > 1:
                with db:
                    grow_database(db, scale)
            rows = db.execute("SELECT count(*) FROM jobs").fetchone()[0]
        finally:
            db.close()
    return {"scale": scale, "quick_check": check, "job_rows": rows, "database_bytes": database.stat().st_size if database.is_file() else 0}


def read_loop(database: Path, stop: Path) -> None:
    db = sqlite3.connect(database, timeout=30, isolation_level=None)
    print("reading", flush=True)
    while not stop.exists():
        db.execute("BEGIN")
        for _ in db.execute("SELECT row_json FROM jobs"):
            pass
        db.execute("COMMIT")
    db.close()


if __name__ == "__main__":
    command, *args = sys.argv[1:]
    if command == "build":
        print(json.dumps(build(Path(args[0]), Path(args[1]), int(args[2]))))
    elif command == "read-loop":
        read_loop(Path(args[0]), Path(args[1]))
    else:
        raise SystemExit("build | read-loop")
