#!/usr/bin/env python3
"""Did discovery ever return the ads the owner applied to? Read-only.

    .venv/bin/python scripts/coverage_check.py

For each application record the result is one of
    returned_kept      the ad is in the ledger (a source returned it and it passed the filters)
    returned_dropped   a source returned it and a filter dropped it (data/jobs/filtered_ads.json): the rule is named
    never_returned     no source ever returned it
and how it was matched: `url_or_id` first (the same ad URL, or the same LinkedIn / ATS posting id), then `company_title`
(the same company and title once case, punctuation and spacing are folded).

The report goes to data/reports/coverage-<time>.json and .md (git-ignored, 600 in a 700 folder) and holds the application id,
the result, the method, the matching ledger id or filter reason and the provider. No company, title, URL, note or contact
of an application is written. The console prints the same counts.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]

_spec = importlib.util.spec_from_file_location("_coverage_atomic", ROOT / "python" / "job_scoring" / "atomic_write.py")
_atomic = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_atomic)

_LINKEDIN_ID = re.compile(r"/jobs/view/(?:[^/?#]*-)?(\d{6,})")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_NUMERIC_TAIL = re.compile(r"/(\d{5,})/?$")


def url_keys(url: str) -> set[str]:
    """Keys an ad URL answers to: the URL without query and fragment, and the posting id it carries (LinkedIn view id, an ATS uuid or number)."""
    if not isinstance(url, str) or not url.strip():
        return set()
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return set()
    host = (parsed.hostname or "").lower().removeprefix("www.")
    path = parsed.path.rstrip("/")
    keys = set()
    if host and path:
        keys.add(f"url:{host}{path.lower()}")
    for pattern in (_LINKEDIN_ID, _NUMERIC_TAIL):
        found = pattern.search(parsed.path)
        if found:
            keys.add(f"id:{found.group(1)}")
    for found in _UUID.findall(parsed.path):
        keys.add(f"id:{found.lower()}")
    return keys


def fold(text) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).strip()


def pair_key(company, title) -> str | None:
    company, title = fold(company), fold(title)
    return f"{company}|{title}" if company and title else None


def _json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _store(root: Path, flag: str, name: str) -> dict:
    """A store's document: from the database when the store is master there (its file is frozen), else the file."""
    sys.path.insert(0, str(ROOT / "python"))
    from storage import master  # noqa: PLC0415
    if master.is_master(root / "data", flag):
        return master.read(root / "data", flag)
    return _json(root / "data" / "jobs" / name)


def _index(rows) -> tuple[dict[str, list], dict[str, list]]:
    """(by url/id key, by company+title key) -> [(id, provider or reason)]."""
    by_url: dict[str, list] = {}
    by_pair: dict[str, list] = {}
    for ident, job, label in rows:
        for key in url_keys(job.get("jobUrl") or job.get("url")) | ({f"id:{job['externalId']}"} if job.get("externalId") else set()):
            by_url.setdefault(key, []).append((ident, label))
        pair = pair_key(job.get("company"), job.get("title"))
        if pair:
            by_pair.setdefault(pair, []).append((ident, label))
    return by_url, by_pair


def check(root: Path) -> dict:
    ledger = _store(root, "job_history", "job_history.json")
    filtered = _store(root, "filtered_ads", "filtered_ads.json")
    try:
        store = read_store(root / "data" / "applications" / "applications.json")
    except (OSError, ValueError):
        store = {}

    kept_rows = [
        (ident, entry["job"], entry["job"].get("provider") or "?")
        for ident, entry in (ledger.get("jobs") or {}).items()
        if isinstance(entry, dict) and isinstance(entry.get("job"), dict)
    ]
    dropped_rows = [
        (ident, ad, str(ad.get("reason") or "?").split(":", 1)[0][:40])
        for ident, ad in (filtered.get("ads") or {}).items()
        if isinstance(ad, dict) and not ad.get("inLedger")
    ]
    kept = _index(kept_rows)
    dropped = _index(dropped_rows)

    apps = store.get("applications")
    records = apps.items() if isinstance(apps, dict) else enumerate(apps or [])
    rows = []
    for ident, record in records:
        posting = record.get("posting") if isinstance(record, dict) else None
        posting = posting if isinstance(posting, dict) else {}
        # The application's own ids: its URL, and the job id it was saved under (a ledger id when the ad came from discovery).
        keys = url_keys(posting.get("url"))
        pair = pair_key(posting.get("company"), posting.get("title"))
        job_id = posting.get("jobId") if isinstance(posting.get("jobId"), str) else None
        result = None
        for state, (by_url, by_pair) in (("returned_kept", kept), ("returned_dropped", dropped)):
            hit = next((m for key in sorted(keys) for m in by_url.get(key, [])), None)
            if hit:
                result = (state, "url_or_id", hit)
                break
            if state == "returned_kept" and job_id and job_id in (ledger.get("jobs") or {}):
                result = (state, "url_or_id", (job_id, (ledger["jobs"][job_id].get("job") or {}).get("provider") or "?"))
                break
            hit = by_pair.get(pair, [None])[0] if pair else None
            if hit:
                result = (state, "company_title", hit)
                break
        if result is None:
            rows.append({"application": str(ident), "result": "never_returned", "method": None, "matched": None, "via": None})
        else:
            rows.append({"application": str(ident), "result": result[0], "method": result[1], "matched": result[2][0], "via": result[2][1]})

    counts = {name: sum(1 for r in rows if r["result"] == name) for name in ("returned_kept", "returned_dropped", "never_returned")}
    return {"generatedAt": datetime.now(timezone.utc).isoformat(), "applications": len(rows), "counts": counts, "rows": rows}


def markdown(report: dict) -> str:
    lines = [f"# Discovery coverage of the applications ({report['generatedAt'][:10]})", ""]
    lines.append(f"Applications checked: {report['applications']}.")
    for name, number in report["counts"].items():
        lines.append(f"- {name}: {number}")
    lines += ["", "| application | result | method | matched ledger or filter id | via |", "|---|---|---|---|---|"]
    for row in report["rows"]:
        lines.append(f"| {row['application']} | {row['result']} | {row['method'] or ''} | {row['matched'] or ''} | {row['via'] or ''} |")
    return "\n".join(lines) + "\n"


def write(root: Path, report: dict) -> list[Path]:
    folder = root / "data" / "reports"
    _atomic.make_private_dirs(folder)
    stamp = report["generatedAt"][:19].replace(":", "").replace("-", "")
    paths = [folder / f"coverage-{stamp}.json", folder / f"coverage-{stamp}.md"]
    _atomic.write_private_text(paths[0], json.dumps(report, indent=1))
    _atomic.write_private_text(paths[1], markdown(report))
    return paths


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    report = check(args.root)
    paths = write(args.root, report)
    print(f"Applications checked: {report['applications']}")
    for name, number in report["counts"].items():
        print(f"  {name}: {number}")
    print("Report: " + ", ".join(str(p.relative_to(args.root)) for p in paths))
    return 0


if __name__ == "__main__":
    sys.exit(main())
