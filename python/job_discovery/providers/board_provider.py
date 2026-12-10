"""Providers for the six ATS platforms of phase 2 (Recruitee, Breezy, BambooHR, Pinpoint, Personio, Teamtailor).

Unlike Ashby, Greenhouse and Lever there is no curated `companies/*.json` for them: a board is read only because the owner watches its company (a pasted link, a
starter pack; `watchlist.board_slugs`). With no watched board on a platform the source is **skipped** ("no watched company is on <platform>"), never a failed or empty
read. They are `snapshot` sources in `job_history.SOURCE_CLASS`, like Ashby, Greenhouse and Lever (owner brief 2026-12-10, correction 4): each vendor's public list holds every open
posting of a board (no pagination: ApplyPack `delisted.ts` takes any answered listing as the whole board), so a board that answered with its list is `complete` and an ad it no
longer lists is a miss; two complete misses in a row close it (`job_history.MISSES_TO_CLOSE`). A board is NOT complete while some of its postings wait for their text (BambooHR's per-run
cap) or when the answer could not be split into postings: nothing closes from it then. A board that failed or answered with no ads is held, never a miss. Request shapes and quirks: `ats_boards.py`.
"""

from __future__ import annotations

import logging
import time

import requests

import ats_boards
import watchlist
from providers.base_provider import (
    JobProvider, ProviderOutcome, board_read, build_canonical_job, dropped_ad, failure_reason, filter_jobs, harvested_summary, parts_outcome, split_by_filter,
)

logger = logging.getLogger(__name__)

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
WAITING = "some postings wait for their text until a later run"
DETAIL_PAUSE_SEC = 0.25
MAX_DETAILS_PER_BOARD = 60  # BambooHR: one request per posting; a longer board is read over the next runs (ApplyPack `MAX_DETAILS_PER_FETCH`)


class BoardGone(LookupError):
    """The board's host answered with a redirect, which for BambooHR and Personio is how a dead slug looks. `failure_reason` reads the 404 in the text."""


