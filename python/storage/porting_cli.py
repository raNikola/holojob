"""Command lines of stage 1 (`scripts/import_to_sqlite.py`, `verify_sqlite.py`, `export_from_sqlite.py`). Output is counts, ids and hashes only; no value of a row."""

from __future__ import annotations

import argparse
import json
import os
import resource
import shutil
import sys
import tempfile
import time
from pathlib import Path

from . import cutover, porting, storage_config
from .connect import connect

ROOT = Path(__file__).resolve().parents[2]
_START = time.monotonic()


def _parser(description: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=description)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--store", action="append", choices=sorted(porting.BY_NAME), help="only this store (repeatable); default all")
    p.add_argument("--allow-missing", action="append", default=[], choices=sorted(porting.BY_NAME), help="verify only: this store's file may be absent (its tables must then be empty)")
    p.add_argument("--json", action="store_true", help="print the report as JSON")
    return p


def _say(args, report) -> None:
    report["data_dir"] = str(Path(args.data_dir).resolve())
    report["wall_seconds"] = round(time.monotonic() - _START, 2)
    report["peak_rss_mb"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)  # ru_maxrss is KB on Linux
    if not args.json:
        print(f"data dir: {report['data_dir']}", file=sys.stderr)
    if args.json:
        print(json.dumps(report, indent=2))
        return
    for line in _lines(report):
        print(line)


def _lines(report, indent=""):
    if isinstance(report, dict):
        for k, v in report.items():
            if isinstance(v, (dict, list)) and v:
                yield f"{indent}{k}:"
                yield from _lines(v, indent + "  ")
            else:
                yield f"{indent}{k}: {v}"
    elif isinstance(report, list):
        for item in report:
            if isinstance(item, dict):
                head = item.get("store") or item.get("file") or ""
                yield f"{indent}- {head}"
                yield from _lines({k: v for k, v in item.items() if k not in ("store", "file")}, indent + "    ")
            else:
                yield f"{indent}- {item}"
    else:
        yield f"{indent}{report}"


def import_main(argv=None) -> int:
    p = _parser("Import the JSON stores into data/db/holojob.db.new. Dry run unless --confirm. Reads the JSON files only; never changes them.")
    p.add_argument("--confirm", action="store_true", help="write the new database (refuses to overwrite one)")
    args = p.parse_args(argv)
    report = {"dry_run": porting.dry_run(args.data_dir, args.store), "caches_not_imported_until_stage_5": porting.cache_report(args.data_dir)}
    bad = [r for r in report["dry_run"] if r["problems"]]
    if not any(r["present"] for r in report["dry_run"]):
        report["problem"] = "no store file was found under the data dir"
        bad = bad or [report["dry_run"][0]]
    if not args.confirm:
        _say(args, report)
        return 1 if bad else 0
    if bad:
        _say(args, report)
        print("refused: fix the problems above first, check the data dir (nothing was written)", file=sys.stderr)
        return 1
    conn, target = porting.open_new_database(args.data_dir)
    try:
        report["imported"] = porting.import_all(conn, args.data_dir, args.store)
    finally:
        conn.close()
    report["database"] = target.name
    _say(args, report)
    return 0


def verify_main(argv=None) -> int:
    p = _parser("Compare a database with the JSON files: counts, per-row hashes, order, non-row parts, table checksums, ledger cost, integrity.")
    p.add_argument("--db", type=Path, help="default: data/db/holojob.db.new (with --database-only: data/db/holojob.db)")
    p.add_argument("--database-only", action="store_true", help="check the live database by itself: integrity, foreign keys, and every master store exported and read back equal")
    args = p.parse_args(argv)
    if args.database_only:
        report = verify_database(args.data_dir, args.db)
        _say(args, report)
        return 0 if report["ok"] else 1
    db = args.db or args.data_dir / "db" / porting.DB_NAME
    conn = connect(db, read_only=True)
    try:
        report = porting.verify(conn, args.data_dir, args.store, allow_missing=args.allow_missing)
    finally:
        conn.close()
    _say(args, report)
    return 0 if report["ok"] else 1


def verify_database(data_dir: Path, db: Path | None = None) -> dict:
    """The database checked by itself (stage 7: the JSON files of a master store are stale or gone). Each master store is exported into a private
    temporary folder inside the data folder, read back, compared with the database, and the folder removed."""
    data_dir = Path(data_dir)
    names = [store.name for flag, store in cutover.STORES.items() if storage_config.backend(data_dir, flag) == "sqlite"]
    conn = connect(db or storage_config.database_path(data_dir), read_only=True)
    scratch = Path(tempfile.mkdtemp(dir=data_dir / "db", prefix=".verify-"))
    try:
        integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
        foreign = [tuple(r) for r in conn.execute("PRAGMA foreign_key_check")]
        exported = porting.export_all(conn, scratch, names) if names else {}
        verified = exported.get("verified")
    finally:
        conn.close()
        shutil.rmtree(scratch, ignore_errors=True)
    ok = integrity == ["ok"] and not foreign and (not verified or bool(verified.get("ok")))
    return {"ok": ok, "integrity_check": integrity, "foreign_key_violations": len(foreign), "stores_checked": names, "verified": verified}


def export_main(argv=None) -> int:
    p = _parser("Write each stored file back as <file>.from-db (never over the original), then read it back and compare it with the database.")
    p.add_argument("--db", type=Path, help="default: data/db/holojob.db.new")
    args = p.parse_args(argv)
    db = args.db or args.data_dir / "db" / porting.DB_NAME
    conn = connect(db, read_only=True)
    try:
        report = porting.export_all(conn, args.data_dir, args.store)
    finally:
        conn.close()
    _say(args, report)
    return 0 if report["verified"] and report["verified"]["ok"] else 1
