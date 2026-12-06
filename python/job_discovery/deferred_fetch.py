"""The deferred description fetch of the LinkedIn source (owner decision 2026-12-02; measured in DECISIONS 2026-11-27, package 14).

A search runs without descriptions. Each ad then goes through the title filter, and a detail request is made only for an ad that

  * passed the title filter on its title alone (a title miss needs the ad text for the free-text check, so a title miss with no stored
    text is dropped as `title_not_matched`: 40 of about 5,100 ledger ads were ever kept by that check), and
  * has no stored text yet (the ledger holds a description of 200 characters or more for it), and
  * has not used up its description retries (`descriptionGaveUp`).

An ad the ledger already holds with text goes through the filter on that stored text, exactly as before, and keeps it. Requests are
capped per run (`maxDescriptionFetchesPerRun` of the discovery config) and stop after `descriptionStopAfter429` answers of 429. An ad
the cap or the stop kept from being read is NOT returned: its search is then not complete, so its window is not moved forward and the
next run reaches back for it. An ad whose request was made and gave no text is returned with an empty description, as a throttled
JobSpy detail always was; the ledger's retry rule (`descriptionRetries`) counts it.
"""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path

import dedupe_jobs

logger = logging.getLogger(__name__)

_HISTORY_FILE = Path(__file__).resolve().parents[1] / "job_scoring" / "job_history.py"
_spec = importlib.util.spec_from_file_location("_deferred_job_history", _HISTORY_FILE)
_history = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_history)

THIN = _history.THIN_DESCRIPTION_CHARS


def _copy_keys(job: dict) -> set[str]:
    """What makes two ads copies of one posting in one place (`same_posting.keys`: the posting key and the exact address, each with the normalised location)."""
    place = dedupe_jobs._norm(job.get("location"))
    keys = {dedupe_jobs.posting_key(job)}
    if (job.get("jobUrl") or "").strip():
        keys.add(dedupe_jobs._exact_key(job))
    return {f"{key}|loc:{place}" for key in keys if key}


class StoredText:
    """What the ledger already holds, read only: the ad text per job id and the ads whose retries are used up."""

    def __init__(self, jobs: dict | None = None) -> None:
        self._jobs = jobs or {}
        self._cross: set[str] | None = None
        self._remote_keys: set[str] | None = None

    @classmethod
    def load(cls, root: Path) -> tuple["StoredText", str | None]:
        path = root / "data" / "jobs" / _history.LEDGER_FILE
        if not path.exists():
            return cls(), None
        try:
            jobs = _history.load(path, read_only=True).get("jobs") or {}
        except Exception as exc:  # a ledger that cannot be read is no stored text: every passing ad is fetched, within the cap
            return cls(), f"the ledger could not be read for stored descriptions ({type(exc).__name__}); every ad that passes the title filter is fetched"
        return cls(jobs), None

    def text(self, job_id: str) -> str:
        description = (((self._jobs.get(job_id) or {}).get("job") or {}).get("description") or "").strip()
        return description if len(description) >= THIN else ""

    def remote(self, job_id: str, job: dict | None = None) -> bool:
        """The stored remote flag. It was read from the ad's text when the text was fetched; a search without descriptions cannot see it.

        Flags already lost in the ledger are repaired for the runs from now on, and nothing stored is rewritten (owner brief 2026-12-06): when `job` is given and
        another ledger copy of the same posting in the same place (same title, company and text, same location: `same_posting.keys`) holds the flag, it counts
        for this ad too. A copy in another city is never read: the detector also reads the ad's location."""
        if bool((((self._jobs.get(job_id) or {}).get("job")) or {}).get("isRemote")):
            return True
        if job is None:
            return False
        if self._remote_keys is None:
            self._remote_keys = {key for entry in self._jobs.values() if ((entry or {}).get("job") or {}).get("isRemote") for key in _copy_keys(entry["job"])}
        return bool(_copy_keys(job) & self._remote_keys)

    def is_new(self, job: dict) -> bool | None:
        """Would this ad be new to the ledger, by its id and the importer's posting key? None when no ledger was read (then nothing can be said)."""
        if not self._jobs:
            return None
        if self._cross is None:
            self._cross = {key for entry in self._jobs.values() if (key := dedupe_jobs.posting_key((entry or {}).get("job") or {}))}
        return job.get("jobId") not in self._jobs and dedupe_jobs.posting_key(job) not in self._cross

    def gave_up(self, job_id: str) -> bool:
        return bool((self._jobs.get(job_id) or {}).get("descriptionGaveUp"))


class DetailFetcher:
    """One run's detail requests: the cap, the 429 stop, and a result per ad id so an ad that several searches return is read once."""

    def __init__(self, settings: dict, fetch) -> None:
        self.cap = int(settings["maxDescriptionFetchesPerRun"])
        self.pause = float(settings["descriptionPauseSec"])
        self.stop_after = int(settings["descriptionStopAfter429"])
        self._fetch = fetch
        self.results: dict[str, dict | None] = {}
        self.stopped: str | None = None  # "429" or "worker": no further request is made
        self.counts = {"attempted": 0, "fetched": 0, "noText": 0, "notAttemptedCap": 0, "notAttemptedStop": 0,
                       "httpAttempts": 0, "absorbed429": 0, "final429": 0}

    def fetch(self, ads: list[dict]) -> tuple[dict[str, dict | None], list[str]]:
        """({id: result or None for the ads that were read}, [ids not attempted]). An id read earlier in the run is answered from memory."""
        answered: dict[str, dict | None] = {}
        todo: list[dict] = []
        for ad in ads:
            if ad["id"] in self.results:
                answered[ad["id"]] = self.results[ad["id"]]
            else:
                todo.append(ad)
        not_attempted: list[str] = []
        if self.stopped:
            not_attempted = [ad["id"] for ad in todo]
            self.counts["notAttemptedStop"] += len(not_attempted)
            return answered, not_attempted
        room = max(0, self.cap - self.counts["attempted"])
        batch, over = todo[:room], todo[room:]
        if over:
            self.counts["notAttemptedCap"] += len(over)
            not_attempted += [ad["id"] for ad in over]
        if batch:
            try:
                results, left, stats = self._fetch(batch, pause_sec=self.pause, stop_after_429=self.stop_after)
            except Exception as exc:  # the worker could not answer at all: nothing of this batch was read
                logger.warning("JobDrop description fetch failed: %s", exc)
                self.stopped = "worker"
                self.counts["notAttemptedStop"] += len(batch)
                return answered, not_attempted + [ad["id"] for ad in batch]
            for ad in batch:
                if ad["id"] in left:
                    continue
                result = results.get(ad["id"])
                self.results[ad["id"]] = result
                answered[ad["id"]] = result
                self.counts["attempted"] += 1
                self.counts["fetched" if result else "noText"] += 1
            if left:
                self.stopped = "429"
                self.counts["notAttemptedStop"] += len(left)
                not_attempted += list(left)
            for key in ("httpAttempts", "absorbed429", "final429"):
                self.counts[key] += int(stats.get(key) or 0)
        return answered, not_attempted
