"""A synthetic data folder as the owner's looks since stage 7: the stores in data/db/holojob.db, flagged in config/storage.json, with their old
JSON files still beside it, frozen at the cutover and here deliberately different from the database; the profile, the intelligence and the
derived job list as files. For the tests of scripts/measure_scoring_pass.py. No real data."""

import json
from pathlib import Path

import view_guard
from seed_store import cut_over
from storage import storage_config
from test_scoring_16 import BANK, intel

NOW = "2026-11-03T10:00:00+00:00"
META = {"searchTerms": [], "locations": [], "remoteFilters": [], "country": None, "providerCounts": {}, "rawCount": 0, "dedupedCount": 0, "history": {},
        "sourceRunId": "r1", "providers": ["greenhouse"]}
TEXTS = [
    "We need roadmap ownership and experimentation. Candidates must be based in Germany. Fluent German is required.",
    "This is a fully remote role. Open to candidates located anywhere in Europe. Experimentation matters.",
    "Product Manager for our platform. On-site in Berlin. No visa sponsorship is offered.",
]


def _ad(n: int) -> dict:
    return {"jobId": f"j{n}", "title": ["Product Manager", "Senior Product Manager", "Data Analyst"][n % 3], "company": f"Acme {n}",
            "location": ["Belgrade, Serbia", "Remote (EU)", "Berlin, Germany"][n % 3], "description": TEXTS[n % 3] * 3,
            "jobUrl": f"https://x.example/{n}", "provider": "greenhouse", "site": "greenhouse", "isRemote": n % 3 == 1, "datePosted": "2026-10-01"}


def _write(path: Path, doc) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")


def build(data: Path, ads: int = 6) -> Path:
    data = Path(data)
    jobs = data / "jobs"
    entries = {f"j{n}": {"firstSeen": "2026-10-01T10:00:00+00:00", "lastSeen": NOW, "closedAt": None, "llmFacts": {"workMode": "remote"},
                         "provider": "greenhouse", "roleKey": f"role-{n}", "seenUnder": "key", "lastRunId": "r1", "lastRunPos": n, "job": _ad(n)}
               for n in range(ads)}
    _write(jobs / "job_history.json", {"generation": 5, "version": 1, "updatedAt": NOW, "sourceRuns": {}, "jobs": entries,
                                       "lastImport": {"runId": "r1", "at": NOW, "startedAt": NOW, "meta": META, "marksNotFound": True}})
    manual = {**_ad(1000), "jobId": "m1", "manualEntry": True, "addedAt": NOW, "provider": "manual", "site": "manual"}
    _write(jobs / "manual_jobs.json", {"jobs": [manual]})
    _write(data / "intelligence" / "candidate-intelligence.json", intel(**BANK))
    _write(data / "profile" / "candidate-profile.json", {"basicProfile": {"fullName": "Test Person"}})
    paid = {"version": 1, "entries": {"synthetic": {"answer": "x"}}}
    for name in ("fit3.json", "jobops-fit.json", "qualification.json"):
        _write(data / "cache" / name, paid)
    _write(data / "cache" / "fit-assessments.json", {"version": 1, "entries": {}})
    _write(jobs / "rescored_kept.json", {"version": 1, "ids": {"j1": {}}})
    _write(jobs / "pasted_descriptions.json", {"version": 1, "ads": {"j2": {"text": TEXTS[0] * 3, "pastedAt": NOW}}})
    cut_over(data, "job_history", "manual_jobs", "paid_fit3", "paid_jobops", "paid_qualification")
    view_guard.ensure(jobs / "discovered_jobs.json", jobs / "job_history.json")
    storage_config.set_backend(data, "candidate_data", "sqlite")
    # What a cutover leaves behind, gone stale: a run that read these instead of the database would give other rows.
    _write(jobs / "job_history.json", {"generation": 1, "version": 1, "jobs": {}})
    _write(jobs / "manual_jobs.json", {"jobs": [{**manual, "jobId": f"stale{n}", "jobUrl": f"https://x.example/stale{n}"} for n in range(3)]})
    return data
