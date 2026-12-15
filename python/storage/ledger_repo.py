"""ai_ledger rows (SQLITE_MIGRATION_PLAN stage 2). One row per ledger line; `row_json` is the line itself, the columns are copies for queries.
The id is the order of insertion (line number in the JSONL file). Used by the importer (porting.py) and by python/llm/ai_gate.py."""

from __future__ import annotations

import json
import math


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _int(v):
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def _str(v):
    return v if isinstance(v, str) else None


def cost_of(row: dict) -> float:
    return _num(row.get("cost")) or 0.0


def columns(row: dict, base: dict | None = None) -> tuple:
    """(at, feature, provider, model, class, cost_usd, tokens_in, tokens_out, outcome, row_json). A result row takes feature, provider, model and
    class from its call row (`base`); a call row is its own base."""
    src = row if row.get("type") == "call" else (base or {})
    outcome = (_str(row.get("decision")) or "") if row.get("type") == "call" else ("ok" if row.get("ok") is True else "error")
    return (row["ts"], _str(src.get("feature")) or "", _str(src.get("provider")), _str(src.get("model")), _str(src.get("class")) or "",
            cost_of(row), _int(row.get("inputTokens")), _int(row.get("outputTokens")), outcome, json.dumps(row, ensure_ascii=False))


INSERT = ("INSERT INTO ai_ledger (at, feature, provider, model, class, cost_usd, tokens_in, tokens_out, outcome, row_json) "
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
INSERT_WITH_ID = ("INSERT INTO ai_ledger (id, at, feature, provider, model, class, cost_usd, tokens_in, tokens_out, outcome, row_json) "
                  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")


def append(conn, row: dict, base: dict | None = None) -> None:
    conn.execute(INSERT, columns(row, base))


def read_all(conn) -> list[dict]:
    return [json.loads(r[0]) for r in conn.execute("SELECT row_json FROM ai_ledger ORDER BY id")]


def lines(data_dir) -> list[str]:
    """The ledger as JSONL lines, whichever store is master (for the owner's read-only scripts). A line number is the row id."""
    from pathlib import Path

    from . import storage_config

    data_dir = Path(data_dir)
    if storage_config.backend(data_dir, "ai_ledger") == "json":
        file = data_dir / "ai" / "usage-ledger.jsonl"
        return file.read_text(encoding="utf-8").splitlines() if file.exists() else []
    conn = storage_config.open_store_db(data_dir)
    try:
        return [json.dumps(row, ensure_ascii=False) for row in read_all(conn)]
    finally:
        conn.close()
