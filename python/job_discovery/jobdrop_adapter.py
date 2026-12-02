"""JobDrop LinkedIn engine, called as a subprocess in its own virtualenv (see jobdrop_worker.py for why).

`fetch_jobs` has the shape of `jobspy_adapter.fetch_jobs` and returns the same kind of frame, so the provider treats both alike:
`attrs["rateLimited"]` is True when a search ended on an HTTP 429, `attrs["sitesFailed"]` names a site that raised. `attrs["httpStats"]`
carries the worker's request counts of that search (real HTTP attempts, 429s the library retried, 429s that ended a search).
`fetch_descriptions` is the deferred fetch: one LinkedIn detail request per ad, for the ads the caller picked.

Sites other than LinkedIn (Indeed and Glassdoor, only for countries they support) stay with JobSpy: JobDrop is the LinkedIn engine.
The JobDrop environment is `.venv-jobdrop` beside `.venv` (`HOLOJOB_JOBDROP_PYTHON` points elsewhere). Nothing here makes a model call.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
from pathlib import Path

import pandas as pd

import jobspy_adapter

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path(__file__).resolve().parent / "jobdrop_worker.py"
SEARCH_TIMEOUT_SEC = 600
DETAILS_TIMEOUT_SEC = 3600


class JobDropError(RuntimeError):
    """The worker could not answer. The message is a fixed code, never library output."""


def python_path() -> Path:
    override = os.environ.get("HOLOJOB_JOBDROP_PYTHON")
    return Path(override) if override else ROOT / ".venv-jobdrop" / "bin" / "python"


def available() -> bool:
    return python_path().is_file() and WORKER.is_file()


def _call(request: dict, timeout: int) -> dict:
    try:
        done = subprocess.run(
            [str(python_path()), "-I", str(WORKER)], input=json.dumps(request), capture_output=True, text=True, timeout=timeout, check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise JobDropError("worker_timeout") from exc
    except OSError as exc:
        raise JobDropError("worker_not_started") from exc
    if done.returncode != 0:
        raise JobDropError(f"worker_exit_{done.returncode}")
    try:
        answer = json.loads(done.stdout)
    except ValueError as exc:
        raise JobDropError("worker_bad_answer") from exc
    if not isinstance(answer, dict):
        raise JobDropError("worker_bad_answer")
    return answer


def _empty(stats: dict | None = None) -> pd.DataFrame:
    df = pd.DataFrame()
    df.attrs["httpStats"] = stats or {}
    return df


def fetch_jobs(
    search_term: str,
    location: str,
    remote: bool = False,
    country: str = jobspy_adapter.DEFAULT_COUNTRY,
    hours_old: int | None = None,
    results_wanted: int | None = None,
    descriptions: bool = False,
    allowed_sites: list[str] | None = None,
    company_ids: list[int] | None = None,
) -> pd.DataFrame:
    """One search. LinkedIn through JobDrop, the other sites of the country (if any) through JobSpy. Never raises for a failed search:
    the frame says so in its attrs, as JobSpy's does."""
    loc, is_remote = jobspy_adapter._resolve_location(location, remote, country)
    sites = jobspy_adapter._sites_for_country(country)
    if allowed_sites is not None:  # the owner's site switches (Settings > Sources)
        sites = [site for site in sites if site in allowed_sites]
    if company_ids:  # the watched companies: LinkedIn only, the other sites cannot filter on a LinkedIn id
        sites = [site for site in sites if site == jobspy_adapter.SITE_LINKEDIN]
    others = [site for site in sites if site != jobspy_adapter.SITE_LINKEDIN]
    frames: list[pd.DataFrame] = []
    sites_failed: list[str] = []
    rate_limited = False
    stats: dict = {}

    if jobspy_adapter.SITE_LINKEDIN in sites:
        try:
            answer = _call(
                {"mode": "search", "term": search_term, "location": loc, "hours": int(hours_old or 72), "wanted": int(results_wanted or 50),
                 "remote": bool(is_remote), "descriptions": bool(descriptions), **({"companyIds": [int(i) for i in company_ids]} if company_ids else {})},
                SEARCH_TIMEOUT_SEC,
            )
        except JobDropError as exc:
            logger.warning("JobDrop failed for %r @ %r: %s", search_term, loc or "remote", exc)
            sites_failed.append(jobspy_adapter.SITE_LINKEDIN)
        else:
            stats = answer.get("stats") or {}
            rows = answer.get("rows") or []
            if stats.get("error"):
                sites_failed.append(jobspy_adapter.SITE_LINKEDIN)
            rate_limited = bool(stats.get("final429"))
            if rows:
                frames.append(pd.DataFrame(rows))
    if others:
        other = jobspy_adapter.fetch_jobs(search_term, location, remote=remote, country=country, hours_old=hours_old, results_wanted=results_wanted, sites=others)
        rate_limited = rate_limited or bool(other.attrs.get("rateLimited"))
        sites_failed += list(other.attrs.get("sitesFailed") or [])
        if not other.empty:
            frames.append(other)

    df = pd.concat(frames, ignore_index=True) if frames else _empty()
    df.attrs["rateLimited"] = rate_limited
    df.attrs["sitesFailed"] = sites_failed
    df.attrs["httpStats"] = stats
    return df


def fetch_descriptions(ads: list[dict], *, pause_sec: float, stop_after_429: int) -> tuple[dict, list[str], dict]:
    """(results, not_attempted, stats). `ads` is [{"id": "li-123", "title", "location"}]. A result is {"description", "jobUrlDirect",
    "isRemote"} or None when LinkedIn gave no text. The worker stops after `stop_after_429` detail requests that ended on a 429; the ads
    it did not reach are in `not_attempted`. Raises JobDropError when the worker itself failed (every ad is then not attempted)."""
    if not ads:
        return {}, [], {}
    answer = _call({"mode": "details", "ads": ads, "pauseSec": pause_sec, "stopAfter429": stop_after_429}, DETAILS_TIMEOUT_SEC)
    return answer.get("results") or {}, list(answer.get("notAttempted") or []), answer.get("stats") or {}
