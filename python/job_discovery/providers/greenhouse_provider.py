"""Greenhouse public job board API provider."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path

import requests

import board_harvest
import watchlist
from providers.base_provider import JobProvider, failure_reason, board_read, build_canonical_job, dropped_ad, filter_jobs, harvested_summary, parts_outcome, split_by_filter

logger = logging.getLogger(__name__)

CONFIG_PATH = Path(__file__).resolve().parents[3] / "companies" / "greenhouse.json"
API_URL = "https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true"


def board_completeness(postings: int, reported_total) -> tuple[bool, str | None]:
    """A board's read is complete only if the total Greenhouse reports (`meta.total`) is the number of postings read (S5b)."""
    if isinstance(reported_total, bool) or not isinstance(reported_total, int):
        return False, "the answer reports no total"
    if reported_total != postings:
        return False, f"the answer reports {reported_total} postings and {postings} were read"
    return True, None


class GreenhouseProvider(JobProvider):
    provider_name = "greenhouse"

    def __init__(self) -> None:
        self._reported_totals: dict = {}
        self._harvested: set[str] = set()  # the boards of the harvest file in this run (board_harvest.py)
        self._watched: set[str] = set()  # the verified boards of the watched companies in this run (watchlist.py)

    def _load_boards(self) -> list[dict]:
        curated = json.loads(CONFIG_PATH.read_text(encoding="utf-8")) if CONFIG_PATH.exists() else []
        names = [entry.get("board") for entry in curated if isinstance(entry, dict) and entry.get("board")]
        merged, self._harvested = board_harvest.merge_boards(names, board_harvest.harvested_slugs("greenhouse"))
        watched = dict(watchlist.board_slugs("greenhouse"))
        _, self._watched = board_harvest.merge_boards(merged, list(watched))
        return (list(curated) + [{"company": slug, "board": slug} for slug in sorted(self._harvested)]
                + [{"company": next(n for s, n in watched.items() if s.lower() == slug.lower()), "board": slug} for slug in sorted(self._watched)])

    def _fetch_board(self, board: str) -> list[dict]:
        """The board's postings; raises when it cannot be read, since an empty list means the board is empty."""
        resp = requests.get(API_URL.format(board=board), timeout=30)
        resp.raise_for_status()
        data = resp.json()
        jobs = data.get("jobs") if isinstance(data, dict) else None
        if not isinstance(jobs, list):
            raise ValueError("the answer has no jobs list")
        self._reported_totals[board] = (data.get("meta") or {}).get("total") if isinstance(data.get("meta"), dict) else None
        return jobs

    def _normalize_posting(
        self,
        posting: dict,
        company: str,
        board: str,
        search_term: str,
        search_location: str,
    ) -> dict:
        location_parts = []
        loc_obj = posting.get("location") or {}
        if isinstance(loc_obj, dict):
            location_parts.append(loc_obj.get("name") or "")
        elif isinstance(loc_obj, str):
            location_parts.append(loc_obj)
        for office in posting.get("offices") or []:
            if isinstance(office, dict) and office.get("name"):
                location_parts.append(office["name"])
        location = ", ".join(p for p in location_parts if p) or "Unspecified"

        is_remote = bool(re.search(r"\bremote\b", location, re.I))
        absolute_url = posting.get("absolute_url") or posting.get("internal_job_id") or ""
        if absolute_url and not str(absolute_url).startswith("http"):
            absolute_url = f"https://boards.greenhouse.io/{board}/jobs/{posting.get('id', '')}"

        updated = posting.get("updated_at") or posting.get("first_published") or ""

        job = build_canonical_job(
            provider="greenhouse",
            source=board,
            title=posting.get("title") or "",
            company=company,
            location=location,
            job_url=str(absolute_url) if absolute_url else "",
            description=posting.get("content") or "",
            is_remote=is_remote,
            date_posted=str(updated) if updated else "",
            search_term=search_term,
            search_location=search_location,
        )
        # The board's own requisition number: one position posted in several cities shares it (`same_posting.requisition_key`). Absent stays absent.
        requisition = str(posting.get("requisition_id") or "").strip()
        if requisition:
            job["requisitionId"] = requisition
        return job

    def fetch_jobs(
        self,
        search_terms: list[str],
        locations: list[str],
        remote_filters: list[str],
        country: str,
    ) -> list[dict]:
        boards = self._load_boards()
        all_jobs: list[dict] = []
        primary_term = search_terms[0] if search_terms else ""
        primary_loc = locations[0] if locations else ""
        failures: dict[str, str] = {}
        empty: list[str] = []
        boards_read: list[dict] = []
        read_by_board: dict[str, int] = {}

        for entry in boards:
            company = entry.get("company") or entry.get("board") or ""
            board = entry.get("board") or ""
            if not board:
                continue
            try:
                postings = self._fetch_board(board)
            except Exception as exc:
                logger.warning("Greenhouse board %s failed: %s", board, exc)
                failures[board] = failure_reason(exc)
                continue
            if not postings:
                empty.append(board)
            board_jobs, external, dropped = [], {}, []
            for posting in postings:
                job = self._normalize_posting(posting, company, board, primary_term, primary_loc)
                if job["title"]:
                    board_jobs.append(job)
                    external[job["jobId"]] = posting.get("id")
                else:  # never counted as read
                    dropped.append(dropped_ad(job, "no_title", posting.get("id"), counted=False))
            all_jobs.extend(board_jobs)
            read_by_board[board] = len(board_jobs)
            # The board is staged as soon as it is read (filtered the way the whole list is below), so a stop keeps it.
            board_kept, board_dropped = split_by_filter(board_jobs, search_terms, locations, remote_filters, country)
            self.stage(
                board_kept, part=board, read=len(board_jobs), external_ids=external,
                dropped=dropped + [dropped_ad(job, reason, external.get(job["jobId"])) for job, reason in board_dropped],
            )
            reported = self._reported_totals.get(board)
            complete, why = board_completeness(len(postings), reported)
            boards_read.append(board_read(board, read=len(board_jobs), postings=len(postings), complete=complete, reason=why, reportedTotal=reported))

        kept = filter_jobs(all_jobs, search_terms, locations, remote_filters, country)
        self.last_outcome = parts_outcome(
            read=len(all_jobs), kept=len(kept), total=len(boards), failures=failures, empty=empty, boards_read=boards_read
        )
        self.last_outcome.harvested = harvested_summary(self._harvested, failures, read_by_board, kept)
        self.last_outcome.watched = harvested_summary(self._watched, failures, read_by_board, kept)
        return kept
