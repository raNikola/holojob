"""Stapply dataset provider (owner decision 2026-12-02): data.stapply.ai, CC0, one Parquet file of the ads of 95 sources (ATS platforms,
company sites, public employment services, a few boards). No scraping and no LinkedIn.

The dataset is queried in place with DuckDB over HTTP (`all.parquet`, 4.5 GB): only the columns and row groups the query needs are read,
nothing is downloaded to disk. The query selects by Holojob's own title vocabulary (`role_filter`: include and near phrases, plus the
search terms) and by the scope of the configured searches (the countries the locations name, and remote when a remote filter is set).

What is "new" (owner decision 2026-12-02, second round; checked on the real dataset): an ad is new to Holojob when the DATASET first saw it, not when the
employer posted it. `uuid` is a UUIDv7 "given when the posting first entered the dataset", so its first 48 bits are the entry moment; `posted_at` is a string in
four shapes, usually older than the entry (3,526 of 3,737 matched rows that entered in 4 days were posted more than 6 h before they entered, 1,618 more than 72 h),
sometimes later, sometimes empty. A window on `posted_at` therefore never took an ad that was posted days ago and only just reached the dataset. So:

  * the window is applied in the query itself (otherwise old rows fill the row cap) and again in Python, with one rule. It is the discovery config's, the same one
    the other searches use (time since this source last completed + overlap, `defaultWindowHours` before the first run), kept in `search_state.json` under provider `stapply`;
  * an ad's moment is the moment encoded in its `uuid` (the entry moment); only an ad whose uuid is no UUIDv7 (none in the dataset today) falls back to its
    `posted_at` when that parses and is not in the future; an ad with neither has no moment and is not taken. The posting date stays what it was, the ad's
    own `datePosted`, which is what the ad's age is judged by;
  * an age cap (`stapplyMaxAgeDays`, default 14; owner decision 2026-12-02): an ad that passed the place and role filters and whose POSTING date is reliable (it
    parses and is not in the future) and older than the cap is dropped with the reason `too_old`: it is recorded with the filtered ads (the record the Activity and
    All-ads views read) and never reaches the list, so no paid step touches it. An ad with no posting date, or an unreliable one, is kept;
  * only ads the LEDGER does not hold are returned (the same URL, the same job id, or the same title and company as an ad the ledger has,
    by the importer's own keys). A known ad is not staged, counted as read, or changed; it is counted in the run record.

Then the same filters as the other sources: the location filter (`location_drop_reason`: the configured locations, remote where a remote filter is set; no home-country check, since Europe and remote are searched on purpose) and the role filter (`assess_job`, on the dataset's own text).
An ad that passed and has no text of 200 characters or more gets one bounded attempt to read its own page (`safe_fetch` and the JSON-LD
reader of Fill from ad), `stapplyMaxDescriptionFetches` per run; what stays empty is kept and retried by the ledger's retry rule.
"""

from __future__ import annotations

import importlib.util
import logging
import re
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import dedupe_jobs
import deferred_fetch
import discovery_config
import importer
import regional_gate
import search_state
from providers import role_filter
from providers.base_provider import (
    JobProvider,
    ProviderOutcome,
    _geography,
    build_canonical_job,
    dropped_ad,
    failure_reason,
    format_pay_range,
    location_drop_reason,
)
from read_class import READ_INCOMPLETE

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
PARQUET_URL = "https://storage.stapply.ai/jobs/v1/all.parquet"
STATE_KEY = search_state.search_key("stapply", "all")  # one key for reading the window and for recording the run
FUTURE_SLACK = timedelta(days=1)
COLUMNS = (
    "global_id, uuid, url, apply_url, title, company, ats_type, location, country_iso, is_remote, workplace_type, posted_at, "
    "description, salary_min, salary_max, salary_currency, salary_period, employment_type"
)


def _load_by_path(relative: str, name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "python" / relative)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # a dataclass in the module looks itself up here
    spec.loader.exec_module(module)
    return module


# ---- the query ---------------------------------------------------------------------------------------------------------


