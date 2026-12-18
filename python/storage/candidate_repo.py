"""The profile and the intelligence in the database (TD-02; twin of scripts/candidate-store.js, table `candidate_docs`, flag `candidate_data`).

While the flag is sqlite the database is the only store of both documents and the JSON files `data/profile/candidate-profile.json` and
`data/intelligence/candidate-intelligence.json` are a derived projection that this module and the Node store write after each commit. Python READERS keep reading
the files (the projection); Python WRITERS (the project scan merges into the intelligence) go through `merge_intelligence`, which changes the row in one transaction
(read, change, write: no compare-and-set needed) and keeps `profile_rev` and `stale` as they were. `seed` is the owner's cutover: it copies the two existing files
byte for byte into the table, so nothing is regenerated and no paid call is made.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from job_scoring.atomic_write import PRIVATE_FILE_MODE, make_private_dirs, write_text_atomic

from . import storage_config
from .tx import tx

DOMAINS = ("profile", "intelligence")
FILES = {"profile": "profile/candidate-profile.json", "intelligence": "intelligence/candidate-intelligence.json"}


def enabled(data_dir) -> bool:
    return storage_config.candidate_on(Path(data_dir))


def _open(data_dir):
    """The database, created (and migrated) on a fresh instance."""
    file = storage_config.database_path(Path(data_dir))
    if not file.exists():
        from .connect import connect
        connect(file).close()
    return storage_config.open_store_db(Path(data_dir))


def rows(data_dir) -> dict:
    """{domain: {"body", "rev", "profile_rev", "stale"}} as stored (`body` is the exact text; 'null' after a reset)."""
    if not storage_config.database_path(Path(data_dir)).exists():
        return {}
    conn = storage_config.open_store_db(Path(data_dir))
    try:
        with tx(conn, "read"):
            found = conn.execute("SELECT domain, body, rev, profile_rev, stale FROM candidate_docs").fetchall()
    finally:
        conn.close()
    return {r[0]: {"body": r[1], "rev": r[2], "profile_rev": r[3], "stale": r[4]} for r in found}


def restore(data_dir, documents: dict) -> None:
    """Puts backed-up documents back in one transaction, each with a new revision. `documents` = {domain: {"body": exact text, or None to reset,
    "stale": 0|1}}. The intelligence stays "built for this profile" when `stale` is 0. The projection files follow."""
    data_dir = Path(data_dir)
    if storage_config.backend(data_dir, "candidate_data") != "sqlite":
        storage_config.set_backend(data_dir, "candidate_data", "sqlite")  # before the write: the projection file must never read as "never copied in"
    conn = _open(data_dir)
    try:
        with tx(conn, "write"):
            for domain in DOMAINS:  # the profile first: the intelligence names its revision
                if domain not in documents:
                    continue
                body = documents[domain]["body"]
                body = "null" if body is None else body
                stale = documents[domain].get("stale", 0)
                row = conn.execute("SELECT rev FROM candidate_docs WHERE domain = ?", (domain,)).fetchone()
                profile = conn.execute("SELECT rev FROM candidate_docs WHERE domain = 'profile'").fetchone()
                profile_rev = None if domain == "profile" else (profile[0] if profile and not stale else 0)
                conn.execute("INSERT OR REPLACE INTO candidate_docs (domain, body, rev, profile_rev, stale, sha256, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                             (domain, body, (row[0] + 1) if row else 1, profile_rev, stale, _sha(body), _now()))
    finally:
        conn.close()
    for domain, document in documents.items():
        path = projection_path(data_dir, domain)
        if document["body"] is None:
            path.unlink(missing_ok=True)
        else:
            make_private_dirs(path.parent)
            write_text_atomic(path, document["body"], new_file_mode=PRIVATE_FILE_MODE)


def projection_path(data_dir, domain: str) -> Path:
    return Path(data_dir) / FILES[domain]


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def read(data_dir, domain: str):
    """(document or None, rev). None for no row and for a reset ('null')."""
    conn = storage_config.open_store_db(Path(data_dir))
    try:
        with tx(conn, "read"):
            row = conn.execute("SELECT body, rev FROM candidate_docs WHERE domain = ?", (domain,)).fetchone()
    finally:
        conn.close()
    if row is None:
        return None, 0
    return json.loads(row[0]), row[1]


def merge_intelligence(data_dir, mutate) -> bool:
    """Applies `mutate(doc)` to the stored intelligence in one write transaction, bumps its revision and rewrites the projection. False when there is no intelligence."""
    data_dir = Path(data_dir)
    if not storage_config.database_path(data_dir).exists():
        return False  # a fresh instance holds no intelligence
    conn = storage_config.open_store_db(data_dir)
    try:
        with tx(conn, "write"):
            row = conn.execute("SELECT body, rev, profile_rev, stale FROM candidate_docs WHERE domain = 'intelligence'").fetchone()
            if row is None or row[0] == "null":
                return False
            doc = json.loads(row[0])
            mutate(doc)
            body = json.dumps(doc, indent=2, ensure_ascii=False)
            conn.execute(
                "INSERT OR REPLACE INTO candidate_docs (domain, body, rev, profile_rev, stale, sha256, updated_at) VALUES ('intelligence', ?, ?, ?, ?, ?, ?)",
                (body, row[1] + 1, row[2], row[3], _sha(body), _now()),
            )
    finally:
        conn.close()
    path = projection_path(data_dir, "intelligence")
    make_private_dirs(path.parent)
    write_text_atomic(path, body, new_file_mode=PRIVATE_FILE_MODE)
    return True


def seed(data_dir) -> dict:
    """The cutover's copy: each existing file becomes its row as it is (rev 1; the intelligence is taken as built for the profile). Refuses when a row differs from the file.
    Returns counts and hashes only."""
    data_dir = Path(data_dir)
    conn = storage_config.open_store_db(data_dir)
    report: dict = {}
    try:
        with tx(conn, "write"):
            has_profile = False
            for domain in DOMAINS:
                path = projection_path(data_dir, domain)
                if not path.exists():
                    report[domain] = {"file": False}
                    continue
                text = path.read_text(encoding="utf-8")
                parsed = json.loads(text)
                if not isinstance(parsed, dict):
                    raise ValueError(f"{domain}: the file is not a JSON object")
                row = conn.execute("SELECT body, rev FROM candidate_docs WHERE domain = ?", (domain,)).fetchone()
                if row is not None and row[0] != "null":
                    if row[0] != text:
                        raise ValueError(f"{domain}: the database already holds a different document than the file; nothing was changed")
                    report[domain] = {"file": True, "already": True, "rev": row[1], "sha256": _sha(text)[:16]}
                    has_profile = has_profile or domain == "profile"
                    continue
                rev = (row[1] + 1) if row is not None else 1
                profile_rev = (1 if has_profile or conn.execute("SELECT 1 FROM candidate_docs WHERE domain = 'profile'").fetchone() else 0) if domain == "intelligence" else None
                conn.execute(
                    "INSERT OR REPLACE INTO candidate_docs (domain, body, rev, profile_rev, stale, sha256, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
                    (domain, text, rev, profile_rev, _sha(text), _now()),
                )
                has_profile = has_profile or domain == "profile"
                report[domain] = {"file": True, "already": False, "rev": rev, "bytes": len(text.encode("utf-8")), "sha256": _sha(text)[:16]}
        # verify by reading back
        for domain in DOMAINS:
            if report[domain].get("file"):
                text = projection_path(data_dir, domain).read_text(encoding="utf-8")
                row = conn.execute("SELECT body, sha256 FROM candidate_docs WHERE domain = ?", (domain,)).fetchone()
                report[domain]["verified"] = row is not None and row[0] == text and row[1] == _sha(text)
    finally:
        conn.close()
    report["verified"] = all(v.get("verified", True) for v in report.values() if isinstance(v, dict))
    return report
