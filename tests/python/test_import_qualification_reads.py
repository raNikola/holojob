"""The one-off copy of already paid reads and matches: it writes the job ledger, so it must never replace what the app holds. Temp files only."""

import importlib.util
import json
from pathlib import Path

import enrich_jobs
import job_history
import qualification

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "import_qualification_reads.py"


def load_script():
    spec = importlib.util.spec_from_file_location("import_qualification_reads", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_it_copies_only_what_the_app_does_not_hold(tmp_path):
    jobs = [{"jobId": i, "title": f"PM {i}", "company": "Co", "description": f"Text {i}"} for i in ("new", "held", "changed")]
    facts = {j["jobId"]: {"requirements": [], "_fingerprint": enrich_jobs.job_fingerprint(j), "from": "evaluation"} for j in jobs}
    jobs[1]["llmFacts"] = {**facts["held"], "from": "app"}
    facts["changed"]["_fingerprint"] = "an older text"
    (tmp_path / "jobs").mkdir()
    (tmp_path / "jobs" / "discovered_jobs.json").write_text(json.dumps({"jobs": jobs}))
    out = tmp_path / "analytics" / "experiments" / "qualification"
    out.mkdir(parents=True)
    answers = {"v2": {"reqs": "r", "v": qualification.PROMPT_VERSION, "jobId": "new"}, "v1": {"reqs": "r", "v": 1}}
    (out / "results.json").write_text(json.dumps({"facts": facts, "answers": answers}))
    script = load_script()
    reads, matches = script.plan(tmp_path)
    assert list(reads) == ["new"] and list(matches) == ["v2"]
    assert script.apply(tmp_path, reads, matches) == 1
    stored = {j["jobId"]: j.get("llmFacts") for j in json.loads((tmp_path / "jobs" / "discovered_jobs.json").read_text())["jobs"]}
    assert stored["new"]["from"] == "evaluation" and stored["held"]["from"] == "app" and not stored["changed"]
    assert job_history.ledger_path(tmp_path / "jobs" / "discovered_jobs.json").parent == tmp_path / "jobs"
    assert script.plan(tmp_path) == ({}, {}), "a second run has nothing to do"
