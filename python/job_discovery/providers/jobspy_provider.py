"""JobSpy provider — wraps existing jobspy_adapter + normalize_jobs.

Every search ends in exactly one state (search_split.py): complete, capped (the answer reached the results cap),
rate_limited (HTTP 429) or failed. Nothing but `complete` counts as a whole read. A rate-limited search is repeated once after
a pause; a capped one is cut into narrower searches (a region into countries, a term into more specific terms) until every
piece is below the cap, within the extra-search budget of the discovery config. The window of each search is the time since
it last completed plus the configured overlap (search_state.py), the configured default when there is none.
"""

from __future__ import annotations

import logging
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

import board_harvest
import deferred_fetch
import discovery_config
import jobdrop_adapter
import regional_gate
import run_log
import source_settings
import watchlist
import search_split
import search_state
import search_yield
from jobspy_adapter import fetch_jobs
from normalize_jobs import _safe_str, normalize_jobs
from providers.base_provider import JobProvider, ProviderOutcome, _geography, dropped_ad, parts_outcome
from providers.role_filter import assess_job, role_decision
from read_class import READ_INCOMPLETE

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
WATCH_LABEL = "watchlist"  # the location label of a watchlist search in its key, its record and the warnings
KEPT_WHOLE = "kept whole by the owner's setting"  # the detail of a capped search the config keeps from being cut
MAX_RECORDED_SEARCHES = 300  # the run record keeps this many search rows; the rest are counted, not listed


def _should_use_remote(remote_filters: list[str], location: str) -> bool:
    loc = (location or "").lower()
    if loc == "remote":
        return True
    filters = [f.lower() for f in remote_filters]
    return "remote" in filters and loc == "remote"


def _row_facts(df: pd.DataFrame) -> tuple[list[str | None], list[dict]]:
    """For the rows `normalize_jobs` keeps (those with a title), in its order: the id LinkedIn or the board gives each.
    And the rows it silently drops for having no title, as far as they can be told apart."""
    ids: list[str | None] = []
    untitled: list[dict] = []
    for _, row in df.iterrows():
        external = _safe_str(row.get("id")) or None
        if _safe_str(row.get("title")):
            ids.append(external)
        else:
            untitled.append({
                "company": _safe_str(row.get("company")), "location": _safe_str(row.get("location")),
                "jobUrl": _safe_str(row.get("job_url") or row.get("jobUrl")), "externalId": external,
            })
    return ids, untitled


@dataclass
class _Search:
    term: str
    location: str
    parent: int | None = None  # index in the records list
    done: frozenset = frozenset()  # the dimensions ("location", "term") this search's ancestors were already cut by
    window: int | None = None
    basis: str = "default"
    base_key: str = ""
    expected: float | None = None  # a narrower search: the kept ads it was expected to add when it was chosen (search_yield)
    picked: str | None = None  # ... and why it was chosen: coverage, yield, new place or re-check
    basis_of_estimate: str | None = None  # ... and what the place's history was counted in: new, kept, mixed or none
    company_ids: tuple = ()  # a watchlist search: LinkedIn ads of these companies only (no location, the regional rules classify the place)


@dataclass
class _Record:
    index: int
    search: _Search
    state: str = search_split.COMPLETE
    rows: int = 0
    kept: int = 0
    started: str = ""
    retried: bool = False
    round_count: bool = False
    split_by: str | None = None
    children: list[int] = field(default_factory=list)
    skipped_children: int = 0  # children the extra-search budget did not allow
    detail: str | None = None
    not_read: int = 0  # ads the deferred fetch could not read (cap or 429 stop): not returned, so the search is not complete


def _resolved(records: list[_Record], index: int) -> bool:
    """A search covered what its window holds: it was complete, or it was capped and every piece it was cut into was covered."""
    record = records[index]
    if record.state == search_split.COMPLETE:
        return record.not_read == 0
    if record.state == search_split.CAPPED and record.children and not record.skipped_children:
        return all(_resolved(records, child) for child in record.children)
    return False