def title_pattern(search_terms: list[str]) -> str:
    """One regular expression for DuckDB: every include and near phrase of the role filter's vocabulary, and the search terms, folded the
    way the filter folds. A coarse net: the exact decision is made in Python by `assess_job`."""
    vocab = role_filter.vocabulary()
    phrases = {p for p in [*vocab.include, *vocab.near, *(role_filter._fold(t) for t in search_terms or [])] if p and p.strip()}
    return "|".join(re.escape(p) for p in sorted(phrases, key=lambda x: (-len(x), x)))


def scope_countries(locations: list[str]) -> list[str]:
    """The ISO country codes the configured locations cover: "Niš, Serbia" -> RS, "Europe" -> every European country, a country -> itself.
    A place the geography table does not know matches nothing (unknown never widens a search)."""
    wanted = {code for loc in locations or [] if (loc or "").strip().lower() != "remote" for code in _geography.place_codes(loc)}
    return sorted(country for country in _geography.country_codes() if any(_geography.covers(code, country) for code in wanted))


def wants_remote(locations: list[str], remote_filters: list[str]) -> bool:
    return any((f or "").lower() == "remote" for f in remote_filters or []) or any((loc or "").strip().lower() == "remote" for loc in locations or [])


def run_query(url: str, *, pattern: str, countries: list[str], remote: bool, cutoff: datetime, max_rows: int, extension_dir: Path | None,
              timeout_sec: float, now: datetime | None = None) -> list[dict]:
    """The matching rows as dicts, newest first, at most `max_rows`. Raises when DuckDB is missing, the file cannot be read or the time
    limit passes. A local path works too (the tests); only an http(s) address needs the httpfs extension."""
    import duckdb

    con = duckdb.connect()
    con.execute("SET TimeZone = 'UTC'")
    if url.startswith("http"):
        if extension_dir is not None:
            extension_dir.mkdir(parents=True, exist_ok=True)
            con.execute("SET extension_directory = ?", [str(extension_dir)])
        con.execute("INSTALL httpfs")
        con.execute("LOAD httpfs")
    # The moment rule of `ad_moment`, in SQL: the entry moment inside a UUIDv7 (not in the future), else posted_at when it parses and is not in the future, else
    # none. An ad with no moment is not selected (it cannot be told from an old one). Rows are newest first, so a row cap keeps the newest entries.
    sql = f"""
        SELECT {COLUMNS} FROM (
            SELECT {COLUMNS}, coalesce(CASE WHEN u <= CAST(? AS TIMESTAMPTZ) + INTERVAL 1 DAY THEN u END, CASE WHEN p <= CAST(? AS TIMESTAMPTZ) + INTERVAL 1 DAY THEN p END) AS moment FROM (
                SELECT {COLUMNS}, try_cast(posted_at AS TIMESTAMPTZ) AS p, try(uuid_extract_timestamp(try_cast(uuid AS UUID))) AS u
                FROM read_parquet(?)
                WHERE regexp_matches(lower(strip_accents(coalesce(title, ''))), ?)
                  AND (country_iso = ANY(?) OR (? AND (coalesce(is_remote, false) OR workplace_type IN ('remote', 'onsite_or_remote'))))
            )
        ) WHERE moment >= CAST(? AS TIMESTAMPTZ)
        ORDER BY moment DESC
        LIMIT ?"""
    timer = threading.Timer(timeout_sec, con.interrupt)
    timer.start()
    try:
        stamp = (now or datetime.now(timezone.utc)).isoformat()
        cursor = con.execute(sql, [stamp, stamp, url, pattern, countries, bool(remote), cutoff.isoformat(), int(max_rows)])
        names = [d[0] for d in cursor.description]
        return [dict(zip(names, row)) for row in cursor.fetchall()]
    finally:
        timer.cancel()
        con.close()


