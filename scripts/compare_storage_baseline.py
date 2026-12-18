#!/usr/bin/env python3
"""The storage baseline after the migration against the one of 2026-12-15, by the owner's pass criteria (brief 2026-12-18, item 7). The criteria are fixed:
they are not changed or added to here, and a failed one is reported as failed.

    compare_storage_baseline.py --after-node AFTER_NODE.json --after-python AFTER_PYTHON.json --verify VERIFY.json
        [--before-node ...] [--before-python ...]    # default: docs/redesign/storage-baseline-raw/*-2026-12-15.json

VERIFY.json is the output of `verify_sqlite.py --database-only --json`. Exit 0 when every criterion passes, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

RAW = Path(__file__).resolve().parents[1] / "docs" / "redesign" / "storage-baseline-raw"


def get(doc, path: str):
    for key in path.split("."):
        doc = doc.get(key) if isinstance(doc, dict) else None
    return doc


def show(value, unit: str) -> str:
    return "not measured" if value is None else f"{value:g} {unit}"


def compare(before_node: dict, before_python: dict, after_node: dict, after_python: dict, verify: dict) -> tuple[list[str], bool]:
    lines, passed = [], True

    def row(metric, before, value, unit, criterion, ok):
        nonlocal passed
        good = value is not None and ok(value)
        passed = passed and good
        lines.append(f"{'PASS' if good else 'FAIL'}  {metric}: {show(value, unit)} (before: {show(before, unit)}; criterion: {criterion})")

    one, five = get(after_node, "database.scales.1x") or {}, get(after_node, "database.scales.5x") or {}
    lines.append("Warm Jobs request at 1x (median of the runs, every query):")
    for name in sorted(get(before_node, "warm") or {}):
        row(f"  {name}", get(before_node, f"warm.{name}.median"), get(one, f"warm.{name}.median"), "ms", "at most 300 ms", lambda v: v <= 300)

    slowest = max(((r["median"], k) for k, r in (five.get("warm") or {}).items()), default=None)
    before_five = [r["median"] for k, r in (get(before_node, "growth.scale_5x") or {}).items() if k.endswith("_ms")]
    row(f"Slowest warm request at 5x{f' ({slowest[1]})' if slowest else ''}", max(before_five) if before_five else None, slowest[0] if slowest else None, "ms", "under 1 s", lambda v: v < 1000)

    updates = [u for u in (get(one, "status_update_ms.median"), get(one, "row_update_ms.median")) if u is not None]
    row("Single-row update (the slower of a status write and a row write)", get(before_python, "cases.scored.1x.timings_ms.single_update_serialize_ms.median"),
        max(updates) if len(updates) == 2 else None, "ms", "at most 50 ms", lambda v: v <= 50)
    row("Node peak RSS (the list route alone, 1x)", get(before_node, "cold.node_peak_rss_mb"), one.get("peak_rss_mb"), "MB", "at most 1 GB", lambda v: v <= 1024)

    problems = None
    if verify:
        unequal = 0 if get(verify, "verified") is None or get(verify, "verified.ok") else 1
        problems = (0 if get(verify, "integrity_check") == ["ok"] else 1) + (verify.get("foreign_key_violations") or 0) + unequal + (0 if verify.get("ok") else 1)
    row("Data integrity (verify_sqlite: errors and differences)", None, problems, "problems", "none", lambda v: v == 0)

    lines.append("")
    lines.append("Reported, not criteria:")
    for label, value, unit in (
        ("first request after a scoring write (accepted deviation)", one.get("after_scoring_write_first_request_ms"), "ms"),
        ("first request of a fresh process", one.get("cold_ms"), "ms"),
        ("database size", get(after_node, "database.database_bytes"), "bytes"),
        ("WAL size", get(after_node, "database.wal_bytes"), "bytes"),
        ("writer under a concurrent read, median", get(one, "writer_under_read_ms.median"), "ms"),
        ("writer under a concurrent read, max", get(one, "writer_under_read_ms.max"), "ms"),
        ("peak RSS at 5x", five.get("peak_rss_mb"), "MB"),
        ("Python all-ads read", get(after_node, "cold.python_all_ads_last_run.child_wall_ms"), "ms"),
    ):
        lines.append(f"  {label}: {show(value, unit)}")

    lines.append("")
    lines.append("Conditions (the two runs should match; a difference is stated, the numbers are not adjusted):")
    for label, path, source in (("Node", "env.node", "node"), ("SQLite of Node", "env.sqlite", "node"), ("Python", "environment.python", "python"),
                                ("SQLite of Python", "environment.sqlite", "python")):
        old, new = get(before_node if source == "node" else before_python, path), get(after_node if source == "node" else after_python, path)
        lines.append(f"  {label}: before {old or 'not recorded'}, after {new or 'not recorded'}{'' if old == new else '  <- differs'}")
    lines.append(f"  data size, job rows: before {get(before_node, 'files.scored_rows')}, after {get(after_node, 'database.job_rows')}")
    for label, path in (("memory margin (MB)", "env.minAvailMb"), ("runs per query", "env.repeats")):
        lines.append(f"  {label}: before {get(before_node, path)}, after {get(after_node, path)}")
    return lines, passed


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--before-node", type=Path, default=RAW / "node-2026-12-15.json")
    p.add_argument("--before-python", type=Path, default=RAW / "python-2026-12-15.json")
    p.add_argument("--after-node", type=Path, required=True)
    p.add_argument("--after-python", type=Path, required=True)
    p.add_argument("--verify", type=Path, required=True)
    a = p.parse_args(argv)
    lines, passed = compare(*(json.loads(f.read_text(encoding="utf-8")) for f in (a.before_node, a.before_python, a.after_node, a.after_python, a.verify)))
    print("\n".join(lines))
    print("\nResult: " + ("every criterion passed" if passed else "FAILED"))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