class JobSpyProvider(JobProvider):
    provider_name = "jobspy"

    def __init__(self) -> None:
        self._last_raw_df: pd.DataFrame = pd.DataFrame()
        self.sleep = time.sleep  # a test replaces these two
        self.clock = lambda: datetime.now(timezone.utc)
        self.root = ROOT
        # {base search key: start moment} of the base searches that were covered; run_discovery records them after the import.
        self.completed_searches: dict[str, str] = {}
        self._fetch_fn = None  # the engine's search function for this run; None = the module's `fetch_jobs` (JobSpy)
        self.engine_info: dict = {}
        self.regional_skipped = 0  # ads of this run the regional rules kept from a description request
        self.regional_inferred = 0  # of those, the ones excluded on an inferred mode (a US city, no remote mark)
        self.fetch_mode = source_settings.DEFAULT_FETCH_MODE

    def _owner_settings(self) -> dict | None:
        """data/config/sources.json as the owner saved it; None when it cannot be read (every site and the default fetch mode then apply)."""
        try:
            return source_settings.read()
        except source_settings.SourcesError as exc:
            logger.warning("Source settings unreadable (%s); every site is on and the default fetch mode is used", exc)
            return None

    def _choose_engine(self, settings: dict) -> tuple[str, str | None]:
        """("jobdrop" | "jobspy", a warning or None). JobDrop is the default; when its environment is not there the run falls back to
        JobSpy and says so, instead of failing every search."""
        wanted = settings.get("linkedinEngine", "jobspy")
        if wanted == "jobdrop" and not jobdrop_adapter.available():
            return "jobspy", "LinkedIn engine JobDrop is selected but its environment was not found (.venv-jobdrop); JobSpy was used for this run"
        return wanted, None

    def fetch_jobs(
        self,
        search_terms: list[str],
        locations: list[str],
        remote_filters: list[str],
        country: str,
    ) -> list[dict]:
        settings, problems = discovery_config.load()
        for problem in problems:
            logger.warning("%s", problem)
        state = search_state.load(self.root)
        cap = int(settings["resultsPerSearch"])
        pause = float(settings["pauseBetweenSearchesSec"])
        extra_budget = int(settings["maxExtraSearchesPerRun"])
        extra_used = 0

        read_count = 0
        relevant: list[dict] = []
        frames: list[pd.DataFrame] = []
        failures: dict[str, str] = {}
        site_warnings: list[str] = []
        records: list[_Record] = []
        direct_urls: list[str] = []
        self.completed_searches = {}
        self.regional_skipped = 0
        self.regional_inferred = 0

        owner = self._owner_settings()
        sites = source_settings.enabled_sites(owner)
        mode = source_settings.description_fetch(owner)
        if not sites:
            self.last_outcome = ProviderOutcome(status="skipped", skip_reason="every search site is switched off in Settings > Sources")
            return []
        engine, engine_warning = self._choose_engine(settings)
        # The owner's fetch mode (Settings > Sources) decides what the deferred fetch does; `deferDescriptions: false` in the discovery config stays the
        # rollback to descriptions in the search itself (every ad read, as before JobDrop), and then the mode has nothing to decide.
        deferred = engine == "jobdrop" and bool(settings.get("deferDescriptions"))
        self.fetch_mode = mode if deferred else "search"
        stored, stored_warning = deferred_fetch.StoredText.load(self.root) if deferred else (deferred_fetch.StoredText(), None)
        fetcher = deferred_fetch.DetailFetcher(settings, jobdrop_adapter.fetch_descriptions) if deferred else None
        restrict = len(sites) < len(source_settings.DISCOVERY_SITES)  # a switch is off: pass the allowed sites on; with none off the call is unchanged
        if engine == "jobdrop":
            extra = {"allowed_sites": sites} if restrict else {}
            self._fetch_fn = lambda *a, **kw: jobdrop_adapter.fetch_jobs(*a, descriptions=not deferred, **extra, **kw)
        elif restrict:
            import jobspy_adapter
            self._fetch_fn = lambda term, location, remote=False, country="", **kw: fetch_jobs(
                term, location, remote=remote, country=country, sites=[s for s in jobspy_adapter._sites_for_country(country) if s in sites], **kw)
        else:
            self._fetch_fn = None
        http = {"httpAttempts": 0, "absorbed429": 0, "final429": 0}
        title_miss_no_text = 0
        site_warnings.extend(w for w in (engine_warning, stored_warning) if w)

        # The profile's places, then the search-only places of the discovery config (`linkedinExtraLocations`, e.g. the country "Serbia" beside the city
        # searches) that the profile does not already name. They only widen what is searched: the regional rules and every later step treat the ads as any other.
        have = {search_split._fold(place) for place in locations}
        searched = [*locations, *[place for place in settings.get("linkedinExtraLocations") or [] if search_split._fold(place) not in have]]
        queue: deque[_Search] = deque(_Search(term, location) for term in search_terms for location in searched if term in search_split.terms_for(location, search_terms, settings))
        skipped_by_place = len(search_terms) * len(searched) - len(queue)
        # Watched companies (owner brief 2026-12-02): one extra LinkedIn search per term, filtered on the verified company ids of the watchlist. Their ads go
        # through the same filters, regional rules and scoring as any other.
        watch_ids = tuple(watchlist.linkedin_ids()) if "linkedin" in sites else ()
        if watch_ids:
            queue.extend(_Search(term, WATCH_LABEL, company_ids=watch_ids) for term in search_terms)
        base_total = len(queue)
        ran_any = False
        # The narrower searches of the capped ones wait here until every base search has run, then the extra-search budget is spent on the pieces that earlier
        # runs say keep the most ads (search_yield: yield per place, a share kept for places never tried or low yield, less for a second piece in one place).
        groups: list[dict] = []
        group_count = 0
        ranker = None
        returned: set[str] = set()  # ids the searches of this run have returned so far

        while queue or groups:
            if queue:
                search = queue.popleft()
            else:
                if extra_used >= extra_budget:
                    for group in groups:  # the budget is spent: what is left of every split is not run
                        records[group["parent"]].skipped_children += len(group["pieces"])
                    break
                if ranker is None:
                    ranker = search_yield.Ranker(
                        search_yield.observations(self._past_runs()), budget=extra_budget, coverage_slots=settings["extraSearchCoverageSlots"],
                        recheck_slots=settings["extraSearchRecheckSlots"], low_yield_kept=settings["extraSearchLowYieldKept"],
                        repeat_decay=settings["extraSearchRepeatDecay"],
                    )
                candidates = [
                    search_yield.Candidate(piece.term, piece.location, g["depth"], g["served"], g["order"], (g, piece))
                    for g in groups for piece in g["pieces"]
                ]
                chosen, why, expected = ranker.choose(candidates)
                group, search = chosen.ref
                group["pieces"].remove(search)
                search.picked, search.expected, search.basis_of_estimate = why, round(expected, 2), ranker.basis(search.location)
                group["served"] += 1
                if not group["pieces"]:
                    groups.remove(group)
            is_extra = search.parent is not None
            parent = records[search.parent] if is_extra else None
            if is_extra:
                extra_used += 1
            if ran_any and pause > 0:
                self.sleep(pause)
            ran_any = True

            if not is_extra:
                search.base_key = search_state.search_key(search.term, search.location)
                search.window, search.basis = search_state.window_hours(state, self.provider_name, search.base_key, self.clock(), settings)
            record = _Record(index=len(records), search=search, started=self.clock().isoformat())
            records.append(record)
            if is_extra:
                parent.children.append(record.index)

            remote = _should_use_remote(remote_filters, search.location)
            part = f"{search.term} @ {search.location}"
            logger.info("JobSpy: fetching %r @ %r (remote=%s, country=%s, window=%sh)", search.term, search.location, remote, country, search.window)

            df, error = self._search(search, remote, country, cap)
            if error:
                record.state, record.detail = search_split.FAILED, "the search raised"
                failures[part] = error
                continue
            sites_failed = list((getattr(df, "attrs", None) or {}).get("sitesFailed") or [])
            record.retried = bool((getattr(df, "attrs", None) or {}).get("retried"))
            rate_limited = bool((getattr(df, "attrs", None) or {}).get("rateLimited"))
            record.rows = 0 if df is None else len(df)
            every_site_failed = bool(sites_failed) and record.rows == 0
            record.state, record.round_count = search_split.classify(
                record.rows, rate_limited=rate_limited, every_site_failed=every_site_failed, cap=cap
            )
            if every_site_failed:
                # Every site that could answer raised (429, block, timeout): an empty frame here is not "0 ads".
                failures[part] = f"{', '.join(sites_failed)} could not be read"
                continue
            if sites_failed:
                site_warnings.append(f"{part}: {', '.join(sites_failed)} could not be read; ads from the other sites were kept")

            normalized: list[dict] = []
            external: list[str | None] = []
            dropped: list[dict] = []
            for key in http:
                http[key] += int(((getattr(df, "attrs", None) or {}).get("httpStats") or {}).get(key) or 0)
            if df is not None and not df.empty:
                frames.append(df)
                if "job_url_direct" in df.columns:
                    direct_urls += [u for u in df["job_url_direct"].tolist() if isinstance(u, str)]
                normalized = normalize_jobs(df, search.term, search.location)
                external, untitled = _row_facts(df)
                if len(external) != len(normalized):
                    external = [None] * len(normalized)  # never guess which id belongs to which ad
                # Rows with no title never counted as read: dropped before the count, so `counted` is False.
                dropped += [dropped_ad(row, "no_title", row["externalId"], counted=False) for row in untitled]
            # LinkedIn ranks its free-text search loosely, so a query for "Product Lead" also returns sales
            # engineers and SAP consultants. The same title filter the other providers use is applied here,
            # one search at a time, and the search is staged before the next one starts: this source takes
            # the better part of half an hour, and a stop keeps every search that had finished.
            if deferred:
                found, record.not_read, missed = self._deferred_filter(normalized, external, dropped, search_terms, stored, fetcher, direct_urls, self.fetch_mode)
                title_miss_no_text += missed
            else:
                found = []
                for job, ext in zip(normalized, external or [None] * len(normalized)):
                    # A title miss goes to the free-text check on the ad's own text (package 3); an empty text never drops it.
                    reason = assess_job(job, "", tuple(search_terms or ()))
                    if reason is None:
                        found.append(job)
                    else:
                        dropped.append(dropped_ad(job, reason, ext))
            record.kept = len(found)
            # The count the history holds, as far as it can be told before the import: not in the ledger and not returned earlier in this run.
            judged = [stored.is_new(job) for job in found]
            new_here = None if None in judged else len({job["jobId"] for job, new in zip(found, judged) if new} - returned)
            returned.update(job["jobId"] for job in found)
            if is_extra and ranker is not None and record.state in (search_split.COMPLETE, search_split.CAPPED):
                ranker.learn(search.term, search.location, record.kept if new_here is None else new_here, record.started)
            read_here = len(normalized) - record.not_read
            read_count += read_here
            relevant.extend(found)
            staged_ids = {job["jobId"] for job in found}
            self.stage(
                found, part=part, read=read_here,
                external_ids={job["jobId"]: ext for job, ext in zip(normalized, external) if ext and job["jobId"] in staged_ids},
                dropped=dropped,
            )

            if record.state == search_split.CAPPED:
                by, children = self._cut(search, settings)
                record.split_by = by
                if not children:
                    record.detail = KEPT_WHOLE if search_split.kept_whole(search.location, settings) else "no narrower search is configured for it"
                if children:
                    # Each group starts at its own point of the configured list (a fixed spread, golden ratio), so the terms do not all spend
                    # their pieces on the first countries of the list.
                    start = int(group_count * 0.6180339887 * len(children)) % len(children)
                    pieces = deque(_Search(
                        child[0], child[1], parent=record.index, done=search.done | {by}, window=search.window, basis=search.basis,
                    ) for child in children[start:] + children[:start])
                    groups.append({"parent": record.index, "pieces": pieces, "depth": len(search.done) + 1, "served": 0, "order": group_count})
                    group_count += 1

        self._last_raw_df = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()
        if direct_urls:
            try:
                board_harvest.record_candidates(self.root, direct_urls)
            except OSError as exc:  # a candidate note is never worth a failed run
                logger.warning("Board candidates not saved: %s", exc)

        logger.info(
            "JobSpy: %d ads fetched, %d kept after title filtering",
            read_count, len(relevant),
        )
        base_indexes = [record.index for record in records if record.search.parent is None]
        unresolved = [i for i in base_indexes if not _resolved(records, i)]
        for i in base_indexes:
            if _resolved(records, i):
                self.completed_searches[records[i].search.base_key] = records[i].started
        base_failures = {part: error for part, error in failures.items() if part in {f"{records[i].search.term} @ {records[i].search.location}" for i in base_indexes}}
        outcome = parts_outcome(
            read=read_count,
            kept=len(relevant),
            total=base_total,
            failures=base_failures,
            named=False,  # searches, not boards
        )
        for part, error in failures.items():
            if part not in base_failures:  # a narrower search that could not be read: the parent stays unresolved, the run says so
                outcome.warnings.append(f"narrower search {part}: {error}")
        outcome.warnings.extend(site_warnings)
        outcome.warnings.extend(_state_warnings(records, unresolved, extra_used, extra_budget))
        cap_splits = _cap_splits(records)
        if cap_splits["noSplit"]:
            outcome.warnings.append(f"{cap_splits['noSplitCount']} capped searches got no narrower search because the extra-search budget ({extra_budget}) ran out")
        if unresolved and outcome.status == "ok":
            outcome.status = "partial"
            outcome.read_class = READ_INCOMPLETE
        outcome.searches = _rows(records)
        outcome.engine = _engine_summary(engine, deferred, http, fetcher, title_miss_no_text, records, self.regional_skipped, self.fetch_mode, self.regional_inferred)
        outcome.engine["watchedCompanyIds"] = len(watch_ids)
        outcome.engine["searchesSkippedByPlace"] = skipped_by_place
        outcome.engine["capSplits"] = cap_splits
        if deferred:
            outcome.warnings.extend(_deferred_warnings(fetcher, records))
        self.engine_info = outcome.engine
        self.last_outcome = outcome
        return relevant

    def _search(self, search: _Search, remote: bool, country: str, cap: int):
        """One request, repeated once after the configured pause when JobSpy reported an HTTP 429. (frame, None), or (None, error)."""
        retry_pause = float(discovery_config.load()[0]["rateLimitRetryPauseSec"])
        fetch = self._fetch_fn or fetch_jobs
        where = "" if search.company_ids else search.location  # a watchlist search names companies, not a place
        extra = {"company_ids": list(search.company_ids)} if search.company_ids else {}
        try:
            df = fetch(search.term, where, remote=remote, country=country, hours_old=search.window, results_wanted=cap, **extra)
            if bool((getattr(df, "attrs", None) or {}).get("rateLimited")):
                logger.warning("JobSpy: HTTP 429 for %r @ %r; one retry after %ss", search.term, search.location, retry_pause)
                self.sleep(retry_pause)
                again = fetch(search.term, where, remote=remote, country=country, hours_old=search.window, results_wanted=cap, **extra)
                again.attrs["retried"] = True
                # Keep the answer that read more; the state follows the retry's own 429 flag only when the retry is the one kept.
                if not bool(again.attrs.get("rateLimited")) or len(again) >= len(df):
                    return again, None
                df.attrs["retried"] = True
            return df, None
        except Exception as exc:
            logger.warning("JobSpy fetch failed for %r @ %r: %s", search.term, search.location, exc)
            return None, str(exc)

    def _deferred_filter(self, normalized, external, dropped, terms, stored, fetcher, direct_urls, mode=source_settings.DEFAULT_FETCH_MODE):
        """The two-phase filter of one search (deferred_fetch.py). Returns (kept ads, ads not read, title misses dropped for lack of text).
        `dropped` is appended to. An ad that is not LinkedIn's, has no LinkedIn id, or is already in the ledger with text goes the old way."""
        terms = tuple(terms or ())
        found: list[dict] = []
        pending: list[tuple[dict, str]] = []
        title_miss = 0

        def judge(job: dict, ext) -> None:
            reason = assess_job(job, "", terms)
            if reason is None:
                found.append(job)
            else:
                dropped.append(dropped_ad(job, reason, ext))

        for job, ext in zip(normalized, external or [None] * len(normalized)):
            stored_text = stored.text(job["jobId"])
            if stored_text:
                job["description"] = stored_text  # the ledger's own text: the filter reads what it read before, and the ledger keeps it
                job["isRemote"] = bool(job.get("isRemote")) or stored.remote(job["jobId"], job)  # and the flag that came with that text (or a same-place copy's)
                judge(job, ext)
            elif job.get("site") != "linkedin" or not (ext or "").startswith("li-") or stored.gave_up(job["jobId"]):
                judge(job, ext)
            else:
                reason = role_decision(job["title"], "", terms, None)[0].reason  # the title alone: no text to check yet
                if reason is None:
                    excluded = regional_gate.exclusion_before_fetch(job)
                    if excluded:
                        # The board's own fields exclude it (regional rules): no description request. It is kept without text, as read, and
                        # scoring shows it as Blocked with the rule's reason.
                        job["descriptionNotFetched"] = "regional_rule"
                        found.append(job)
                        self.regional_skipped += 1
                        self.regional_inferred += regional_gate.is_inferred(excluded)
                    elif mode == "title_only":
                        job["descriptionNotFetched"] = "title_only"  # the owner's choice: saved without text, no retry is counted against it
                        found.append(job)
                    else:
                        pending.append((job, ext))
                elif mode == "all" and reason == "title_not_matched":
                    pending.append((job, ext))  # "all": its text is read too, and the free-text role check decides (judge below)
                else:
                    dropped.append(dropped_ad(job, reason, ext))
                    title_miss += reason == "title_not_matched"
        answered, not_attempted = fetcher.fetch([{"id": ext, "title": job["title"], "location": job["location"]} for job, ext in pending])
        left = set(not_attempted)
        not_read = 0
        for job, ext in pending:
            if ext in left:
                not_read += 1
                continue
            result = answered.get(ext)
            if result:
                job["description"] = result["description"]
                if result.get("isRemote"):
                    job["isRemote"] = True
                if isinstance(result.get("jobUrlDirect"), str):
                    direct_urls.append(result["jobUrlDirect"])
            judge(job, ext)
        return found, not_read, title_miss

    @staticmethod
    def _past_runs() -> list[dict]:
        """The earlier runs' records (the history the extra searches are ranked by); unreadable history means none, never a failed run."""
        try:
            return run_log.records()
        except OSError as exc:
            logger.warning("Run history not read for the extra-search ranking: %s", exc)
            return []

    @staticmethod
    def _cut(search: _Search, settings: dict) -> tuple[str | None, list[tuple[str, str]]]:
        """The narrower searches for a capped one: its location first, then its term, never the same dimension twice."""
        if search.company_ids:
            return None, []  # a watchlist search is not cut: it has no location, and its terms are the owner's
        if search_split.kept_whole(search.location, settings):
            return None, []  # the owner keeps this location whole (`noSplitLocations`): no place and no term cut spends the extra-search budget on it
        if "location" not in search.done:
            places = search_split.location_children(search.location, settings, _geography_path())
            if places:
                return "location", [(search.term, place) for place in places]
        if "term" not in search.done:
            terms = search_split.term_children(search.term, settings)
            if terms:
                return "term", [(term, search.location) for term in terms]
        return None, []

    @property
    def last_raw_df(self) -> pd.DataFrame:
        return self._last_raw_df


