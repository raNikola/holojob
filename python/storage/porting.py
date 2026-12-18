"""Stage 1 of SQLITE_MIGRATION_PLAN: read the JSON stores, write them to a new database, rebuild them from it, compare.

One description per store drives the three tools (`scripts/import_to_sqlite.py`, `verify_sqlite.py`, `export_from_sqlite.py`):

  read(data_dir)  -> (doc, problems)   the store as the app reads it today (a doc of the file's own shape)
  insert(conn, doc)                    the doc as rows (columns for what lists filter on later, the whole row as JSON text)
  compose(conn)   -> doc               the doc rebuilt from the rows
  units(doc)      -> (ids in order, {id: object}, extras)   what is compared: rows by id, order, and the non-row parts

Verification is `units(read(files))` against `units(compose(database))`. Nothing here writes under `data/` except the new database file and the
`.from-db` copies of the export, and nothing prints a value: counts, ids and hashes only. Paid-answer caches (stage 5) are only counted.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path

from .tx import tx

ROW_VERSION = 1  # shape version of a stored row (plan section 8); the importer is the first writer


def canonical(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def digest(value) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def _dumps(value) -> str:
    text = json.dumps(value, ensure_ascii=False)
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:  # half of a surrogate pair in an ad's title must never stop a write: escaped, it is stored and read back as it was
        return json.dumps(value)
    return text


def _int(v):
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def _real(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _str(v):
    return v if isinstance(v, str) else None


def _flag(v):
    return int(v) if isinstance(v, bool) else None


def _read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


EXPORT_SUFFIX = ".from-db"  # the stage 1 export (the owner's files stay where they are); a master store's rollback check uses ROLLBACK_SUFFIX instead


@contextlib.contextmanager
def export_suffix(suffix: str):
    """Write and read the exports under another suffix for the length of the block (a CLI-sized switch, not thread-safe)."""
    global EXPORT_SUFFIX
    before, EXPORT_SUFFIX = EXPORT_SUFFIX, suffix
    try:
        yield
    finally:
        EXPORT_SUFFIX = before


ROLLBACK_SUFFIX = ".rollback-check"


def _put_docs(conn, store: str, doc: dict, skip: tuple[str, ...]) -> None:
    for key, value in doc.items():
        if key not in skip:
            conn.execute("INSERT INTO store_docs (store, key, value_json) VALUES (?, ?, ?)", (store, key, _dumps(value)))


def _get_docs(conn, store: str) -> dict:
    return {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM store_docs WHERE store = ? ORDER BY rowid", (store,))}


class Store:
    name = ""
    tables: tuple[str, ...] = ()
    path_parts: tuple[str, ...] = ()
    export_name = ""

    def source_path(self, data_dir: Path) -> Path:
        return Path(data_dir).joinpath(*self.path_parts)

    def read(self, data_dir: Path) -> tuple[dict | None, list[str]]:
        """(doc, problems). A missing file is (None, []): nothing to import. A problem is a message with ids or line numbers, never a value."""
        path = self.source_path(data_dir)
        if not path.exists():
            return None, []
        try:
            doc = _read_json(path)
        except (OSError, ValueError):
            return None, [f"{self.name}: file unreadable or not JSON"]
        return self.check(doc)

    def check(self, doc) -> tuple[dict | None, list[str]]:
        raise NotImplementedError

    def insert(self, conn, doc: dict) -> None:
        raise NotImplementedError

    def compose(self, conn) -> dict:
        raise NotImplementedError

    def units(self, doc: dict) -> tuple[list[str], dict, dict]:
        raise NotImplementedError

    def export(self, doc: dict, data_dir: Path) -> Path:
        from job_scoring.atomic_write import write_private_text
        target = self.exported_path(data_dir)
        write_private_text(target, json.dumps(doc, ensure_ascii=False, indent=2))
        return target

    def clear(self, conn) -> None:
        """Empty this store's tables (children first), in the caller's transaction."""
        for table in reversed(self.tables):
            conn.execute(f"DELETE FROM {table}")
        conn.execute("DELETE FROM store_docs WHERE store = ?", (self.name,))

    def exported_path(self, data_dir: Path) -> Path:
        return self.source_path(data_dir).with_name(self.source_path(data_dir).name + EXPORT_SUFFIX)

    def sums(self, doc: dict) -> dict:
        return {}


def _rows_problems(label: str, rows, key="jobId") -> list[str]:
    problems, seen = [], set()
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            problems.append(f"{label}: entry {index + 1} is not an object")
        elif not isinstance(row.get(key), str) or not row[key]:
            problems.append(f"{label}: entry {index + 1} has no {key}")
        elif row[key] in seen:
            problems.append(f"{label}: duplicate {key} {row[key]}")
        else:
            seen.add(row[key])
    return problems


class _ListStore(Store):
    """A file `{"<other keys>": ..., "jobs": [row, ...]}` of rows with a `jobId`."""
    list_key = "jobs"

    def check(self, doc):
        rows = doc.get(self.list_key) if isinstance(doc, dict) else None
        if not isinstance(rows, list):
            return None, [f"{self.name}: no `{self.list_key}` list"]
        problems = _rows_problems(self.name, rows)
        return (None, problems) if problems else (doc, [])

    def units(self, doc):
        rows = doc[self.list_key]
        return [r["jobId"] for r in rows], {r["jobId"]: r for r in rows}, {k: v for k, v in doc.items() if k != self.list_key}


class Scored(_ListStore):
    name = "scored"
    tables = ("jobs", "job_text", "job_facts")
    path_parts = ("jobs", "scored_jobs.json")

    @staticmethod
    def match_key(row: dict) -> str:  # `jobMatchKey` of src/modules/jobs/jobStorage.js
        url = (row.get("jobUrl") or "").strip().lower() if isinstance(row.get("jobUrl"), str) else ""
        if url:
            return f"url:{url}"
        low = lambda k: (row.get(k) if isinstance(row.get(k), str) else "").lower()  # noqa: E731
        return f"tcl:{low('title')}|{low('company')}|{low('location')}"

    def columns(self, row: dict, stamp: str) -> tuple:
        # Best-effort typed copies for later queries (plan note 6: the exact column set is fixed at stage 4a). Not compared by the verifier:
        # row_json (with job_text and job_facts) is what is rebuilt and compared.
        url = _str(row.get("jobUrl"))
        return (
            row["jobId"], url, self.match_key(row), _str(row.get("title")) or "", _str(row.get("company")), _str(row.get("location")),
            _str(row.get("provider")), _str(row.get("workMode")), _flag(row.get("isRemote")), _str(row.get("datePosted")),
            _str(row.get("firstSeen")), _str(row.get("lastSeen")), _str(row.get("closedAt")), 1 if row.get("manualEntry") is True else 0,
            None, None, _str(row.get("applyDeadline")), _real(row.get("matchScore")), _str(row.get("matchLabel")), _str(row.get("priority")),
            _int(row.get("jobopsScore")), _flag(row.get("jobopsCurrent")), _str(row.get("qualification")), _int(row.get("matchPercent")),
            _str(row.get("applyRecommendation")), 1 if row.get("blockedBy") else 0, _str(row.get("readStatus")), None, None, None,
            _str(row.get("scoringVersion")),
        )

    def insert(self, conn, doc):
        stamp = (doc.get("meta") or {}).get("generatedAt") if isinstance(doc.get("meta"), dict) else None
        stamp = stamp if isinstance(stamp, str) else _now()
        for row in doc["jobs"]:
            desc, facts = row.get("description"), row.get("llmFacts")
            rest = {k: v for k, v in row.items() if not (k == "description" and isinstance(desc, str)) and not (k == "llmFacts" and isinstance(facts, dict))}
            conn.execute(
                "INSERT INTO jobs (job_id, identity_url, match_key, title, company, location, provider, work_mode, is_remote, posted_at, first_seen, last_seen,"
                " closed_at, is_manual, salary_min_eur, salary_max_eur, apply_deadline, match_score, match_label, priority, jobops_score, jobops_current,"
                " qualification, match_percent, apply_recommendation, blocked, read_status, ad_language_foreign, rank_excluded, protected_ad, scoring_version,"
                " row_json, row_version, updated_at) VALUES (" + ", ".join("?" * 31) + ", ?, ?, ?)",
                (*self.columns(row, stamp), _dumps(rest), ROW_VERSION, stamp),
            )
            if isinstance(desc, str):
                conn.execute("INSERT INTO job_text (job_id, description, text_hash) VALUES (?, ?, ?)",
                             (row["jobId"], desc, hashlib.sha256(desc.encode("utf-8")).hexdigest()))
            if isinstance(facts, dict):
                fp = facts.get("_fingerprint")
                conn.execute("INSERT INTO job_facts (job_id, fingerprint, facts_json, row_version) VALUES (?, ?, ?, ?)",
                             (row["jobId"], fp if isinstance(fp, str) else "", _dumps(facts), ROW_VERSION))
        _put_docs(conn, self.name, doc, ("jobs",))

    def compose(self, conn):
        text = dict(conn.execute("SELECT job_id, description FROM job_text"))
        facts = {k: v for k, v in conn.execute("SELECT job_id, facts_json FROM job_facts")}
        rows = []
        for job_id, row_json in conn.execute("SELECT job_id, row_json FROM jobs ORDER BY rowid"):
            row = json.loads(row_json)
            if job_id in text:
                row["description"] = text[job_id]
            if job_id in facts:
                row["llmFacts"] = json.loads(facts[job_id])
            rows.append(row)
        return {**_get_docs(conn, self.name), "jobs": rows}

    _ROWS_SQL = ("SELECT j.job_id, j.row_json, t.description, f.facts_json FROM jobs j LEFT JOIN job_text t ON t.job_id = j.job_id "
                 "LEFT JOIN job_facts f ON f.job_id = j.job_id ORDER BY j.rowid")

    def _each_row(self, conn):
        """The rows `compose` gives, one at a time from one cursor: never the whole list in memory."""
        for job_id, row_json, description, facts_json in conn.execute(self._ROWS_SQL):
            row = json.loads(row_json)
            if description is not None:
                row["description"] = description
            if facts_json is not None:
                row["llmFacts"] = json.loads(facts_json)
            yield job_id, row

    def side_from_db(self, conn) -> dict:
        """`_side(compose(conn))` computed row by row (the same ids, hashes, extras and checksum), so the verifier holds one row of the database, not the list."""
        ids, hashes = [], {}
        for job_id, row in self._each_row(conn):
            ids.append(job_id)
            hashes[job_id] = digest(row)
        table = hashlib.sha256("\n".join(f"{i}\t{h}" for i, h in sorted(hashes.items())).encode()).hexdigest()
        return {"ids": ids, "hashes": hashes, "extras": digest(_get_docs(conn, self.name)), "checksum": table, "sums": {}}

    def export_from_db(self, conn, data_dir: Path):
        """The export written row by row from the cursor, never as one document or one string (the rollback check of the scored list peaked at 3,672 MB, owner run
        2026-12-16). One row per line, as the ledger's; the same content and order `compose` gives. Returns (path, rows), or None when the store holds nothing."""
        import os  # noqa: PLC0415
        from job_scoring.atomic_write import make_private_dirs  # noqa: PLC0415
        meta = _get_docs(conn, self.name)
        rows = conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
        if not rows and not any(meta.get(k) for k in meta):
            return None
        target = self.exported_path(data_dir)
        make_private_dirs(target.parent)
        partial = target.with_name(f".{target.name}.partial")
        partial.unlink(missing_ok=True)
        with open(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as out:
            out.write("{")
            for key, value in meta.items():
                out.write(f"{json.dumps(key)}: {json.dumps(value, ensure_ascii=False)},\n")
            out.write('"jobs": [')
            first = True
            for _job_id, row in self._each_row(conn):
                out.write(("\n" if first else ",\n") + json.dumps(row, ensure_ascii=False))
                first = False
            out.write("\n]}\n")
            out.flush()
            os.fsync(out.fileno())
        os.replace(partial, target)
        return target, rows

    def side_from_export(self, data_dir: Path) -> dict | None:
        """The `_side` summary of the `.from-db` export read line by line (the layout `export_from_db` writes), one row in memory at a time. None when there is no export."""
        path = self.exported_path(data_dir)
        if not path.exists():
            return None
        ids, hashes, meta, in_jobs = [], {}, {}, False
        with open(path, encoding="utf-8") as handle:
            for raw in handle:
                line = raw.rstrip("\n")
                if not in_jobs:
                    line = line[1:] if line.startswith("{") else line
                    if line.startswith('"jobs": ['):
                        in_jobs = True
                        continue
                    if line:
                        meta.update(json.loads("{" + line.rstrip(",") + "}"))
                    continue
                if line in ("]}", ""):
                    continue
                row = json.loads(line.rstrip(","))
                ids.append(row["jobId"])
                hashes[row["jobId"]] = digest(row)
        table = hashlib.sha256("\n".join(f"{i}\t{h}" for i, h in sorted(hashes.items())).encode()).hexdigest()
        return {"ids": ids, "hashes": hashes, "extras": digest(meta), "checksum": table, "sums": {}}


class Discovered(_ListStore):
    name = "discovered"
    tables = ("discovered_jobs",)
    path_parts = ("jobs", "discovered_jobs.json")

    def insert(self, conn, doc):
        for row in doc["jobs"]:
            conn.execute("INSERT INTO discovered_jobs (job_id, row_json, row_version) VALUES (?, ?, ?)", (row["jobId"], _dumps(row), ROW_VERSION))
        _put_docs(conn, self.name, doc, ("jobs",))

    def compose(self, conn):
        return {**_get_docs(conn, self.name), "jobs": [json.loads(r[0]) for r in conn.execute("SELECT row_json FROM discovered_jobs ORDER BY rowid")]}


class Manual(_ListStore):
    name = "manual"
    tables = ("manual_jobs",)
    path_parts = ("jobs", "manual_jobs.json")

    def insert(self, conn, doc):
        for row in doc["jobs"]:
            conn.execute("INSERT INTO manual_jobs (job_id, row_json, row_version) VALUES (?, ?, ?)", (row["jobId"], _dumps(row), ROW_VERSION))
        _put_docs(conn, self.name, doc, ("jobs",))

    def compose(self, conn):
        return {**_get_docs(conn, self.name), "jobs": [json.loads(r[0]) for r in conn.execute("SELECT row_json FROM manual_jobs ORDER BY rowid")]}


class _MapStore(Store):
    """A file `{"<other keys>": ..., "<map_key>": {id: entry}}`."""
    map_key = "jobs"

    def check(self, doc):
        entries = doc.get(self.map_key) if isinstance(doc, dict) else None
        if not isinstance(entries, dict):
            return None, [f"{self.name}: no `{self.map_key}` object"]
        problems = [f"{self.name}: entry {key} is not an object" for key, entry in entries.items() if not isinstance(entry, dict)]
        problems += self.entry_problems(entries)
        return (None, problems) if problems else (doc, [])

    def entry_problems(self, entries) -> list[str]:
        return []

    def units(self, doc):
        entries = doc[self.map_key]
        return list(entries), dict(entries), {k: v for k, v in doc.items() if k != self.map_key}


def posting_key(job: dict):
    """`dedupe_jobs.posting_key`, loaded by file path (the one definition of a posting; the storage package does not import the discovery package)."""
    global _POSTING_KEY
    if _POSTING_KEY is None:
        import importlib.util
        import sys
        spec = importlib.util.spec_from_file_location("_porting_dedupe", Path(__file__).resolve().parents[1] / "job_discovery" / "dedupe_jobs.py")
        module = importlib.util.module_from_spec(spec)
        keep, sys.dont_write_bytecode = sys.dont_write_bytecode, True
        try:
            spec.loader.exec_module(module)
        finally:
            sys.dont_write_bytecode = keep
        _POSTING_KEY = module.posting_key
    return _POSTING_KEY(job)


_POSTING_KEY = None


class History(_MapStore):
    name = "history"
    tables = ("job_history", "history_text", "history_meta")
    path_parts = ("jobs", "job_history.json")

    def insert(self, conn, doc):
        for job_id, e in doc["jobs"].items():
            job = e.get("job")
            text = job.get("description") if isinstance(job, dict) else None
            kept = {**e, "job": {k: v for k, v in job.items() if k != "description"}} if isinstance(text, str) else e  # a text that is not a string stays in the entry
            conn.execute(
                "INSERT INTO job_history (job_id, first_seen, last_seen, closed_at, absent_runs, absent_since, last_listed_at, entry_json, row_version, posting_key)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (job_id, _str(e.get("firstSeen")) or "", _str(e.get("lastSeen")) or "", _str(e.get("closedAt")), _int(e.get("absentRuns")),
                 _str(e.get("absentSince")), _str(e.get("lastListedAt")), _dumps(kept), ROW_VERSION, posting_key(job) if isinstance(job, dict) else None))
            if isinstance(text, str):
                conn.execute("INSERT INTO history_text (job_id, description, text_hash) VALUES (?, ?, ?)", (job_id, text, hashlib.sha256(text.encode("utf-8")).hexdigest()))
        for key, value in doc.items():
            if key != "jobs":
                conn.execute("INSERT INTO history_meta (key, value_json) VALUES (?, ?)", (key, _dumps(value)))

    def compose(self, conn):
        meta = {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM history_meta ORDER BY rowid")}
        texts = dict(conn.execute("SELECT job_id, description FROM history_text"))
        jobs = {}
        for job_id, entry_json in conn.execute("SELECT job_id, entry_json FROM job_history ORDER BY rowid"):
            entry = json.loads(entry_json)
            if job_id in texts:
                entry["job"]["description"] = texts[job_id]
            jobs[job_id] = entry
        return {**meta, "jobs": jobs}

    def export_from_db(self, conn, data_dir: Path):
        """The export written entry by entry from the cursor, never as one document or one string (the rollback check of the ledger peaked at 2.1 GB). The same
        content and order `compose` gives; returns (path, rows), or None when the store holds nothing."""
        import os  # noqa: PLC0415
        from job_scoring.atomic_write import make_private_dirs  # noqa: PLC0415
        meta = {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM history_meta ORDER BY rowid")}
        meta = dict(sorted(meta.items(), key=lambda item: item[0] != "generation"))  # generation first: the view guard of the previous image reads it from the head of the file
        rows = conn.execute("SELECT COUNT(*) FROM job_history").fetchone()[0]
        if not rows and not any(meta.get(k) for k in meta if k != "jobs"):
            return None
        target = self.exported_path(data_dir)
        make_private_dirs(target.parent)
        partial = target.with_name(f".{target.name}.partial")
        partial.unlink(missing_ok=True)
        with open(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as out:
            out.write("{")
            for key, value in meta.items():
                out.write(f"{json.dumps(key)}: {json.dumps(value, ensure_ascii=False)},\n")
            out.write('"jobs": {')
            first = True
            for job_id, entry_json in conn.execute("SELECT job_id, entry_json FROM job_history ORDER BY rowid"):
                entry = json.loads(entry_json)
                row = conn.execute("SELECT description FROM history_text WHERE job_id = ?", (job_id,)).fetchone()
                if row:
                    entry["job"]["description"] = row[0]
                out.write(("\n" if first else ",\n") + f"{json.dumps(job_id)}: {json.dumps(entry, ensure_ascii=False)}")
                first = False
            out.write("\n}}\n")
            out.flush()
            os.fsync(out.fileno())
        os.replace(partial, target)
        return target, rows

    def side_from_export(self, data_dir: Path) -> dict | None:
        """The `_side` summary of the `.from-db` export read line by line (the layout `export_from_db` writes: one entry per line), one entry in memory at a time.
        None when there is no export."""
        path = self.exported_path(data_dir)
        if not path.exists():
            return None
        ids, hashes, meta, in_jobs = [], {}, {}, False
        with open(path, encoding="utf-8") as handle:
            for raw in handle:
                line = raw.rstrip("\n")
                if not in_jobs:
                    line = line[1:] if line.startswith("{") else line
                    if line.startswith('"jobs": {'):
                        in_jobs = True
                        continue
                    if line:
                        meta.update(json.loads("{" + line.rstrip(",") + "}"))
                    continue
                if line in ("}}", ""):
                    continue
                (job_id, entry), = json.loads("{" + line.rstrip(",") + "}").items()
                ids.append(job_id)
                hashes[job_id] = digest(entry)
        table = hashlib.sha256("\n".join(f"{i}\t{h}" for i, h in sorted(hashes.items())).encode()).hexdigest()
        return {"ids": ids, "hashes": hashes, "extras": digest(meta), "checksum": table, "sums": {}}

    def compose_slim(self, conn):
        """The same document without the ad texts, each entry's `job` carrying `_postingKey` (the stored `dedupe_jobs.posting_key`). For readers that never look at the text."""
        meta = {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM history_meta ORDER BY rowid")}
        jobs = {}
        for job_id, entry_json, key in conn.execute("SELECT job_id, entry_json, posting_key FROM job_history ORDER BY rowid"):
            entry = json.loads(entry_json)
            if isinstance(entry.get("job"), dict):
                entry["job"]["_postingKey"] = key
            jobs[job_id] = entry
        return {**meta, "jobs": jobs}


class Filtered(_MapStore):
    name = "filtered"
    tables = ("filtered_ads",)
    path_parts = ("jobs", "filtered_ads.json")
    map_key = "ads"

    def insert(self, conn, doc):
        for job_id, ad in doc["ads"].items():
            conn.execute("INSERT INTO filtered_ads (job_id, reason, row_json) VALUES (?, ?, ?)", (job_id, _str(ad.get("reason")) or "", _dumps(ad)))
        _put_docs(conn, self.name, doc, ("ads",))

    def compose(self, conn):
        return {**_get_docs(conn, self.name), "ads": {k: json.loads(v) for k, v in conn.execute("SELECT job_id, row_json FROM filtered_ads ORDER BY rowid")}}


class JobState(_MapStore):
    name = "job_state"
    tables = ("job_state",)
    path_parts = ("jobs", "job-state.json")
    KEYS = {"jobId", "status", "statusAt", "keep"}

    def entry_problems(self, entries):
        out = []
        for key, e in entries.items():
            if set(e) != self.KEYS or not isinstance(e["jobId"], str) or e["status"] not in ("new", "saved", "rejected") \
                    or not isinstance(e["keep"], bool) or not (e["statusAt"] is None or isinstance(e["statusAt"], str)):
                out.append(f"job_state: entry {key} does not have the stored shape (jobId, status new|saved|rejected, statusAt, keep)")
        return out

    def insert(self, conn, doc):
        for key, e in doc["jobs"].items():
            conn.execute("INSERT INTO job_state (match_key, job_id, status, status_at, keep) VALUES (?, ?, ?, ?, ?)",
                         (key, e["jobId"], e["status"], e["statusAt"], int(e["keep"])))
        _put_docs(conn, self.name, doc, ("jobs",))

    def compose(self, conn):
        jobs = {k: {"jobId": j, "status": s, "statusAt": at, "keep": bool(keep)}
                for k, j, s, at, keep in conn.execute("SELECT match_key, job_id, status, status_at, keep FROM job_state ORDER BY rowid")}
        return {**_get_docs(conn, self.name), "jobs": jobs}


class Ledger(Store):
    """`data/ai/usage-ledger.jsonl`: doc `{"lines": [row, ...]}`. The row id is the line number among non-blank lines. A blank line is not kept."""
    name = "ledger"
    tables = ("ai_ledger",)
    path_parts = ("ai", "usage-ledger.jsonl")

    def read(self, data_dir):
        path = self.source_path(data_dir)
        if not path.exists():
            return None, []
        lines, problems = [], []
        for number, raw in enumerate(path.read_text(encoding="utf-8").split("\n"), 1):
            if not raw.strip():
                continue
            try:
                row = json.loads(raw)
            except ValueError:
                problems.append(f"ledger: line {number} is not JSON")
                continue
            if not isinstance(row, dict):
                problems.append(f"ledger: line {number} is not an object")
            elif row.get("type") not in ("call", "result") or not isinstance(row.get("ts"), str):
                problems.append(f"ledger: line {number} is not a call or result row with a ts")
            else:
                lines.append(row)
        return (None, problems) if problems else ({"lines": lines}, [])

    def check(self, doc):
        return doc, []

    @staticmethod
    def cost(row) -> float:
        return _real(row.get("cost")) or 0.0

    def insert(self, conn, doc):
        from . import ledger_repo
        calls = {}
        for number, row in enumerate(doc["lines"], 1):
            if row["type"] == "call":
                calls[row.get("id")] = row
            conn.execute(ledger_repo.INSERT_WITH_ID, (number, *ledger_repo.columns(row, calls.get(row.get("id")))))

    def compose(self, conn):
        return {"lines": [json.loads(r[0]) for r in conn.execute("SELECT row_json FROM ai_ledger ORDER BY id")]}

    def units(self, doc):
        ids = [str(i) for i in range(1, len(doc["lines"]) + 1)]
        return ids, dict(zip(ids, doc["lines"])), {}

    def sums(self, doc):
        return {"cost_usd": math.fsum(self.cost(r) for r in doc["lines"])}

    def export(self, doc, data_dir):
        from job_scoring.atomic_write import write_private_text
        target = self.exported_path(data_dir)
        write_private_text(target, "".join(_dumps(r) + "\n" for r in doc["lines"]))
        return target


class Runs(Store):
    """`data/analytics/runs/*.json` (the run records; the `.events.jsonl` files stay files). Doc `{"files": {stem: record}}`; run_id is the file stem."""
    name = "runs"
    tables = ("runs",)
    path_parts = ("analytics", "runs")

    def read(self, data_dir):
        folder = self.source_path(data_dir)
        if not folder.is_dir():
            return None, []
        files, problems = {}, []
        for path in sorted(folder.glob("*.json")):
            try:
                record = _read_json(path)
            except (OSError, ValueError):
                problems.append(f"runs: {path.stem} unreadable or not JSON")
                continue
            if not isinstance(record, dict):
                problems.append(f"runs: {path.stem} is not an object")
            else:
                files[path.stem] = record
        return (None, problems) if problems else ({"files": files}, [])

    def check(self, doc):
        return doc, []

    def insert(self, conn, doc):
        for stem, r in doc["files"].items():
            conn.execute("INSERT INTO runs (run_id, kind, started_at, finished_at, status, record_json) VALUES (?, ?, ?, ?, ?, ?)",
                         (stem, _str(r.get("kind")) or _str(r.get("trigger")) or "", _str(r.get("startedAt")) or "", _str(r.get("finishedAt")),
                          _str(r.get("status")), _dumps(r)))

    def compose(self, conn):
        return {"files": {k: json.loads(v) for k, v in conn.execute("SELECT run_id, record_json FROM runs ORDER BY rowid")}}

    def units(self, doc):
        return list(doc["files"]), dict(doc["files"]), {}

    def export(self, doc, data_dir):
        from job_scoring.atomic_write import write_private_text
        folder = self.exported_path(data_dir)
        for stem, record in doc["files"].items():
            write_private_text(folder / f"{stem}.json", json.dumps(record, ensure_ascii=False, indent=2))
        return folder


class _PaidStore(_MapStore):
    """A paid-answer cache `{"entries": {key: answer}, ...}` (stage 5): one `paid_answers` row per answer, the other top-level keys in `store_docs`. Answers are opaque
    objects (the model's raw reply and its stamps); no column is derived from them, so `fingerprint` and `cost_usd` stay NULL (the ledger owns the money)."""
    map_key = "entries"
    tables = ("paid_answers",)
    feature = ""

    def clear(self, conn) -> None:
        conn.execute("DELETE FROM paid_answers WHERE feature = ?", (self.feature,))
        conn.execute("DELETE FROM store_docs WHERE store = ?", (self.name,))

    def insert(self, conn, doc):
        created = _now_iso()
        for key, entry in doc["entries"].items():
            conn.execute("INSERT INTO paid_answers (feature, answer_key, fingerprint, answer_json, cost_usd, created_at, row_version) VALUES (?, ?, NULL, ?, NULL, ?, ?)",
                         (self.feature, key, _dumps(entry), created, ROW_VERSION))
        _put_docs(conn, self.name, doc, ("entries",))

    def compose(self, conn):
        entries = {k: json.loads(v) for k, v in conn.execute("SELECT answer_key, answer_json FROM paid_answers WHERE feature = ? ORDER BY rowid", (self.feature,))}
        return {**_get_docs(conn, self.name), "entries": entries}


def _now_iso() -> str:
    from datetime import datetime, timezone  # noqa: PLC0415
    return datetime.now(timezone.utc).isoformat()


class PaidFit3(_PaidStore):
    name, feature, path_parts = "paid_fit3", "fit3", ("cache", "fit3.json")


class PaidJobops(_PaidStore):
    name, feature, path_parts = "paid_jobops", "jobops_fit", ("cache", "jobops-fit.json")


class PaidQualification(_PaidStore):
    name, feature, path_parts = "paid_qualification", "qualification", ("cache", "qualification.json")


class Applications(_MapStore):
    """The tracker store `{"version", "updatedAt", "requests": {requestId: appId}, "applications": {appId: {..., "events": [...]}}}` (stage 6)."""
    name = "applications"
    tables = ("application_events", "applications")
    path_parts = ("applications", "applications.json")
    map_key = "applications"

    def entry_problems(self, entries):
        problems = []
        for key, app in entries.items():
            if not isinstance(app.get("events"), list) or not all(isinstance(e, dict) for e in app["events"]):
                problems.append(f"applications: {key} has no event list")
            elif app.get("id") != key:
                problems.append(f"applications: {key} id differs from its key")
            else:
                problems += [f"applications: {key} event {i + 1} out of sequence" for i, e in enumerate(app["events"]) if e.get("seq") != i + 1]
        return problems

    def insert(self, conn, doc):
        for app_id, app in doc["applications"].items():
            record = {k: v for k, v in app.items() if k != "events"}
            posting = app.get("posting")
            job_id = posting.get("jobId") if isinstance(posting, dict) and isinstance(posting.get("jobId"), str) else None
            conn.execute("INSERT INTO applications (application_id, job_id, created_at, record_json, row_version) VALUES (?, ?, ?, ?, ?)",
                         (app_id, job_id, _str(app.get("createdAt")), _dumps(record), ROW_VERSION))
            for event in app["events"]:
                conn.execute("INSERT INTO application_events (application_id, seq, event_id, at, type, event_json) VALUES (?, ?, ?, ?, ?, ?)",
                             (app_id, event["seq"], _str(event.get("id")) or "", _str(event.get("at")), _str(event.get("type")), _dumps(event)))
        _put_docs(conn, self.name, doc, ("applications",))

    def compose(self, conn):
        events: dict[str, list] = {}
        for app_id, event_json in conn.execute("SELECT application_id, event_json FROM application_events ORDER BY application_id, seq"):
            events.setdefault(app_id, []).append(json.loads(event_json))
        apps = {}
        for app_id, record_json in conn.execute("SELECT application_id, record_json FROM applications ORDER BY rowid"):
            apps[app_id] = {**json.loads(record_json), "events": events.get(app_id, [])}
        return {**_get_docs(conn, self.name), "applications": apps}

    def sums(self, doc):
        return {"events": sum(len(a["events"]) for a in doc["applications"].values())}


class ApplicationSettings(Store):
    """The tracker settings file, one key per row (stage 6)."""
    name = "application_settings"
    tables = ("application_settings",)
    path_parts = ("applications", "settings.json")

    def check(self, doc):
        return (doc, []) if isinstance(doc, dict) else (None, ["application_settings: not an object"])

    def units(self, doc):
        return list(doc), dict(doc), {}

    def insert(self, conn, doc):
        for key, value in doc.items():
            conn.execute("INSERT INTO application_settings (key, value_json) VALUES (?, ?)", (key, _dumps(value)))

    def compose(self, conn):
        return {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM application_settings ORDER BY rowid")}

    def clear(self, conn):
        conn.execute("DELETE FROM application_settings")


STORES: tuple[Store, ...] = (Scored(), Discovered(), Manual(), History(), Filtered(), JobState(), Ledger(), Runs())
PAID_STORES: tuple[Store, ...] = (PaidFit3(), PaidJobops(), PaidQualification(), Applications(), ApplicationSettings())  # named explicitly (`--store paid_fit3`), never part of a default import: money is moved one cache at a time
BY_NAME = {s.name: s for s in STORES + PAID_STORES}
DB_NAME = "holojob.db.new"


def select(names) -> list[Store]:
    if not names:
        return list(STORES)
    unknown = [n for n in names if n not in BY_NAME]
    if unknown:
        raise ValueError(f"unknown store: {', '.join(unknown)}")
    return [BY_NAME[n] for n in names]


def dry_run(data_dir: Path, stores=None) -> list[dict]:
    """Per store: file bytes, row count, problems (ids and line numbers only). Writes nothing."""
    report = []
    for store in select(stores):
        path = store.source_path(data_dir)
        doc, problems = store.read(data_dir)
        size = sum(f.stat().st_size for f in path.glob("*.json")) if path.is_dir() else (path.stat().st_size if path.exists() else 0)
        report.append({"store": store.name, "present": path.exists(), "bytes": size, "rows": len(store.units(doc)[0]) if doc else 0, "problems": problems})
    return report


def cache_report(data_dir: Path) -> list[dict]:
    """The paid-answer caches (stage 5, not imported here): file, bytes and entry count only."""
    out = []
    folder = Path(data_dir) / "cache"
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        try:
            doc = _read_json(path)
            inner = doc.get("entries") if isinstance(doc, dict) and isinstance(doc.get("entries"), dict) else doc
            count = len(inner) if isinstance(inner, (dict, list)) else None
        except (OSError, ValueError):
            count = None
        out.append({"file": path.name, "bytes": path.stat().st_size, "entries": count})
    return out


def import_all(conn, data_dir: Path, stores=None) -> list[dict]:
    """One write transaction per store, in the order of STORES (dependencies: jobs before job_text and job_facts). Returns the per-store row counts."""
    done = []
    for store in select(stores):
        doc, problems = store.read(data_dir)
        if problems:
            raise ImportRefused(problems)
        if doc is None:
            continue
        with tx(conn, "write"):
            store.insert(conn, doc)
        done.append({"store": store.name, "rows": len(store.units(doc)[0])})
    return done


class ImportRefused(Exception):
    def __init__(self, problems):
        super().__init__("; ".join(problems[:20]) + (f" (+{len(problems) - 20} more)" if len(problems) > 20 else ""))
        self.problems = problems


def _side(store: Store, doc: dict) -> dict:
    ids, objs, extras = store.units(doc)
    hashes = {i: digest(objs[i]) for i in ids}
    table = hashlib.sha256("\n".join(f"{i}\t{h}" for i, h in sorted(hashes.items())).encode()).hexdigest()
    return {"ids": ids, "hashes": hashes, "extras": digest(extras), "checksum": table, "sums": store.sums(doc)}


def compare(store: Store, source_doc: dict, db_doc: dict) -> dict:
    """Counts, per-row hashes, order, non-row parts, table checksum (sha256 over the sorted id and row hashes) and exact sums of both sides.
    `differing`, `missing` and `extra` are ids, never values."""
    return compare_sides(store, _side(store, source_doc), _side(store, db_doc))


def compare_sides(store: Store, a: dict, b: dict) -> dict:
    """`compare` over two `_side` summaries, so a caller can summarise one side, let its document go, and only then read the other (the rollback check of the ledger
    peaked at 2.1 GB holding the export, the database document and the written text together)."""
    differing = sorted(i for i in a["hashes"] if i in b["hashes"] and a["hashes"][i] != b["hashes"][i])
    missing = sorted(i for i in a["hashes"] if i not in b["hashes"])
    extra = sorted(i for i in b["hashes"] if i not in a["hashes"])
    ok = (not differing and not missing and not extra and a["ids"] == b["ids"] and a["extras"] == b["extras"] and a["checksum"] == b["checksum"]
          and a["sums"] == b["sums"])
    return {"store": store.name, "ok": ok, "source_rows": len(a["ids"]), "db_rows": len(b["ids"]), "equal_rows": len(a["hashes"]) - len(differing) - len(missing),
            "differing": differing, "missing": missing, "extra": extra, "order_equal": a["ids"] == b["ids"], "extras_equal": a["extras"] == b["extras"],
            "source_checksum": a["checksum"], "db_checksum": b["checksum"], "source_sums": a["sums"], "db_sums": b["sums"]}


def verify(conn, data_dir: Path, stores=None, *, files_from: str = "source", allow_missing=(), allow_nothing: bool = False) -> dict:
    """The database against the JSON files (`files_from="source"`) or against the `.from-db` export (`"export"`, the rollback check).
    Also PRAGMA integrity_check and foreign_key_check. A selected store whose file is absent FAILS (a verifier that passes on nothing proves nothing),
    unless it is named in `allow_missing`, and then it must have no rows in the database. If no selected store has a file, the whole check fails
    (unless `allow_nothing`, which a cutover of a store that is really empty sets knowingly)."""
    results = []
    with_file = 0
    for store in select(stores):
        db_side = store.side_from_db(conn) if hasattr(store, "side_from_db") else _side(store, store.compose(conn))  # one document in memory at a time: the database's first, summarised and let go
        if files_from == "export" and hasattr(store, "side_from_export"):  # too large to read back as one document: summarised line by line
            file_side = store.side_from_export(data_dir)
            results.append(compare_sides(store, file_side, db_side) if file_side else {"store": store.name, "ok": False, "problems": ["no export to verify"]})
            with_file += 1 if file_side else 0
            continue
        if files_from == "export":
            doc, problems = _read_export(store, data_dir)
        else:
            doc, problems = store.read(data_dir)
        if problems:
            results.append({"store": store.name, "ok": False, "problems": problems})
            continue
        if doc is None:
            n = len(db_side["ids"])
            allowed = store.name in allow_missing
            results.append({"store": store.name, "ok": allowed and n == 0, "source_rows": 0, "db_rows": n,
                            "note": "file missing (allowed, database empty)" if allowed else "FILE MISSING: nothing to verify against"})
            continue
        with_file += 1
        file_side = _side(store, doc)
        del doc
        results.append(compare_sides(store, file_side, db_side))
    integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
    fk = [tuple(r) for r in conn.execute("PRAGMA foreign_key_check")]
    ok = all(r["ok"] for r in results) and integrity == ["ok"] and not fk and (with_file > 0 or allow_nothing)
    report = {"ok": ok, "data_dir": str(Path(data_dir).resolve()), "stores": results, "integrity_check": integrity, "foreign_key_violations": len(fk)}
    if with_file == 0 and not allow_nothing:
        report["problem"] = "no store file was found under the data dir: nothing was verified"
    return report


def _read_export(store: Store, data_dir: Path):
    """Read an export back with the store's own reader, by pointing it at the `.from-db` path."""
    clone = type(store)()
    clone.source_path = lambda d, s=store: s.exported_path(d)  # type: ignore[method-assign]
    return clone.read(data_dir)


def export_all(conn, data_dir: Path, stores=None, *, verify_after: bool = True) -> dict:
    """Write `<file>.from-db` next to each store's file (never over it), then read them back and compare with the database."""
    written = []
    for store in select(stores):
        if hasattr(store, "export_from_db"):  # a store too large to hold as one document is written from the cursor
            done = store.export_from_db(conn, data_dir)
            if done is not None:
                written.append({"store": store.name, "path": str(done[0]), "rows": done[1]})
            continue
        doc = store.compose(conn)
        if not store.units(doc)[0] and not any(doc.get(k) for k in doc if k not in ("jobs", "ads", "lines", "files")):
            continue
        written.append({"store": store.name, "path": str(store.export(doc, data_dir)), "rows": len(store.units(doc)[0])})
        del doc  # the verification below reads the export back; it must not find this copy still alive
    if not written:
        return {"written": [], "verified": {"ok": False, "problem": "the database holds no rows: nothing was exported"}}
    check = verify(conn, data_dir, [w["store"] for w in written], files_from="export") if verify_after else None
    return {"written": written, "verified": check}


def open_new_database(data_dir: Path, name: str = DB_NAME):
    """Create `data/db/<name>` (refuses to overwrite an existing file) and return the connection."""
    from .connect import connect
    target = Path(data_dir) / "db" / name
    if target.exists():
        raise FileExistsError(f"{target.name} exists; remove it (it is disposable) or pick another name")
    return connect(target), target
