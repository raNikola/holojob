"""Deduplicate normalized jobs: by URL, then ads that are one posting (title, company and the same text) across every source.

Title and company alone never make two ads one (owner decision 2026-12-05): without an identical text they stay apart."""

from __future__ import annotations

import hashlib
import html
import importlib.util
import re
from pathlib import Path

MIN_SAME_TEXT_CHARS = 200  # = job_history.THIN_DESCRIPTION_CHARS: a shorter text confirms nothing
_TAG = re.compile(r"<[^>]+>")
_WORD = re.compile(r"[^\W_]+")

# The scorer's country table, loaded by path so its sibling modules do not shadow this package's.
_spec = importlib.util.spec_from_file_location(
    "_dedupe_geography", Path(__file__).resolve().parents[1] / "job_scoring" / "geography.py"
)
_geography = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_geography)
_employer_spec = importlib.util.spec_from_file_location("_dedupe_employer_key", Path(__file__).resolve().parents[1] / "job_scoring" / "employer_key.py")
_employer_key = importlib.util.module_from_spec(_employer_spec)
_employer_spec.loader.exec_module(_employer_key)


def _norm(value: str | None) -> str:
    return " ".join((value or "").strip().lower().split())


def _exact_key(job: dict) -> str:
    url = _norm(job.get("jobUrl"))
    if url:
        return f"url:{url}"
    return (
        f"tcl:{_norm(job.get('title'))}"
        f"|{_norm(job.get('company'))}"
        f"|{_norm(job.get('location'))}"
    )


def _company_name(value: str | None) -> str:
    """The company without a trailing country: "Fivetran Serbia" is Fivetran's Serbian
    entity, and the same role arrives under "Fivetran" from other boards. A name that
    ends "of <country>" ("Bank of Serbia") is the country's own and stays whole."""
    name = _norm(value)
    words = name.split()
    for size in (2, 1):
        if len(words) > size and _geography.country_of_name(" ".join(words[-size:])):
            rest = words[:-size]
            if rest[-1] not in ("of", "in", "for", "de", "du"):
                return " ".join(rest)
    return name


def posting_key(job: dict) -> str | None:
    """One posting is often several ads: LinkedIn posts it once per city, and the same posting reaches us from LinkedIn and
    from the company's own board. Confirmed by the text: title, company and the same words (case, markup and punctuation
    ignored). None when any of the three is missing or the text is too short to confirm anything: such an ad stands alone.
    The one definition: import, the ledger's "listed elsewhere" and the list's copy groups all read it."""
    title = _norm(job.get("title"))
    company = _company_name(job.get("company"))
    if not title or not company or _employer_key.is_placeholder(job.get("company")):  # an ad with no employer ("Unknown") is never the same posting as another
        return None
    text = _words(job)
    if len(text) < MIN_SAME_TEXT_CHARS:
        return None
    return f"tx:{title}|{company}|{hashlib.sha1(text.encode('utf-8')).hexdigest()[:16]}"


def _words(job: dict) -> str:
    """The ad text as words: markup, case and punctuation ignored."""
    return " ".join(_WORD.findall(_TAG.sub(" ", html.unescape(job.get("description") or "")).lower()))


def text_hash(job: dict) -> str | None:
    """Hash of the ad text alone (the words, whatever the markup); None for an ad with no text."""
    text = _words(job)
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16] if text else None


def _rank(job: dict) -> tuple:
    description = (job.get("description") or "").strip()
    return (
        1 if description else 0,
        len(description),
        job.get("scrapedAt") or "",
        job.get("datePosted") or "",
    )


_RECORD_FIELDS = ("jobId", "jobUrl", "location", "provider", "datePosted", "scrapedAt")


def _record(job: dict) -> dict:
    return {name: job.get(name) for name in _RECORD_FIELDS}


def merge_posted(*groups: list | None, own: dict) -> list[dict]:
    """The records of the other ads of one posting, one per ad and location, the ad itself left out."""
    seen = {(own.get("jobId"), own.get("location"))}
    out = []
    for record in (r for group in groups for r in group or []):
        mark = (record.get("jobId") or record.get("jobUrl"), record.get("location"))
        if mark not in seen:
            seen.add(mark)
            out.append(record)
    return out


def _collapse(jobs: list[dict], key_fn, keep_urls: bool = False) -> list[dict]:
    """One job per key, the best ranked. With `keep_urls` the winner lists the other URLs of its key in `alsoListedAt` (package 7)
    and the other ads' own id, address, location, source and dates in `alsoPosted` (owner decision 2026-12-05)."""
    best: dict[str, dict] = {}
    losers: dict[str, list[str]] = {}
    records: dict[str, list[dict]] = {}
    unkeyed: list[dict] = []

    for job in jobs:
        key = key_fn(job)
        if key is None:
            unkeyed.append(job)
            continue
        current = best.get(key)
        if current is None:
            best[key] = job
            continue
        winner, loser = (job, current) if _rank(job) > _rank(current) else (current, job)
        best[key] = winner
        losers.setdefault(key, []).extend([*(loser.get("alsoListedAt") or []), loser.get("jobUrl")])
        records.setdefault(key, []).extend([*(loser.get("alsoPosted") or []), _record(loser)])

    if keep_urls:
        for key, urls in losers.items():
            job = best[key]
            known = {job.get("jobUrl"), *(job.get("alsoListedAt") or [])}
            extra = [u for u in dict.fromkeys(urls) if u and u not in known]
            if extra:
                job = {**job, "alsoListedAt": [*(job.get("alsoListedAt") or []), *extra]}
            best[key] = {**job, "alsoPosted": merge_posted(job.get("alsoPosted"), records[key], own=job)}

    return list(best.values()) + unkeyed


def dedupe_jobs(jobs: list[dict]) -> list[dict]:
    return _collapse(_collapse(jobs, _exact_key), posting_key, keep_urls=True)