def _geography_path() -> Path:
    return Path(_geography.GEOGRAPHY_PATH)


def _cap_splits(records: list[_Record]) -> dict:
    """Which capped searches were split (at least one narrower search ran) and which got none because the extra-search budget ran out."""
    split, none = [], []
    for record in records:
        if not record.split_by or not (record.children or record.skipped_children):
            continue
        label = {"term": record.search.term[:80], "location": record.search.location[:80]}
        if record.children:
            split.append({**label, "ran": len(record.children), "of": len(record.children) + record.skipped_children})
        else:
            none.append(label)
    return {"split": split[:MAX_RECORDED_SEARCHES], "noSplit": none[:MAX_RECORDED_SEARCHES], "splitCount": len(split), "noSplitCount": len(none)}


def _state_warnings(records: list[_Record], unresolved: list[int], extra_used: int, extra_budget: int) -> list[str]:
    """One line per kind of trouble, so the Activity issue list stays short; the per-search rows say which."""
    out: list[str] = []
    count = lambda state: sum(1 for r in records if r.state == state)  # noqa: E731
    if count(search_split.RATE_LIMITED):
        out.append(f"{count(search_split.RATE_LIMITED)} searches were rate limited (HTTP 429), one retry included: what they read is kept, they are not counted as complete")
    capped_open = [i for i in unresolved if records[i].state == search_split.CAPPED]
    # A capped search is open for one of three reasons, and each is said as what it is: the budget ran out before its pieces, it is kept whole
    # on purpose (`noSplitLocations`), or nothing narrower is configured for it.
    no_budget = [i for i in capped_open if records[i].skipped_children]
    kept_whole = [i for i in capped_open if not records[i].skipped_children and records[i].detail == KEPT_WHOLE]
    no_cut = [i for i in capped_open if not records[i].skipped_children and records[i].detail != KEPT_WHOLE]
    if no_budget:
        out.append(f"{len(no_budget)} searches hit the results cap and were not fully covered: the extra-search budget ({extra_budget}) ran out")
    if kept_whole:
        out.append(f"{len(kept_whole)} searches hit the results cap and were kept whole on purpose (no narrower search for their place)")
    if no_cut:
        out.append(f"{len(no_cut)} searches hit the results cap and were not fully covered: no narrower search is configured for them")
    if extra_used:
        out.append(f"{extra_used} narrower searches ran because a search hit the results cap")
    return out