def newest_entry(url: str, *, extension_dir: Path | None, timeout_sec: float) -> datetime | None:
    """The newest entry moment (UUIDv7) of the whole dataset: how fresh the snapshot is. None when it cannot be read; never an error for the run."""
    con = None
    try:
        import duckdb

        con = duckdb.connect()
        con.execute("SET TimeZone = 'UTC'")
        if url.startswith("http"):
            if extension_dir is not None:
                extension_dir.mkdir(parents=True, exist_ok=True)
                con.execute("SET extension_directory = ?", [str(extension_dir)])
            con.execute("INSTALL httpfs")
            con.execute("LOAD httpfs")
        timer = threading.Timer(timeout_sec, con.interrupt)
        timer.start()
        try:
            value = con.execute("SELECT max(try(uuid_extract_timestamp(try_cast(uuid AS UUID)))) FROM read_parquet(?)", [url]).fetchone()[0]
        finally:
            timer.cancel()
        return value if isinstance(value, datetime) else None
    except Exception:  # noqa: BLE001  a freshness note is never worth a failed source
        return None
    finally:
        if con is not None:
            con.close()


# ---- the moment of an ad -----------------------------------------------------------------------------------------------


def parse_posted(value) -> datetime | None:
    if isinstance(value, datetime):
        moment = value
    else:
        try:
            moment = datetime.fromisoformat(str(value).strip())
        except ValueError:
            return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def uuid7_moment(value) -> datetime | None:
    """The moment a UUIDv7 encodes (its first 48 bits, milliseconds), or None for anything else."""
    text = str(value or "").replace("-", "")
    if len(text) != 32 or text[12] != "7":
        return None
    try:
        return datetime.fromtimestamp(int(text[:12], 16) / 1000, timezone.utc)
    except (ValueError, OverflowError, OSError):
        return None


def shorten_places(text: str, limit: int) -> str:
    """A list of places cut to `limit` characters after its last whole entry (";" or "|", else ","); unchanged when it fits."""
    if len(text) <= limit:
        return text
    head = text[: limit + 1]
    cut = max(head.rfind(";"), head.rfind("|"))
    if cut <= 0:
        cut = head.rfind(",")
    return text[: cut if cut > 0 else limit].rstrip(" ;|,")


def ad_moment(row: dict, now: datetime) -> tuple[datetime | None, str]:
    """(moment, basis): the entry moment of the UUIDv7 ("uuid", not in the future), else `posted_at` when it parses and is not in the future ("posted_at"),
    else (None, "none"). The posting date is only the fallback for an ad whose uuid carries no moment; it is never preferred to the entry moment."""
    entered = uuid7_moment(row.get("uuid"))
    if entered is not None and entered <= now + FUTURE_SLACK:
        return entered, "uuid"
    posted = parse_posted(row.get("posted_at"))
    if posted is not None and posted <= now + FUTURE_SLACK:
        return posted, "posted_at"
    return None, "none"


# ---- the ledger --------------------------------------------------------------------------------------------------------


class LedgerKeys:
    """What the ledger already holds, by the importer's own keys (dedupe_jobs): job id, the lower-cased URL, and the same posting (title, company and text)."""

    def __init__(self, jobs: dict | None = None) -> None:
        self.ids = set(jobs or {})
        self.exact: set[str] = set()
        self.cross: set[str] = set()
        for entry in (jobs or {}).values():
            job = (entry or {}).get("job") or {}
            self.exact.add(dedupe_jobs._exact_key(job))
            cross = dedupe_jobs.posting_key(job)
            if cross:
                self.cross.add(cross)

    def holds(self, job: dict) -> bool:
        cross = dedupe_jobs.posting_key(job)
        return job["jobId"] in self.ids or dedupe_jobs._exact_key(job) in self.exact or bool(cross and cross in self.cross)

    @classmethod
    def load(cls, root: Path) -> tuple["LedgerKeys", str | None]:
        path = root / "data" / "jobs" / deferred_fetch._history.LEDGER_FILE
        if not path.exists():
            return cls(), None
        try:
            return cls(deferred_fetch._history.load(path, read_only=True).get("jobs") or {}), None
        except Exception as exc:
            return cls(), f"the ledger could not be read ({type(exc).__name__}); every Stapply ad that passes the filters is returned"


# ---- the provider ------------------------------------------------------------------------------------------------------