class BoardProvider(JobProvider):
    platform = ""

    def __init__(self) -> None:
        self._notes: dict[str, list[str]] = {}

    # --- what a subclass may change -----------------------------------------------------------------------------------------------------------
    def boards(self) -> list[tuple[str, str]]:
        return watchlist.board_slugs(self.platform)

    def read_board(self, slug: str) -> tuple[list, dict[str, dict]]:
        """(raw postings, {posting id: extra}) of one board; raises when the board cannot be read (an empty list means the board is empty)."""
        url = ats_boards.LIST_URLS[self.platform][0].format(slug=slug)
        response = self._get(url)
        postings = ats_boards.postings_of(self.platform, response)
        if postings is None:
            raise ValueError("the answer is not this platform's posting list")
        return postings, {}

    # --- shared ---------------------------------------------------------------------------------------------------------------------------------
    def _get(self, url: str):
        no_redirect = self.platform in ats_boards.NO_REDIRECT
        response = requests.get(url, timeout=30, headers={"User-Agent": USER_AGENT}, allow_redirects=not no_redirect)
        if no_redirect and 300 <= response.status_code < 400:
            raise BoardGone("404 the dead slug redirects to the vendor's site")
        response.raise_for_status()
        return response

    def _skip(self, reason: str) -> list[dict]:
        self.last_outcome = ProviderOutcome(status="skipped", skip_reason=reason)
        return []

    def fetch_jobs(self, search_terms: list[str], locations: list[str], remote_filters: list[str], country: str) -> list[dict]:
        boards = self.boards()
        if not boards:
            return self._skip(f"no watched company is on {self.platform}")
        primary_term = search_terms[0] if search_terms else ""
        primary_loc = locations[0] if locations else ""
        all_jobs: list[dict] = []
        failures: dict[str, str] = {}
        empty: list[str] = []
        boards_read: list[dict] = []
        read_by_board: dict[str, int] = {}
        warnings: list[str] = []
        names = {slug: name for slug, name in boards}
        for slug in dict.fromkeys(slug for slug, _ in boards):
            try:
                postings, extras = self.read_board(slug)
            except ats_boards.DemoBoard:
                failures[slug] = "bad_answer (DemoBoard)"
                continue
            except Exception as exc:
                logger.warning("%s board %s failed: %s", self.platform, slug, exc.__class__.__name__)
                failures[slug] = failure_reason(exc)
                continue
            if not postings:
                empty.append(slug)
            board_jobs, external, dropped = [], {}, []
            for raw in postings:
                if self.platform == "bamboohr" and isinstance(raw, dict) and str(raw.get("id")) not in extras:
                    continue  # its text was not read this run (cap): it waits, it is not an ad without a text
                fields = ats_boards.normalize(self.platform, raw, slug, {"detail": extras.get(str(raw.get("id")) if isinstance(raw, dict) else "", {})})
                if fields is None:
                    dropped.append(dropped_ad({"title": raw.get("title") if isinstance(raw, dict) else None, "company": names.get(slug)}, "no_title", None, counted=False))
                    continue
                job = build_canonical_job(
                    provider=self.platform, source=slug, title=fields["title"], company=names.get(slug) or fields["company"] or slug, location=fields["location"],
                    job_url=fields["url"], description=fields["description"], salary=fields["salary"], is_remote=fields["is_remote"], date_posted=fields["date_posted"],
                    search_term=primary_term, search_location=primary_loc,
                )
                board_jobs.append(job)
                external[job["jobId"]] = fields["id"]
            waiting = len(postings) - len(board_jobs) - len(dropped)
            if waiting > 0:
                warnings.append(f"{self.platform} board {slug}: {waiting} postings wait for their text until a later run")
            all_jobs.extend(board_jobs)
            read_by_board[slug] = len(board_jobs)
            board_kept, board_dropped = split_by_filter(board_jobs, search_terms, locations, remote_filters, country)
            self.stage(board_kept, part=slug, read=len(board_jobs), external_ids=external,
                       dropped=dropped + [dropped_ad(job, reason, external.get(job["jobId"])) for job, reason in board_dropped])
            complete = waiting <= 0 and len(board_jobs) + len(dropped) == len(postings)  # every listed posting was read or counted as dropped
            boards_read.append(board_read(slug, read=len(board_jobs), postings=len(postings), complete=complete, reason=None if complete else (WAITING if waiting > 0 else "the listing could not be split into postings")))
        kept = filter_jobs(all_jobs, search_terms, locations, remote_filters, country)
        self.last_outcome = parts_outcome(read=len(all_jobs), kept=len(kept), total=len(read_by_board) + len(failures), failures=failures, empty=empty, boards_read=boards_read)
        self.last_outcome.warnings.extend(warnings)
        self.last_outcome.watched = harvested_summary({s for s, _ in boards}, failures, read_by_board, kept)
        return kept


class RecruiteeProvider(BoardProvider):
    provider_name = platform = "recruitee"


class BreezyProvider(BoardProvider):
    provider_name = platform = "breezy"


class PinpointProvider(BoardProvider):
    provider_name = platform = "pinpoint"


class PersonioProvider(BoardProvider):
    provider_name = platform = "personio"


class TeamtailorProvider(BoardProvider):
    provider_name = platform = "teamtailor"


class BamboohrProvider(BoardProvider):
    provider_name = platform = "bamboohr"

    def read_board(self, slug: str):
        postings, _ = super().read_board(slug)
        extras: dict[str, dict] = {}
        for row in postings[:MAX_DETAILS_PER_BOARD]:
            ident = str(row.get("id")) if isinstance(row, dict) else ""
            if not ident:
                continue
            try:
                detail = self._get(ats_boards.BAMBOO_DETAIL.format(slug=slug, id=ident)).json()
                extras[ident] = ((detail.get("result") or {}).get("jobOpening") or {}) if isinstance(detail, dict) else {}
            except Exception as exc:  # one posting's text failing leaves that posting waiting; the board itself answered
                logger.info("bamboohr %s posting %s: no text (%s)", slug, ident, exc.__class__.__name__)
            time.sleep(DETAIL_PAUSE_SEC)
        return postings, extras
