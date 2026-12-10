"""The aggregator sources of phase 5: one provider class per public feed (`aggregator_feeds.FEEDS`).

All are **opt-in and off** (`source_definitions.py`): they are in no group and run only after the owner switches one on in Settings > Sources, which the owner does after reading the
Source analytics row. One HTTP read (a few pages for some) per run. They are unclassified in `job_history.SOURCE_CLASS`: a feed lists the newest ads only, so an ad that is no
longer listed is never closed from it (the same rule as RemoteOK). Employer names a feed does not give are stored as "Unknown", which a mute never matches.
"""

from __future__ import annotations

import logging

import aggregator_feeds
from providers.base_provider import (
    JobProvider, ProviderOutcome, build_canonical_job, dropped_ad, failure_reason, filter_jobs, split_by_filter,
)

logger = logging.getLogger(__name__)


class FeedProvider(JobProvider):
    feed = ""

    def read(self) -> list[dict]:
        return aggregator_feeds.FEEDS[self.feed]()

    def fetch_jobs(self, search_terms: list[str], locations: list[str], remote_filters: list[str], country: str) -> list[dict]:
        try:
            postings = self.read()
        except Exception as exc:
            logger.warning("%s fetch failed: %s", self.feed, exc.__class__.__name__)
            self.last_outcome = ProviderOutcome(status="failed", error=failure_reason(exc))
            return []
        primary_term = search_terms[0] if search_terms else ""
        primary_loc = locations[0] if locations else ""
        all_jobs: list[dict] = []
        external: dict = {}
        dropped: list[dict] = []
        for posting in postings:
            job = build_canonical_job(
                provider=self.feed, source=self.feed, title=posting["title"], company=posting["company"], location=posting["location"], job_url=posting["url"],
                description=posting["description"], salary=posting["salary"], is_remote=posting["remote"], date_posted=posting["date"],
                search_term=primary_term, search_location=primary_loc, site=self.feed,
            )
            if job["title"] and job["jobUrl"]:
                all_jobs.append(job)
                external[job["jobId"]] = posting["id"]
            else:
                dropped.append(dropped_ad(job, "no_title" if not job["title"] else "no_url", posting["id"], counted=False))
        kept = filter_jobs(all_jobs, search_terms, locations, remote_filters, country)
        _, filtered_out = split_by_filter(all_jobs, search_terms, locations, remote_filters, country)
        dropped += [dropped_ad(job, reason, external.get(job["jobId"])) for job, reason in filtered_out]
        self.stage(kept, part="all", read=len(all_jobs), external_ids=external, dropped=dropped)
        self.last_outcome = ProviderOutcome(read=len(all_jobs), kept=len(kept))
        return kept


def _make(name: str) -> type:
    return type(f"{name.title()}Provider", (FeedProvider,), {"provider_name": name, "feed": name})


FEED_PROVIDERS = {name: _make(name) for name in aggregator_feeds.FEEDS}