def _engine_summary(engine: str, deferred: bool, http: dict, fetcher, title_miss_no_text: int, records: list, regional_skipped: int = 0, mode: str = "", regional_inferred: int = 0) -> dict:
    """The run record's account of the LinkedIn engine: which one, how many real HTTP requests it made, how many 429s its retry adapter
    absorbed and how many ended a request, and the deferred description fetch in numbers."""
    summary: dict = {"name": engine, "deferred": deferred, "searchHttpAttempts": http["httpAttempts"], "searchAbsorbed429": http["absorbed429"],
                     "searchFinal429": http["final429"]}
    if fetcher is not None:
        c = fetcher.counts
        summary["descriptions"] = {
            "cap": fetcher.cap, "attempted": c["attempted"], "fetched": c["fetched"], "noText": c["noText"],
            "notAttemptedCap": c["notAttemptedCap"], "notAttemptedStop": c["notAttemptedStop"], "stopped": fetcher.stopped or "",
            "httpAttempts": c["httpAttempts"], "absorbed429": c["absorbed429"], "final429": c["final429"],
            "mode": mode, "titleMissNoText": title_miss_no_text, "regionalNoFetch": regional_skipped, "regionalInferred": regional_inferred, "searchesNotComplete": sum(1 for r in records if r.not_read),
        }
    return summary