class StapplyProvider(JobProvider):
    provider_name = "stapply"

    def __init__(self) -> None:
        self.root = ROOT
        self.clock = lambda: datetime.now(timezone.utc)
        self.sleep = time.sleep
        self.url = PARQUET_URL
        self.query = run_query  # a test replaces these four
        self.newest = newest_entry
        self.fetch_page = None
        self.read_ad = None
        self.completed_searches: dict[str, str] = {}

    def fetch_jobs(self, search_terms: list[str], locations: list[str], remote_filters: list[str], country: str) -> list[dict]:
        settings, problems = discovery_config.load()
        for problem in problems:
            logger.warning("%s", problem)
        now = self.clock()
        self.completed_searches = {}
        hours, basis = search_state.window_hours(search_state.load(self.root), self.provider_name, STATE_KEY, now, settings)
        cutoff = now - timedelta(hours=hours)
        countries = scope_countries(locations)
        remote = wants_remote(locations, remote_filters)
        if not countries and not remote:
            self.last_outcome = ProviderOutcome(status="skipped", skip_reason="no place of the configured searches is known to the geography table")
            return []
        max_rows = int(settings["stapplyMaxRows"])
        max_age = timedelta(days=int(settings["stapplyMaxAgeDays"]))
        try:
            rows = self.query(
                self.url, pattern=title_pattern(search_terms), countries=countries, remote=remote, cutoff=cutoff, max_rows=max_rows,
                extension_dir=self.root / "data" / "cache" / "duckdb", timeout_sec=float(settings["stapplyQueryTimeoutSec"]),
            )
        except Exception as exc:
            logger.exception("Stapply query failed")
            self.last_outcome = ProviderOutcome(status="failed", error=failure_reason(exc))
            return []

        ledger, ledger_warning = LedgerKeys.load(self.root)
        terms = tuple(search_terms or ())
        kept: list[dict] = []
        dropped: list[dict] = []
        external: dict[str, str] = {}
        counts = {"queried": len(rows), "knownInLedger": 0, "outsideWindow": 0, "postedAt": 0, "uuidMoment": 0, "noMoment": 0, "placeDropped": 0, "roleDropped": 0, "tooOld": 0}
        for row in rows:
            job = self._canonical(row)
            if not job["jobUrl"] or not job["title"]:
                continue
            moment, moment_basis = ad_moment(row, now)
            if moment is None:
                counts["noMoment"] += 1  # no usable date at all: it cannot be told from an old ad, so it is not taken
                continue
            if moment < cutoff:
                counts["outsideWindow"] += 1
                continue
            counts["postedAt" if moment_basis == "posted_at" else "uuidMoment"] += 1
            if ledger.holds(job):
                counts["knownInLedger"] += 1
                continue
            ext = row.get("global_id")
            reason = location_drop_reason(job, locations, remote_filters)
            if reason is not None:
                counts["placeDropped"] += 1
                dropped.append(dropped_ad(job, reason, ext))
                continue
            reason = role_filter.assess_job(job, "", terms)
            if reason is not None:
                counts["roleDropped"] += 1
                dropped.append(dropped_ad(job, reason, ext))
                continue
            posted = parse_posted(row.get("posted_at"))  # the posting date judges the ad's age, and only where it is reliable
            if posted is not None and posted <= now + FUTURE_SLACK and now - posted > max_age:
                counts["tooOld"] += 1
                dropped.append(dropped_ad(job, "too_old", ext))
                continue
            kept.append(job)
            if ext:
                external[job["jobId"]] = ext

        descriptions = self._fill_descriptions(kept, settings)
        for job in kept:  # after every filter has read the full text: the importer refuses a longer one, and Stapply would offer the ad again each run
            for key in ("location", "searchLocation"):
                job[key] = shorten_places(job.get(key) or "", importer.MAX_LENGTH[key])
        read = len(kept) + len(dropped)
        self.stage(kept, part="stapply", read=read, external_ids=external, dropped=dropped)

        newest = self.newest(self.url, extension_dir=self.root / "data" / "cache" / "duckdb", timeout_sec=float(settings["stapplyQueryTimeoutSec"]))
        capped = len(rows) >= max_rows
        outcome = ProviderOutcome(read=read, kept=len(kept))
        if ledger_warning:
            outcome.warnings.append(ledger_warning)
        if capped:
            outcome.status, outcome.read_class = "partial", READ_INCOMPLETE
            outcome.warnings.append(f"the query reached its row cap ({max_rows}): the newest ads were read, older ones in the window were not; raise stapplyMaxRows or shorten the window")
        else:
            self.completed_searches = {STATE_KEY: now.isoformat()}
        if descriptions["noText"]:
            outcome.warnings.append(f"{descriptions['noText']} ads had no text in the dataset and none could be read from their page: kept with an empty description, retried by later scans")
        outcome.engine = {
            "name": "stapply", "windowHours": hours, "windowBasis": basis, "rowCap": max_rows, "rowCapHit": capped, "countries": len(countries),
            "remote": remote, **counts, "maxAgeDays": max_age.days, "datasetNewest": newest.astimezone(timezone.utc).isoformat() if newest else None,
            "descriptions": descriptions,
        }
        self.last_outcome = outcome
        logger.info("Stapply: %d queried, %d known, %d kept", len(rows), counts["knownInLedger"], len(kept))
        return kept

    @staticmethod
    def _canonical(row: dict) -> dict:
        pay = format_pay_range(row.get("salary_min"), row.get("salary_max"), str(row.get("salary_period") or "").lower(), row.get("salary_currency"))
        workplace = str(row.get("workplace_type") or "")
        job = build_canonical_job(
            provider="stapply", source=str(row.get("ats_type") or "stapply"), site=str(row.get("ats_type") or "stapply"),
            title=str(row.get("title") or "").strip(), company=str(row.get("company") or "").strip(), location=str(row.get("location") or "").strip(),
            job_url=str(row.get("url") or "").strip(),
            description=str(row.get("description") or "").strip(), salary=pay, employment_type=str(row.get("employment_type") or ""),
            is_remote=bool(row.get("is_remote")) or workplace in ("remote", "onsite_or_remote"),
            date_posted=str(row.get("posted_at") or ""), search_location=str(row.get("location") or ""),
        )
        if workplace:
            job["workMode"] = {"remote": "remote", "hybrid": "hybrid", "onsite": "onsite"}.get(workplace)
        return job

    def _fill_descriptions(self, kept: list[dict], settings: dict) -> dict:
        """One bounded attempt per ad without text: its own page, JSON-LD only. Returns the counts for the run record."""
        counts = {"cap": int(settings["stapplyMaxDescriptionFetches"]), "missing": 0, "attempted": 0, "fetched": 0, "noText": 0}
        missing = [job for job in kept if len((job.get("description") or "").strip()) < deferred_fetch.THIN]
        verdicts = {id(job): regional_gate.exclusion_before_fetch(job) for job in missing}  # regional rules: no page request for an ad they exclude
        excluded = {key for key, verdict in verdicts.items() if verdict}
        for job in missing:
            if id(job) in excluded:
                job["descriptionNotFetched"] = "regional_rule"  # left unread on purpose: the ledger counts no retry against it
        missing = [job for job in missing if id(job) not in excluded]
        counts["regionalNoFetch"] = len(excluded)
        counts["regionalInferred"] = sum(1 for key in excluded if regional_gate.is_inferred(verdicts[key]))
        counts["missing"] = len(missing)
        if not missing or counts["cap"] <= 0:
            counts["noText"] = len(missing)
            return counts
        fetch_page, read_ad = self.fetch_page, self.read_ad
        if fetch_page is None or read_ad is None:
            safe_fetch = _load_by_path("job_import/safe_fetch.py", "_stapply_safe_fetch")
            ad_reader = _load_by_path("job_import/ad_reader.py", "_stapply_ad_reader")
            fetch_page, read_ad = safe_fetch.fetch_page, ad_reader.read_ad
        pause = float(settings["stapplyDescriptionPauseSec"])
        for job in missing[: counts["cap"]]:
            if counts["attempted"] and pause:
                self.sleep(pause)
            counts["attempted"] += 1
            try:
                text = (read_ad(fetch_page(job["jobUrl"]).html)["fields"]["description"] or "").strip()
            except Exception:  # refused, unreachable, not HTML, a wall: this ad stays without text
                text = ""
            if text:
                job["description"] = text
                counts["fetched"] += 1
            else:
                counts["noText"] += 1
        counts["noText"] += max(0, len(missing) - counts["attempted"])
        return counts
