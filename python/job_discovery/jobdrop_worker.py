"""JobDrop LinkedIn worker. Runs in its own virtualenv (requirements-jobdrop.txt), never in Holojob's: JobDrop 2.10.0 needs
curl-cffi < 0.8 and JobSpy 1.4.0 needs curl-cffi >= 0.16.2, so the two cannot share an environment.

It imports nothing from Holojob (stdlib + jobdrop only). One JSON request on stdin, one JSON answer on stdout, nothing else on
stdout (library logging goes to stderr and is dropped by the caller).

    {"mode": "search", "term", "location", "hours", "wanted", "remote", "descriptions": false, "companyIds": [LinkedIn company ids, optional]}
    {"mode": "details", "ads": [{"id": "li-123", "title", "location"}], "pauseSec": 1.5, "stopAfter429": 3}

search  -> {"rows": [<JobSpy-shaped row>], "stats": {...}}
details -> {"results": {"li-123": {"description", "jobUrlDirect", "isRemote"} | null}, "notAttempted": [ids], "stats": {...}}

stats: `httpAttempts` counts every HTTP request including the ones the library's retry adapter repeats; `absorbed429` is the 429
answers that adapter retried (invisible to a caller that only reads the final response: JobDrop's LinkedIn session retries 429 and 5xx
three times with backoff); `final429` is the searches or details that ended on a 429. Without this a run could look clean while it was
being throttled the whole time.
"""

from __future__ import annotations

import json
import logging
import sys
import time
from types import SimpleNamespace

STATS = {"httpAttempts": 0, "absorbed429": 0, "absorbed5xx": 0, "final429": 0, "seconds": 0.0, "error": None}


def _instrument() -> None:
    """Count the real HTTP requests under the library's own retry adapter, not the calls above it."""
    from urllib3.connectionpool import HTTPConnectionPool
    from urllib3.util.retry import Retry

    original_urlopen = HTTPConnectionPool.urlopen

    def urlopen(self, *args, **kwargs):
        STATS["httpAttempts"] += 1
        return original_urlopen(self, *args, **kwargs)

    original_increment = Retry.increment

    def increment(self, method=None, url=None, response=None, error=None, *args, **kwargs):
        status = getattr(response, "status", None)
        if status == 429:
            STATS["absorbed429"] += 1
        elif status is not None and status >= 500:
            STATS["absorbed5xx"] += 1
        return original_increment(self, method, url, response, error, *args, **kwargs)

    HTTPConnectionPool.urlopen = urlopen
    Retry.increment = increment


class _Watch(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.ERROR)
        self.final429 = False

    def emit(self, record: logging.LogRecord) -> None:
        try:
            if "429" in record.getMessage():
                self.final429 = True
        except Exception:
            pass


def _search(req: dict) -> dict:
    import jobdrop
    from jobdrop.linkedin import LinkedIn

    # The library caps one employer at 3 results per search "for diversity". JobSpy never did, and a cap is a silent loss of ads.
    LinkedIn.max_results_per_company = None
    watch = _Watch()
    logging.getLogger("Jobdrop:LinkedIn").addHandler(watch)
    started = time.time()
    rows: list = []
    try:
        df = jobdrop.scrape_jobs(
            site_name=["linkedin"], search_term=req["term"], location=req.get("location") or None,
            results_wanted=int(req["wanted"]), hours_old=int(req["hours"]), is_remote=bool(req.get("remote")),
            linkedin_fetch_description=bool(req.get("descriptions")), verbose=0,
            linkedin_company_ids=[int(i) for i in req["companyIds"]] if req.get("companyIds") else None,
        )
        if df is not None and len(df):
            rows = json.loads(df.to_json(orient="records", date_format="iso"))
    except Exception as exc:  # the caller reads the error class only
        STATS["error"] = type(exc).__name__
    STATS["final429"] = 1 if watch.final429 else 0
    STATS["seconds"] = round(time.time() - started, 1)
    return {"rows": rows, "stats": STATS}


def _details(req: dict) -> dict:
    from jobdrop.linkedin import LinkedIn
    from jobdrop.linkedin.util import is_job_remote
    from jobdrop.model import DescriptionFormat, Location

    scraper = LinkedIn()
    scraper.scraper_input = SimpleNamespace(description_format=DescriptionFormat.MARKDOWN)
    last_status = {"code": None}
    original_get = scraper.session.get

    def get(*args, **kwargs):
        response = original_get(*args, **kwargs)
        last_status["code"] = getattr(response, "status_code", None)
        return response

    scraper.session.get = get
    pause = float(req.get("pauseSec") or 0)
    stop_after = int(req.get("stopAfter429") or 3)
    results: dict = {}
    not_attempted: list = []
    started = time.time()
    stopped = False
    for index, ad in enumerate(req["ads"]):
        if stopped:
            not_attempted.append(ad["id"])
            continue
        if index and pause:
            time.sleep(pause)
        last_status["code"] = None
        job_id = str(ad["id"]).removeprefix("li-")
        try:
            details = scraper._get_job_details(job_id)  # swallows its own errors and returns {} (the status above tells why)
        except Exception:
            details = {}
        description = details.get("description")
        if last_status["code"] == 429:
            STATS["final429"] += 1
            if STATS["final429"] >= stop_after:
                stopped = True
        if not description:
            results[ad["id"]] = None
            continue
        try:
            remote = bool(is_job_remote(ad.get("title") or "", description, Location(city=ad.get("location") or None)))
        except Exception:
            remote = None
        results[ad["id"]] = {"description": description, "jobUrlDirect": details.get("job_url_direct"), "isRemote": remote}
    STATS["seconds"] = round(time.time() - started, 1)
    STATS["stopped"] = stopped
    return {"results": results, "notAttempted": not_attempted, "stats": STATS}


def main() -> int:
    logging.disable(logging.NOTSET)
    request = json.loads(sys.stdin.read())
    _instrument()
    answer = _search(request) if request.get("mode") == "search" else _details(request)
    sys.stdout.write(json.dumps(answer, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