def _deferred_warnings(fetcher, records: list) -> list[str]:
    out: list[str] = []
    c = fetcher.counts
    if c["notAttemptedCap"]:
        out.append(f"{c['notAttemptedCap']} ads passed the title filter but the description cap ({fetcher.cap} requests per run) was reached: they were not saved and their searches are not complete, so the next run reaches back for them")
    if c["notAttemptedStop"]:
        why = "LinkedIn answered 429 to the description requests" if fetcher.stopped == "429" else "the JobDrop worker could not run"
        out.append(f"{c['notAttemptedStop']} ads passed the title filter but {why}: they were not saved and their searches are not complete, so the next run reaches back for them")
    if c["noText"]:
        out.append(f"{c['noText']} description requests gave no text: those ads were kept with an empty description and are retried by later scans")
    return out


def _rows(records: list[_Record]) -> list[dict]:
    """The run record's view of each search: fixed codes and counts, no ad text."""
    rows = []
    for record in records[:MAX_RECORDED_SEARCHES]:
        search = record.search
        row = {
            "term": search.term[:80], "location": search.location[:80], "kind": "split" if search.parent is not None else "base",
            "parent": search.parent, "state": record.state, "read": record.rows, "kept": record.kept,
            "windowHours": search.window, "windowBasis": search.basis, "retried": record.retried, "roundCount": record.round_count,
            "startedAt": record.started,
        }
        if search.company_ids:
            row["watchlist"] = len(search.company_ids)
        if search.picked:
            row["picked"] = search.picked
            row["expected"] = search.expected
            row["expectedFrom"] = search.basis_of_estimate
        if record.split_by:
            row["splitBy"] = record.split_by
            row["pieces"] = len(record.children)
            row["piecesSkipped"] = record.skipped_children
        if record.detail:
            row["detail"] = record.detail
        rows.append(row)
    return rows
