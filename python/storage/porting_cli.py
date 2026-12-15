"""Command lines of stage 1 (`scripts/import_to_sqlite.py`, `verify_sqlite.py`, `export_from_sqlite.py`). Output is counts, ids and hashes only; no value of a row."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import porting
from .connect import connect

ROOT = Path(__file__).resolve().parents[2]


def _parser(description: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=description)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--store", action="append", choices=sorted(porting.BY_NAME), help="only this store (repeatable); default all")
    p.add_argument("--json", action="store_true", help="print the report as JSON")
    return p


def _say(args, report) -> None:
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
    if not args.confirm:
        _say(args, report)
        return 1 if bad else 0
    if bad:
        _say(args, report)
        print("refused: fix the problems above first (nothing was written)", file=sys.stderr)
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
    p.add_argument("--db", type=Path, help="default: data/db/holojob.db.new")
    args = p.parse_args(argv)
    db = args.db or args.data_dir / "db" / porting.DB_NAME
    conn = connect(db, read_only=True)
    try:
        report = porting.verify(conn, args.data_dir, args.store)
    finally:
        conn.close()
    _say(args, report)
    return 0 if report["ok"] else 1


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
