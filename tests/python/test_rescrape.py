"""The background Re-scrape: one lock over discovery and scoring, the event log, interrupted runs, the commit marker."""

import fcntl
import json
import os
import signal
import stat
import subprocess
import sys
import textwrap
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from seed_store import seed
from ledger_io import read_json

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))

import enrich_jobs  # noqa: E402
import import_job_url  # noqa: E402
import pipeline_lock  # noqa: E402
import run_discovery  # noqa: E402
import run_log  # noqa: E402
import run_pipeline as rp  # noqa: E402
import run_rescrape  # noqa: E402
import run_scoring  # noqa: E402

from providers.base_provider import JobProvider, ProviderOutcome  # noqa: E402

RUN_ID = "abc123def456"
MANUAL_ID = "manual-123e4567-e89b-12d3-a456-426614174000"


def wait_for(condition, seconds=20):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.02)
    return False


def lock_is_free():
    fd = os.open(os.environ["HOLOJOB_PIPELINE_LOCK"], os.O_RDWR | os.O_CREAT)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False
    finally:
        os.close(fd)


@pytest.fixture
def held():
    """The lock held by someone else: another open of the file, as another process would have it."""
    fd = os.open(os.environ["HOLOJOB_PIPELINE_LOCK"], os.O_RDWR | os.O_CREAT)
    fcntl.flock(fd, fcntl.LOCK_EX)
    yield
    os.close(fd)


def running_record(run_id="dead", started="2026-11-03T10:00:00+00:00"):
    record = run_log.new_record(run_id, "manual")
    record["startedAt"] = started
    run_log.save(record)
    return record


def events_of(record):
    path = run_log.events_path(record)
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def on_disk(run_id):
    return run_log.find_record(run_id)


# --- the lock -----------------------------------------------------------------------------------------------------


def test_one_holder_at_a_time_and_release_frees_it():
    first = pipeline_lock.acquire()
    assert first is not None
    assert pipeline_lock.acquire() is None
    first.release()
    second = pipeline_lock.acquire()
    assert second is not None
    second.release()


def test_the_path_comes_from_the_override_never_the_real_file(tmp_path):
    assert pipeline_lock.lock_path() == tmp_path / "pipeline.lock"


def test_a_child_takes_the_lock_it_was_handed_and_nobody_else_can(tmp_path):
    lock = pipeline_lock.acquire()
    code = "import sys; sys.path.insert(0, sys.argv[1]); import pipeline_lock as p; sys.exit(0 if p.acquire() else 75)"
    args = [sys.executable, "-c", code, str(ROOT / "python" / "job_scoring")]
    with_lock = subprocess.run(args, pass_fds=(lock.fd,), env=lock.child_env())
    assert with_lock.returncode == 0
    without = subprocess.run(args, env=dict(os.environ))
    assert without.returncode == 75
    lock.release()


def test_a_stale_fd_number_in_the_environment_is_no_way_past_the_lock(held, monkeypatch, tmp_path):
    other = os.open(tmp_path / "other-file", os.O_RDWR | os.O_CREAT)
    monkeypatch.setenv(pipeline_lock.FD_ENV, str(other))
    assert pipeline_lock.acquire() is None, "an fd on another file is not the lock"
    monkeypatch.setenv(pipeline_lock.FD_ENV, "not a number")
    assert pipeline_lock.acquire() is None
    monkeypatch.setenv(pipeline_lock.FD_ENV, "4095")
    assert pipeline_lock.acquire() is None
    os.close(other)


# --- every other route is refused while a run holds it ---------------------------------------------------------------


def test_direct_discovery_is_refused_and_writes_no_record(held, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["run_discovery.py", "--providers", "serbia"])
    assert run_discovery.main() == pipeline_lock.EXIT_LOCKED
    assert not run_log.runs_dir().exists() or not list(run_log.runs_dir().iterdir())


@pytest.mark.parametrize("extra", [[], ["--judge"]])
def test_re_score_and_judge_are_refused_and_write_nothing(held, monkeypatch, tmp_path, extra):
    output = tmp_path / "scored.json"
    monkeypatch.setattr(sys, "argv", ["run_scoring.py", "--output", str(output), *extra])
    assert run_scoring.main() == pipeline_lock.EXIT_LOCKED
    assert not output.exists()


def test_the_judge_preview_writes_nothing_so_it_takes_no_lock(held, monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "argv", ["run_scoring.py", "--judge-preview", "--intelligence", str(tmp_path / "none.json")])
    assert run_scoring.main() == 1  # got past the lock to its own "missing intelligence"


def test_standalone_enrichment_is_refused(held, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["enrich_jobs.py"])
    assert enrich_jobs.main() == pipeline_lock.EXIT_LOCKED


def test_the_pipeline_is_refused_when_a_re_scrape_holds_the_lock(held, monkeypatch, tmp_path):
    jobs = tmp_path / "jobs"
    jobs.mkdir()
    monkeypatch.setattr(rp, "INTELLIGENCE", tmp_path / "intel.json")
    monkeypatch.setattr(rp, "DISCOVERED", jobs / "discovered_jobs.json")
    monkeypatch.setattr(rp, "SCORED", jobs / "scored_jobs.json")
    monkeypatch.setattr(rp, "LAST_RUN", jobs / "pipeline_last_run.json")
    monkeypatch.setattr(rp, "LOCK", jobs / ".pipeline.lock")
    rp.INTELLIGENCE.write_text("{}")
    assert rp.main([]) == pipeline_lock.EXIT_LOCKED


def test_the_pipeline_hands_the_lock_to_its_steps(monkeypatch, tmp_path):
    jobs = tmp_path / "jobs"
    jobs.mkdir()
    monkeypatch.setattr(rp, "LOCK", jobs / ".pipeline.lock")
    seen = {}

    class Popen:
        stdout = iter(())

        def __init__(self, cmd, **kwargs):
            seen.update(kwargs)

        def wait(self):
            return 0

    monkeypatch.setattr(rp.subprocess, "Popen", Popen)
    monkeypatch.setattr(rp, "_held_lock", pipeline_lock.acquire())
    rp.run_step("scoring", ["x.py"], [])
    assert seen["pass_fds"] == (rp._held_lock.fd,)
    assert seen["env"][pipeline_lock.FD_ENV] == str(rp._held_lock.fd)
    assert seen["env"]["HOLOJOB_AI_TRIGGER"] == "automation"
    rp._held_lock.release()


# --- manual add and URL import during a run: blocked ---------------------------------------------------------------


@pytest.fixture
def manual_paths(tmp_path, monkeypatch):
    paths = SimpleNamespace(
        discovered=tmp_path / "discovered.json", scored=tmp_path / "scored.json",
        manual=tmp_path / "manual.json", intelligence=tmp_path / "intel.json",
    )
    paths.intelligence.write_text("{}")
    paths.argv = ["--discovered", str(paths.discovered), "--scored", str(paths.scored), "--manual", str(paths.manual),
                  "--intelligence", str(paths.intelligence)]
    return paths


def feed_job(monkeypatch):
    job = {"jobId": MANUAL_ID, "title": "PM", "company": "Acme", "description": "Own the roadmap."}
    monkeypatch.setattr(import_job_url, "_read_job_json", lambda source: job)


@pytest.mark.parametrize("flag", [[], ["--store-only"]])
def test_manual_add_during_a_run_is_refused_and_writes_nothing(held, monkeypatch, manual_paths, flag):
    feed_job(monkeypatch)
    assert import_job_url.main(["--job-json", "-", *manual_paths.argv, *flag]) == pipeline_lock.EXIT_LOCKED
    assert not manual_paths.manual.exists() and not manual_paths.scored.exists()


def test_the_duplicate_check_writes_nothing_so_it_still_answers_during_a_run(held, monkeypatch, manual_paths):
    feed_job(monkeypatch)
    assert import_job_url.main(["--job-json", "-", "--check-only", *manual_paths.argv]) == 0


def test_manual_add_works_again_when_the_run_is_over(monkeypatch, manual_paths):
    feed_job(monkeypatch)
    assert import_job_url.main(["--job-json", "-", "--store-only", *manual_paths.argv]) == 0
    assert manual_paths.manual.exists() and lock_is_free(), "a manual add holds the lock only for its own writes"


def test_url_import_during_a_run_is_refused_before_it_fetches_anything(held, monkeypatch, manual_paths):
    monkeypatch.setattr(import_job_url, "extract_job", lambda *a: pytest.fail("fetched during a run"))
    assert import_job_url.main(["--url", "https://a.example/1", *manual_paths.argv]) == pipeline_lock.EXIT_LOCKED


# --- the event log -------------------------------------------------------------------------------------------------


def test_events_are_appended_line_by_line_private_and_one_write_each(monkeypatch):
    record = run_log.new_record(RUN_ID, "manual")
    writes = []
    real_write = os.write
    with monkeypatch.context() as patch:
        patch.setattr(os, "write", lambda fd, data: writes.append(data) or real_write(fd, data))
        run_log.event(record, "run_start")
        run_log.event(record, "source_end", source="greenhouse", status="ok", read=3, kept=2)
    assert len(writes) == 2 and all(w.endswith(b"\n") and w.count(b"\n") == 1 for w in writes)
    path = run_log.events_path(record)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert path.name.endswith(f"-{RUN_ID}.events.jsonl")
    first, second = events_of(record)
    assert first["type"] == "run_start" and first["at"]
    assert (second["type"], second["source"], second["kept"]) == ("source_end", "greenhouse", 2)


def test_a_torn_last_line_does_not_swallow_the_next_event():
    record = run_log.new_record(RUN_ID, "manual")
    run_log.event(record, "run_start")
    with run_log.events_path(record).open("a") as handle:
        handle.write('{"type": "source_st')
    run_log.event(record, "interrupted")
    lines = run_log.events_path(record).read_text().splitlines()
    assert lines[1] == '{"type": "source_st'
    assert json.loads(lines[2])["type"] == "interrupted"


def test_no_credential_reaches_an_event():
    record = run_log.new_record(RUN_ID, "manual")
    run_log.event(record, "error", message="GET https://a/b?api_key=hunter2 sk-abcdefghijkl " + "x" * 2000)
    message = events_of(record)[0]["message"]
    assert "hunter2" not in message and "sk-abcdefghijkl" not in message and len(message) <= run_log.MAX_MESSAGE_CHARS


def test_an_event_that_cannot_be_written_never_stops_the_run(monkeypatch, tmp_path):
    (tmp_path / "blocked").write_text("a file where the folder should be")
    monkeypatch.setenv("HOLOJOB_ANALYTICS_DIR", str(tmp_path / "blocked"))
    run_log.event(run_log.new_record(RUN_ID, "manual"), "run_start")


# --- interrupted ---------------------------------------------------------------------------------------------------


def test_a_dead_running_record_becomes_interrupted():
    record = running_record()
    result = run_rescrape.reconcile()
    assert result["busy"] is False and result["interrupted"] == ["dead"]
    saved = on_disk("dead")
    assert saved["status"] == "interrupted"
    assert saved["finishedAt"] is None, "nobody saw it end, so no end time is invented"
    assert any("did not finish" in issue["message"] for issue in saved["issues"])
    assert [e["type"] for e in events_of(record)] == ["interrupted"]


def test_a_live_running_record_stays_running(held):
    record = running_record("live")
    result = run_rescrape.reconcile()
    assert result == {"busy": True, "interrupted": [], "incompleteCommit": None}
    assert on_disk("live")["status"] == "running" and events_of(record) == []


def test_interrupted_names_the_step_that_did_not_finish():
    record = running_record()
    record["steps"] = [{"name": "discovery", "status": "ok"}, {"name": "scoring", "status": "running"}]
    run_log.save(record)
    run_rescrape.reconcile()
    saved = on_disk("dead")
    assert saved["steps"][1]["status"] == "interrupted"
    assert any("scoring" in issue["message"] for issue in saved["issues"])


def test_reconcile_leaves_finished_records_alone_and_releases_the_lock():
    run_log.save(run_log.finish(run_log.new_record("done", "manual"), exit_ok=True))
    assert run_rescrape.reconcile()["interrupted"] == []
    assert lock_is_free()


def test_nothing_is_resumed_a_reconcile_starts_no_process(monkeypatch):
    running_record()
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **k: pytest.fail("a reconcile started a process"))
    run_rescrape.reconcile()


# --- the commit marker ---------------------------------------------------------------------------------------------


def job(job_id="g1"):
    from providers.base_provider import build_canonical_job

    return {**build_canonical_job(provider="greenhouse", source="acme", title="PM", company="Acme", location="Remote",
                                  job_url=f"https://a.example/{job_id}", description="Own the roadmap."), "jobId": job_id}


class Provider(JobProvider):
    name = "greenhouse"

    def __init__(self):
        self.last_outcome = None

    def fetch_jobs(self, *args):
        self.last_outcome = ProviderOutcome(status="ok", read=1, kept=1)
        return [job()]


@pytest.fixture
def discovery(tmp_path, monkeypatch):
    monkeypatch.setattr(run_discovery, "ROOT", tmp_path)
    intelligence = tmp_path / "intel.json"
    intelligence.write_text(json.dumps({"searchStrategy": {
        "country": "Serbia", "jobSpySearchTerms": ["pm"], "locationFilters": ["Remote"], "remoteFilters": ["remote"],
    }}))
    monkeypatch.setattr(run_discovery, "get_provider", lambda name: Provider())

    def run(*extra):
        monkeypatch.setattr(sys, "argv", ["run_discovery.py", "--providers", "greenhouse",
                                          "--intelligence", str(intelligence), *extra])
        return run_discovery.main()

    return run


def test_a_clean_commit_leaves_no_marker_and_says_so_in_the_events(discovery):
    assert discovery() == 0
    assert run_log.read_commit_marker() is None


def test_the_commit_writes_no_marker_and_writes_the_ledger_before_the_view(discovery, monkeypatch, tmp_path):
    """S4a: the ledger is the commit point and the view follows it; there is no marker to write."""
    order, markers = [], []
    real = run_discovery.importer.view_guard._atomic.write_text_atomic

    def write(path, *args, **kwargs):
        order.append(Path(path).name)
        markers.append(run_log.read_commit_marker())
        return real(path, *args, **kwargs)

    monkeypatch.setattr(run_discovery.importer.view_guard._atomic, "write_text_atomic", write)
    from storage import master
    saved = master.write

    def save(data_dir, flag, doc):
        order.append(flag)
        markers.append(run_log.read_commit_marker())
        return saved(data_dir, flag, doc)

    monkeypatch.setattr(master, "write", save)
    assert discovery() == 0
    commit_writes = [name for name in order if name in ("job_history", "discovered_jobs.json")]
    assert commit_writes == ["job_history", "discovered_jobs.json"]
    assert markers == [None] * len(markers) and run_log.read_commit_marker() is None


def test_a_view_write_that_fails_leaves_the_ledger_committed_and_the_next_reader_rebuilds_the_view(discovery, monkeypatch, tmp_path):
    jobs = tmp_path / "data" / "jobs"
    real = run_discovery.importer.view_guard._atomic.write_text_atomic

    def write(path, *args, **kwargs):
        if Path(path).name == "discovered_jobs.json":
            raise OSError("disk full")
        return real(path, *args, **kwargs)

    with monkeypatch.context() as failing:  # not monkeypatch.undo(): that would also undo the isolation fixtures (see conftest.py)
        failing.setattr(run_discovery.importer.view_guard._atomic, "write_text_atomic", write)
        assert discovery() == 1, "the run says it did not finish"
    assert run_log.read_commit_marker() is None
    assert not (jobs / "discovered_jobs.json").exists()
    assert run_discovery.view_guard.state(jobs / "discovered_jobs.json", jobs / "job_history.json")["consistent"] is False
    fixed = run_discovery.view_guard.ensure(jobs / "discovered_jobs.json", jobs / "job_history.json")
    assert fixed["regenerated"] is True and json.loads((jobs / "discovered_jobs.json").read_text())["jobs"]


def test_a_marker_seen_while_the_lock_is_held_is_the_live_commit_not_a_stale_one(held):
    record = running_record("live")
    run_log.begin_commit(record, ["job_history"])
    assert run_rescrape.reconcile()["incompleteCommit"] is None


def test_an_unreadable_marker_still_counts_as_incomplete():
    run_log._atomic.make_private_dirs(run_log.runs_dir())
    run_log.commit_marker_path().write_text("{ torn")
    assert run_rescrape.reconcile()["incompleteCommit"]["unreadable"] is True


def test_sigkill_between_the_ledger_and_the_view_is_recovered_by_the_next_reader(tmp_path):
    """The real thing: a discovery killed after the ledger was written and before the view was."""
    intelligence = tmp_path / "intel.json"
    intelligence.write_text(json.dumps({"searchStrategy": {
        "country": "Serbia", "jobSpySearchTerms": ["pm"], "locationFilters": ["Remote"], "remoteFilters": ["remote"],
    }}))
    driver = tmp_path / "driver.py"
    driver.write_text(textwrap.dedent(f"""
        import os, signal, sys
        from pathlib import Path
        for sub in ("job_discovery", "job_scoring"):
            sys.path.append(str(Path({str(ROOT)!r}) / "python" / sub))
        sys.path.insert(0, str(Path({str(ROOT)!r}) / "tests" / "python"))
        sys.path.insert(0, str(Path({str(ROOT)!r}) / "python" / "job_discovery"))
        import run_discovery
        from providers.base_provider import JobProvider, ProviderOutcome, build_canonical_job
        class P(JobProvider):
            name = "greenhouse"
            last_outcome = None
            def fetch_jobs(self, *a):
                self.last_outcome = ProviderOutcome(status="ok", read=1, kept=1)
                return [build_canonical_job(provider="greenhouse", source="acme", title="PM", company="A", location="Remote",
                                            job_url="https://a.example/1", description="d")]
        run_discovery.ROOT = Path({str(tmp_path)!r})
        run_discovery.get_provider = lambda name: P()
        real = run_discovery.importer.view_guard._atomic.write_text_atomic
        def write(path, *a, **k):
            if Path(path).name == "discovered_jobs.json":
                os.kill(os.getpid(), signal.SIGKILL)
            return real(path, *a, **k)
        run_discovery.importer.view_guard._atomic.write_text_atomic = write
        sys.argv = ["run_discovery.py", "--providers", "greenhouse", "--intelligence", {str(intelligence)!r}]
        run_discovery.main()
    """))
    done = subprocess.run([sys.executable, str(driver)], env=dict(os.environ), capture_output=True)
    assert done.returncode == -signal.SIGKILL, done.stderr.decode()[-800:]
    jobs = tmp_path / "data" / "jobs"
    assert run_log.read_commit_marker() is None, "there is no marker any more"
    assert read_json(jobs / "job_history.json")["generation"] == 1 and not (jobs / "discovered_jobs.json").exists()

    result = run_rescrape.reconcile()
    assert result["incompleteCommit"] is None
    [dead] = result["interrupted"]
    assert on_disk(dead)["status"] == "interrupted"

    guard = run_discovery.view_guard
    assert guard.state(jobs / "discovered_jobs.json", jobs / "job_history.json")["consistent"] is False
    assert guard.ensure(jobs / "discovered_jobs.json", jobs / "job_history.json")["regenerated"] is True
    view = json.loads((jobs / "discovered_jobs.json").read_text())
    assert view["meta"]["ledgerGeneration"] == 1 and [j["title"] for j in view["jobs"]] == ["PM"]


# --- discovery under the orchestrator ------------------------------------------------------------------------------


def test_managed_discovery_fills_the_run_s_record_and_does_not_finish_it(discovery, tmp_path):
    record = run_log.new_record(RUN_ID, "manual")
    run_log.save(record)
    assert discovery("--run-id", RUN_ID) == 0
    saved = on_disk(RUN_ID)
    assert saved["status"] == "running" and saved["finishedAt"] is None
    assert [s["name"] for s in saved["sources"]] == ["greenhouse"]
    file = json.loads((tmp_path / "data" / "jobs" / "discovered_jobs.json").read_text())
    assert file["meta"]["sourceRunId"] == RUN_ID, "one run id from the record to the jobs file"
    kinds = [e["type"] for e in events_of(record)]
    assert kinds == ["source_start", "source_end", "commit_start", "commit_end"]


def test_managed_discovery_with_an_unknown_run_id_stops(discovery):
    assert discovery("--run-id", "nosuchrun") == 1
    assert run_log.read_commit_marker() is None


def test_the_record_is_on_disk_at_the_start_and_after_every_source(discovery, monkeypatch):
    seen = []

    class Spy(Provider):
        def __init__(self, name):
            super().__init__()
            self.name = name

        def fetch_jobs(self, *args):
            found = [p for p in run_log.runs_dir().iterdir() if run_log.is_record_name(p.name)]
            seen.append(json.loads(found[0].read_text()))
            self.last_outcome = ProviderOutcome(status="ok", read=1, kept=1)
            return [{**job(), "provider": self.name}]  # the source's own name: an ad under another provider's name is not a whole ad

    # The sources are named as the ads say, so the import has a usable source; the test is about the record being on disk meanwhile.
    monkeypatch.setattr(run_discovery, "get_provider", lambda name: Spy(name))
    monkeypatch.setattr(run_discovery, "effective_provider_names", lambda spec: ["greenhouse", "lever"])
    assert discovery() == 0
    assert [(r["status"], len(r["sources"])) for r in seen] == [("running", 0), ("running", 1)]


def test_a_direct_discovery_is_finished_by_itself_and_logs_events(discovery):
    assert discovery() == 0
    found = [p for p in run_log.runs_dir().iterdir() if run_log.is_record_name(p.name)]
    saved = json.loads(found[0].read_text())
    assert saved["status"] == "ok" and saved["finishedAt"]
    kinds = [e["type"] for e in events_of(saved)]
    assert kinds[0] == "run_start" and kinds[-1] == "run_end"


def test_a_direct_discovery_sweeps_a_dead_record_first(discovery):
    running_record()
    assert discovery() == 0
    assert on_disk("dead")["status"] == "interrupted"


# --- the orchestrator ----------------------------------------------------------------------------------------------


def test_the_steps_never_judge_and_carry_no_limit_in_code():
    args = SimpleNamespace(run_id=RUN_ID, providers="serbia", country="Serbia")
    steps = run_rescrape.step_commands(args)
    assert [name for name, _ in steps] == ["discovery"]
    assert steps[0][1][1:] == ["--providers", "serbia", "--run-id", RUN_ID, "--country", "Serbia"] and steps[0][1][0].endswith("job_discovery/run_discovery.py")
    for name, (_script, fixed, _feature) in run_rescrape.PAID_STEPS.items():
        assert "--judge" not in fixed and not any(f in fixed for f in ("--max-usd", "--max-ads")), f"{name}: the limits are Settings, passed as the remainder"
    source = (ROOT / "python" / "run_rescrape.py").read_text() + (ROOT / "python" / "run_pipeline.py").read_text()
    assert "0.05" not in source and '"100"' not in source, "no cap literal in the orchestrators"


FAKE_DISCOVERY = """
import json, os, sys, time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
sys.path.append({job_discovery!r}); sys.path.append({job_scoring!r})
import pipeline_lock, run_log
lock = pipeline_lock.acquire()
marks = Path({marks!r})
if lock is None:
    (marks / "discovery-no-lock").write_text("x")
    sys.exit(75)
run_id = sys.argv[sys.argv.index("--run-id") + 1]
record = run_log.find_record(run_id)
run_log.add_source(record, "greenhouse", SimpleNamespace(status="ok", read=1, kept=1, error=None, boards_failed=[], skip_reason=None, warnings=[]))
if os.environ.get("FAKE_DISCOVERY_NOTHING"):  # S8b: the real discovery found no usable source and imported nothing (exit 0 when all were skipped)
    record["sources"] = []
    run_log.add_source(record, "greenhouse", SimpleNamespace(status="skipped", read=0, kept=0, error=None, boards_failed=[], skip_reason="not here", warnings=[]))
    record["import"] = {{"kind": "nothing", "nothingSaved": "no_usable_source", "complete": False, "saved": 0, "new": 0, "refreshed": 0, "sources": []}}
run_log.save(record)
(marks / "discovery-started").write_text(str(os.getpid()))
for _ in range(50):  # noisy on purpose: a closed output must not stop a step
    print("discovery says something", flush=True)
time.sleep(float(os.environ.get("FAKE_DISCOVERY_SECONDS", "0")))
(marks / "discovery-done").write_text("x")
sys.exit(int(os.environ.get("FAKE_DISCOVERY_EXIT", "0")))
"""

FAKE_SCORING = """
import os, sys
from datetime import datetime, timezone
from pathlib import Path
marks = Path({marks!r})
print("scoring output line one\\nthe reason it failed api_key=hunter2", flush=True)
if os.environ.get("FAKE_SCORING_WAIT"):
    (marks / "scoring-started").write_text("x")
    while not (marks / "scoring-go").exists():
        pass
(marks / "scoring-done").write_text("x")
sys.exit(int(os.environ.get("FAKE_SCORING_EXIT", "0")))
"""

FAKE_PAID = """
import json, os, sys, uuid
from datetime import datetime, timezone
from datetime import datetime, timezone
from pathlib import Path
marks = Path({marks!r})
argv = sys.argv[1:]
step = "fit-line" if "--emit-fit-ids" in argv else "reading" if "--manual" in argv else "engine" if "--jobs" in argv else "jobops" if "--scored" in argv else "unknown"
group = argv[argv.index("--group") + 1] if "--group" in argv else None
counted = json.loads(Path(argv[argv.index("--counted-ids") + 1]).read_text()) if "--counted-ids" in argv else None
with (marks / "paid-args.jsonl").open("a") as out:
    active = json.loads(Path(argv[argv.index("--active-json") + 1]).read_text()) if "--active-json" in argv else None
    only = json.loads(Path(argv[argv.index("--only-ids") + 1]).read_text()) if "--only-ids" in argv else None
    out.write(json.dumps({{"step": step, "group": group, "argv": argv, "trigger": os.environ.get("HOLOJOB_AI_TRIGGER"), "counted": counted, "active": active, "only": only}}) + "\\n")
if step == "fit-line":
    if os.environ.get("FAKE_FIT_IDS") is None:
        print(json.dumps({{"step": "fit-line", "line": 0, "applied": False, "scored": 0, "atOrAbove": 0}}))
    else:
        ids = json.loads(os.environ["FAKE_FIT_IDS"])
        Path(argv[argv.index("--emit-fit-ids") + 1]).write_text(json.dumps(ids))
        print(json.dumps({{"step": "fit-line", "line": int(argv[argv.index("--min-fit-score") + 1]), "applied": True, "scored": len(ids) + 5, "atOrAbove": len(ids)}}))
    sys.exit(0)
if os.environ.get("FAKE_PAID_SILENT"):
    sys.exit(0)
spec = json.loads(os.environ.get("FAKE_PAID", "{{}}")).get(step + ":" + str(group), {{}})
if group == "rank" and sum('"group": "rank"' in l and '"step": "reading"' in l for l in (marks / "paid-args.jsonl").read_text().splitlines()) > 1:
    spec = {{**spec, "ids": []}}
sys.path.insert(0, {root_python!r})
from storage import ledger_repo, storage_config
from storage.connect import connect
from storage.tx import tx
conn = connect(storage_config.database_path(Path(os.environ["HOLOJOB_AI_DIR"]).parent))
feature = {{"reading": "enrichment", "engine": "evidence-matcher", "jobops": "jobops-fit"}}[step]
with tx(conn, "write"):
    for job_id in spec.get("ids", []):
        call = uuid.uuid4().hex
        at = datetime.now(timezone.utc).isoformat()
        base = {{"type": "call", "id": call, "ts": at, "feature": feature, "decision": "allowed", "jobId": job_id}}
        ledger_repo.append(conn, base)
        ledger_repo.append(conn, {{"type": "result", "id": call, "ts": at, "cost": spec.get("each", 0)}}, base)
done_key = {{"reading": "read", "engine": "filled", "jobops": "scored"}}[step]
print(json.dumps({{"step": step, "candidates": len(spec.get("ids", [])) + spec.get("waiting", 0), done_key: len(spec.get("ids", [])), "failed": 0,
                   "waiting": spec.get("waiting", 0), "stopped": spec.get("stopped"), **({{"sent": len(spec.get("ids", []))}} if group == "rank" else {{}}),
                   **({{"belowLine": spec.get("below", 0)}} if "--only-ids" in argv else {{}}),
                   **({{"target": spec["target"], "inList": spec.get("inList", 0)}} if "target" in spec else {{}})}}))
"""

DRIVER = """
import sys
sys.path.insert(0, {python!r})
import run_rescrape
run_rescrape.DISCOVERY = {discovery!r}
run_rescrape.SCORING = {scoring!r}
run_rescrape.ENRICH = {paid!r}
run_rescrape.ENGINE = {paid!r}
run_rescrape.JOBOPS = {paid!r}
import json, os
if os.environ.get("FAKE_ACTIVE"):  # a fixture for the Active list the screen's own function would build (node is not on the test machine); nothing of data/ is read
    import backlog_rows
    backlog_rows.active_rows = lambda root, runner=None: json.loads(os.environ["FAKE_ACTIVE"])
    backlog_rows.select = lambda *a, **k: []
sys.exit(run_rescrape.main(sys.argv[1:]))
"""


@pytest.fixture
def fake(tmp_path):
    """The real orchestrator, in its own process, over fake steps. `start` launches it the way Node does."""
    marks = tmp_path / "marks"
    marks.mkdir()
    py = ROOT / "python"
    (tmp_path / "fake_discovery.py").write_text(FAKE_DISCOVERY.format(
        job_discovery=str(py / "job_discovery"), job_scoring=str(py / "job_scoring"), marks=str(marks)))
    (tmp_path / "fake_scoring.py").write_text(FAKE_SCORING.format(marks=str(marks)))
    (tmp_path / "driver.py").write_text(DRIVER.format(
        python=str(py), discovery=str(tmp_path / "fake_discovery.py"), scoring=str(tmp_path / "fake_scoring.py"),
        paid=str(tmp_path / "fake_paid.py")))
    (tmp_path / "fake_paid.py").write_text(FAKE_PAID.format(marks=str(marks), root_python=str(ROOT / "python")))
    started = []

    def start(*, run_id=RUN_ID, stdout=subprocess.DEVNULL, args=("--providers", "serbia"), **env):
        proc = subprocess.Popen(
            [sys.executable, str(tmp_path / "driver.py"), "start", "--run-id", run_id, *args],
            stdin=subprocess.DEVNULL, stdout=stdout, stderr=stdout, start_new_session=True,
            env={**os.environ, **env},
        )
        started.append(proc)
        return proc

    yield SimpleNamespace(start=start, marks=marks)
    for proc in started:
        if proc.poll() is None:
            proc.kill()
        proc.wait()
    for name in ("discovery-started",):
        pid = marks / name
        if pid.exists():
            try:
                os.kill(int(pid.read_text()), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass


def test_a_full_run_ends_ok_with_every_event_and_frees_the_lock(fake):
    assert fake.start().wait(30) == 0
    assert (fake.marks / "discovery-done").exists() and (fake.marks / "scoring-done").exists()
    assert not (fake.marks / "discovery-no-lock").exists(), "the step used the lock it was handed"
    saved = on_disk(RUN_ID)
    assert saved["status"] == "ok" and saved["finishedAt"] and saved["trigger"] == "manual"
    assert [(s["name"], s["status"]) for s in saved["steps"] if s["name"] not in ("scoring-prepare", "fit-line")] == [("discovery", "ok"), ("reading", "ok"), ("reading", "ok"), ("scoring", "ok")]
    assert [s["name"] for s in saved["sources"]] == ["greenhouse"], "the record the step filled is the one finished"
    # two skips for the whole run: the job-ops step and the engine fill (no run limit set). There is no fit step (owner decision 2026-12-01: P3 retired)
    assert [e["type"] for e in events_of(saved) if e.get("step") not in ("scoring-prepare", "fit-line")] == ["run_start", "step_start", "step_end"] + ["step_skipped"] * 2 + ["step_start", "step_end"] * 2 + ["step_skipped"] + ["step_start", "step_end"] + ["run_end"]
    assert lock_is_free()


def test_rescrape_has_the_job_ops_step_and_no_p3_step():
    """Owner decisions 2026-12-01 and 2026-12-02: no paid P3 call anywhere; job-ops is the single scoring path and a Re-scrape step, first among a group's paid
    steps, for new ads and the Active backlog only (the `existing` pass has none), counted in the shared run budget. Reading follows, limited
    to the ads at or above the fit line. Classification is retired (owner 2026-12-10): no pass names it."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
    import run_budget
    import run_rescrape
    passes = run_rescrape.STEP_PASSES
    assert {name for _, name in passes} == {"reading", "jobops", "engine"}
    features = {feature for _, _, feature in run_rescrape.PAID_STEPS.values()}
    assert "fit-assessment" not in features and "jobops-fit" in features
    assert features <= set(run_budget.FEATURES), "every paid step's spend counts in the run's shared limit"
    assert ("existing", "jobops") not in passes and ("new", "jobops") in passes and ("backlog", "jobops") in passes
    walks = [i for i, one in enumerate(passes) if one == ("rank", "reading")]
    assert len(walks) == 2
    for walk, group in zip(walks, ("new", "backlog")):
        assert passes.index((group, "jobops")) < walk < passes.index((group, "engine")), "job-ops, then the line, then the paid steps"
    assert [name for g, name in passes if g == "existing"] == ["engine"]
    assert set(run_rescrape.LINE_GROUPS) == {"protected", "new", "backlog", "rank"}, "reading is gated by the job-ops score in every group (owner 2026-12-06)"


def test_the_backlog_gets_no_paid_step_before_this_runs_new_ads_have_been_through_all_of_them():
    """Owner decision 2026-12-02: the backlog must never starve new ads. A backlog of thousands of unscored ads would take the whole run budget in job-ops alone."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
    import run_rescrape
    passes = [(g, n) for g, n in run_rescrape.STEP_PASSES if n != "engine"]
    last_new = max(i for i, (g, _) in enumerate(passes) if g == "new")
    first_backlog = min(i for i, (g, _) in enumerate(passes) if g == "backlog")
    assert last_new < first_backlog
    assert [n for g, n in passes if g == "new"] == ["jobops"]
    assert passes[last_new + 1] == ("rank", "reading") and last_new + 1 < first_backlog, "the new ads are read before the backlog gets any paid step"


def test_a_second_start_exits_75_and_leaves_the_first_alone(fake):
    first = fake.start(FAKE_DISCOVERY_SECONDS="60")
    assert wait_for((fake.marks / "discovery-started").exists)
    second = fake.start(run_id="second00000")
    assert second.wait(30) == pipeline_lock.EXIT_LOCKED
    assert on_disk("second00000") is None
    assert on_disk(RUN_ID)["status"] == "running"
    assert first.poll() is None


def test_the_run_goes_on_to_scoring_when_whoever_started_it_is_gone(fake):
    """The browser, or Node itself: output closed from the far end while discovery still prints."""
    read_end, write_end = os.pipe()
    proc = fake.start(stdout=write_end, FAKE_DISCOVERY_SECONDS="0.2")
    os.close(write_end)
    os.close(read_end)
    assert proc.wait(30) == 0
    assert (fake.marks / "scoring-done").exists()
    assert on_disk(RUN_ID)["status"] == "ok"


def test_sigkill_of_the_whole_run_frees_the_lock_and_the_record_becomes_interrupted(fake):
    proc = fake.start(FAKE_DISCOVERY_SECONDS="60")
    assert wait_for((fake.marks / "discovery-started").exists)
    assert not lock_is_free()
    os.killpg(proc.pid, signal.SIGKILL)
    os.killpg(int((fake.marks / "discovery-started").read_text()), signal.SIGKILL)  # the step has its own group since S6, as a container stop reaches both
    proc.wait(10)
    assert wait_for(lock_is_free), "the kernel drops the lock with its last holder"
    assert on_disk(RUN_ID)["status"] == "running", "nobody has looked yet"
    assert run_rescrape.reconcile()["interrupted"] == [RUN_ID]
    saved = on_disk(RUN_ID)
    assert saved["status"] == "interrupted" and saved["steps"][0]["status"] == "interrupted"


def test_sigkill_of_the_orchestrator_alone_keeps_the_lock_while_its_step_still_writes(fake):
    proc = fake.start(FAKE_DISCOVERY_SECONDS="60")
    assert wait_for((fake.marks / "discovery-started").exists)
    child = int((fake.marks / "discovery-started").read_text())
    proc.kill()
    proc.wait(10)
    time.sleep(0.1)

    assert not lock_is_free(), "an orphaned writer still holds it: no second run can start under it"
    assert run_rescrape.reconcile() == {"busy": True, "interrupted": [], "incompleteCommit": None}
    second = fake.start(run_id="second00000")
    assert second.wait(30) == pipeline_lock.EXIT_LOCKED

    os.kill(child, signal.SIGKILL)
    assert wait_for(lock_is_free)
    assert run_rescrape.reconcile()["interrupted"] == [RUN_ID]


def test_a_failed_discovery_stops_before_scoring_as_today(fake):
    assert fake.start(FAKE_DISCOVERY_EXIT="1").wait(30) == 1
    assert not (fake.marks / "scoring-done").exists()
    saved = on_disk(RUN_ID)
    assert saved["status"] == "failed"
    assert [(s["name"], s["status"]) for s in saved["steps"]] == [("discovery", "failed")]
    assert any("discovery" in i["message"] for i in saved["issues"])


def test_a_run_that_imported_nothing_because_every_source_was_skipped_is_skipped_not_failed_and_is_not_scored(fake):
    assert fake.start(FAKE_DISCOVERY_NOTHING="1").wait(30) == 0
    assert not (fake.marks / "scoring-done").exists(), "the list did not change, so there is nothing to score"
    saved = on_disk(RUN_ID)
    assert saved["status"] == "skipped" and saved["import"]["nothingSaved"] == "no_usable_source"
    assert [(s["name"], s["status"]) for s in saved["steps"]] == [("discovery", "ok")]
    events = [json.loads(line) for line in run_log.events_path(saved).read_text().splitlines() if line.strip()]
    assert any(e["type"] == "step_skipped" and e.get("step") == "scoring" and e.get("reason") == "nothing_imported" for e in events)


def test_a_failed_scoring_fails_the_run_and_names_the_reason_without_secrets(fake):
    assert fake.start(FAKE_SCORING_EXIT="1").wait(30) == 1
    saved = on_disk(RUN_ID)
    assert saved["status"] == "failed"
    assert saved["steps"][-1] == {**saved["steps"][-1], "name": "scoring", "status": "failed", "exitCode": 1}
    message = next(i["message"] for i in saved["issues"] if "scoring" in i["message"])
    assert "the reason it failed" in message and "hunter2" not in message
    assert "hunter2" not in run_log.events_path(saved).read_text()


def test_the_start_sweeps_a_dead_record(fake):
    running_record()
    assert fake.start().wait(30) == 0
    assert on_disk("dead")["status"] == "interrupted"


# --- Process pending jobs: the same orchestrator with no discovery (owner brief 2026-12-09) --------------------------------------------------------

PENDING = ("--mode", "pending")


def test_process_pending_runs_the_same_passes_and_scoring_but_no_discovery_and_needs_no_providers(fake):
    assert fake.start(args=PENDING).wait(30) == 0
    assert not (fake.marks / "discovery-started").exists(), "no discovery step ran"
    assert (fake.marks / "scoring-done").exists(), "no import gate: scoring runs although nothing was imported"
    saved = on_disk(RUN_ID)
    assert saved["runType"] == "pending" and saved["orchestrator"] == "rescrape" and saved["trigger"] == "manual"
    assert saved["status"] == "ok" and saved["sources"] == [] and "import" not in saved
    names = [s["name"] for s in saved["steps"] if s["name"] not in ("scoring-prepare", "fit-line")]
    assert names == ["reading", "reading", "scoring"], "the same paid passes in the same order, both walks, then scoring"
    assert order(fake) == PASSES, "the passes of a full run, one for one"
    assert any(e["type"] == "step_skipped" and e.get("step") == "discovery" and e.get("reason") == "not_requested" for e in events_of(saved))
    assert lock_is_free()


def test_a_full_run_is_stamped_full_and_a_full_run_still_needs_providers(fake, tmp_path):
    assert fake.start().wait(30) == 0
    assert on_disk(RUN_ID)["runType"] == "full"
    assert run_rescrape.main(["start", "--run-id", "x1"]) == 2, "no providers and no pending mode: nothing starts"


def test_process_pending_shares_the_one_budget_and_the_settings_limits(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10, allowEngineFill=False)
    plan = {"reading:rank": {"ids": ["a", "b", "c"], "each": 0.1}}
    assert fake.start(args=PENDING, FAKE_PAID=json.dumps(plan)).wait(30) == 0
    reading = calls_of(fake, "reading", "rank")[1]
    assert [flag(reading, f) for f in ("--max-usd", "--max-ads")] == ["0.700000", "7"], "the same remainder arithmetic as a full run"
    saved = on_disk(RUN_ID)
    assert saved["paid"]["limits"] == {"usd": 1.0, "ads": 10} and round(saved["paid"]["spentUsd"], 4) == 0.3


def test_a_limit_stop_in_process_pending_is_waiting_not_ok(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=2)
    plan = {"reading:rank": {"ids": ["a", "b"], "each": 0.05, "waiting": 5, "stopped": "run_ads"}}
    assert fake.start(args=PENDING, FAKE_PAID=json.dumps(plan)).wait(30) == 0
    assert on_disk(RUN_ID)["status"] == "waiting"


def test_a_failed_scoring_fails_a_process_pending_run(fake):
    assert fake.start(args=PENDING, FAKE_SCORING_EXIT="1").wait(30) == 1
    assert on_disk(RUN_ID)["status"] == "failed"


def test_process_pending_holds_the_same_lock(fake, held):
    assert fake.start(args=PENDING).wait(30) == pipeline_lock.EXIT_LOCKED


def test_a_cancel_of_process_pending_is_a_cancelled_run_with_its_own_words(fake):
    proc = fake.start(args=PENDING, FAKE_SCORING_WAIT="1")
    assert wait_for(lambda: (fake.marks / "scoring-started").exists())
    answer = run_rescrape.cancel(RUN_ID)
    assert answer["result"] == "cancel_requested" and answer["runType"] == "pending"
    assert proc.wait(30) in (0, 1)
    saved = on_disk(RUN_ID)
    assert saved["status"] == "cancelled" and saved["cancel"]["outcome"] == "stopped_pending"
    assert not any("collected ads were saved" in i["message"] for i in saved["issues"]), "a run with no discovery saved no ads and must not say so"
    assert lock_is_free()


def test_a_bad_run_id_starts_nothing():
    assert run_rescrape.main(["start", "--run-id", "../../etc", "--providers", "serbia"]) == 2
    assert lock_is_free()


def test_hold_keeps_the_lock_until_its_stdin_closes():
    env = dict(os.environ)
    proc = subprocess.Popen([sys.executable, str(ROOT / "python" / "run_rescrape.py"), "hold"],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
    assert proc.stdout.readline().strip() == "locked"
    assert not lock_is_free()
    proc.stdin.close()
    assert proc.wait(10) == 0
    assert lock_is_free()


def test_hold_answers_75_when_a_run_holds_it(held):
    done = subprocess.run([sys.executable, str(ROOT / "python" / "run_rescrape.py"), "hold"],
                          stdin=subprocess.DEVNULL, capture_output=True, text=True, env=dict(os.environ))
    assert done.returncode == pipeline_lock.EXIT_LOCKED and "locked" not in done.stdout


# --- the paid steps and their one budget ----------------------------------------------------------------------------------------------------------

def set_settings(tmp_path, **values):
    (tmp_path / "ai").mkdir(exist_ok=True)
    (tmp_path / "ai" / "settings.json").write_text(json.dumps({"dailyLimit": 10, "monthlyLimit": 50, **values}))


def paid_calls(fake):
    path = fake.marks / "paid-args.jsonl"
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def order(fake):
    return [(c["step"], c["group"]) for c in paid_calls(fake) if c["step"] != "fit-line"]  # the fit line is a free local step, not a paid pass


def call(fake, step, group):
    return next(c for c in paid_calls(fake) if c["step"] == step and c["group"] == group)


def flag(c, name):
    return c["argv"][c["argv"].index(name) + 1]


PASSES = [("reading", "rank"), ("reading", "rank")]


def test_an_unset_run_limit_sends_nothing_but_the_steps_still_count_what_waits_per_group(fake, tmp_path):
    plan = {"reading:rank": {"waiting": 4, "stopped": "unset"}}
    assert fake.start(FAKE_PAID=json.dumps(plan)).wait(30) == 0
    calls = paid_calls(fake)
    assert order(fake) == PASSES, "counting passes only; engine fill is not started"
    assert not any("--max-usd" in c["argv"] for c in calls), "no limit is passed: the step reads Settings and finds it unset"
    saved = on_disk(RUN_ID)
    assert saved["paid"]["limits"] is None and saved["paid"]["groups"]["all"]["engine"]["stopped"] == "unset" and saved["paid"]["waiting"] == 4
    messages = [i["message"] for i in saved["issues"]]
    assert "Stopped: run limit not set in Settings, 4 ads waiting (reading, down the rank)" in messages
    assert (fake.marks / "scoring-done").exists() and saved["status"] == "waiting", "scoring still ran; ads wait, so it is not shown as plainly finished"


def test_a_step_that_ends_without_its_summary_is_never_a_silent_step(fake, tmp_path):
    assert fake.start(FAKE_PAID_SILENT="1").wait(30) == 0
    saved = on_disk(RUN_ID)
    assert saved["paid"]["groups"]["rank"]["reading"]["stopped"] == "no_report"
    assert "Stopped: the step did not report (reading, down the rank)" in [i["message"] for i in saved["issues"]]
    assert saved["status"] == "waiting" and (fake.marks / "scoring-done").exists()


def test_the_steps_share_one_budget_and_each_gets_the_remainder(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10, allowEngineFill=False)
    plan = {"reading:rank": {"ids": ["a", "b", "c"], "each": 0.1}}
    assert fake.start(FAKE_PAID=json.dumps(plan)).wait(30) == 0
    first, second = calls_of(fake, "reading", "rank")
    assert [flag(first, f) for f in ("--max-usd", "--max-ads")] == ["1.000000", "10"]
    # 0.3 USD and the distinct ads a, b, c are used: the second walk may spend 0.7 and take 7 NEW ads
    assert [flag(second, f) for f in ("--max-usd", "--max-ads")] == ["0.700000", "7"]
    assert second["counted"] == ["a", "b", "c"], "the ads already counted are handed on, so they do not use the ads limit again"
    assert all(c["trigger"] == "manual" for c in paid_calls(fake)), "Re-scrape is manual, whatever automation says"
    saved = on_disk(RUN_ID)
    assert round(saved["paid"]["spentUsd"], 4) == 0.3 and saved["paid"]["ads"] == 3, "the total is measured from the ledger, and an ad counts once"
    assert saved["paid"]["spentUsd"] <= saved["paid"]["limits"]["usd"]
    assert saved["paid"]["groups"]["all"]["engine"]["stopped"] == "engine_not_allowed" and not any(s == "engine" for s, _ in order(fake)), "engine fill is off in Settings"


def test_a_limit_stop_still_scores_and_the_run_is_not_shown_as_plainly_finished(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=2)
    plan = {"reading:rank": {"ids": ["a", "b"], "each": 0.05, "waiting": 5, "stopped": "run_ads"}}
    assert fake.start(FAKE_PAID=json.dumps(plan)).wait(30) == 0
    saved = on_disk(RUN_ID)
    assert (fake.marks / "scoring-done").exists()
    assert saved["status"] == "waiting" and saved["paid"]["waiting"] >= 5
    assert "Stopped: ads-per-run limit, 5 ads waiting (reading, down the rank)" in [i["message"] for i in saved["issues"]]
    assert flag(calls_of(fake, "reading", "rank")[1], "--max-ads") == "0", "the ads limit is used up: the second walk is told so and sends nothing"


def test_a_target_walk_says_how_short_of_the_target_it_is_not_that_ads_wait(fake, tmp_path):
    """The walk's "waiting" is what is still missing to the target (at most the unread ads left): the issue must not read as a queue."""
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=2)
    plan = {"reading:rank": {"ids": ["a", "b"], "each": 0.05, "waiting": 193, "stopped": "run_ads", "target": 200, "inList": 7}}
    assert fake.start(FAKE_PAID=json.dumps(plan)).wait(30) == 0
    messages = [i["message"] for i in on_disk(RUN_ID)["issues"]]
    assert "Stopped: ads-per-run limit, 193 short of the target (reading, down the rank)" in messages
    assert not any("ads waiting (reading, down the rank)" in m for m in messages)


def test_engine_fill_follows_each_group_and_the_scratch_scoring_is_made_only_when_something_changed(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50, allowEngineFill=True)
    plan = {"reading:rank": {"ids": ["n1"], "each": 0.01}}
    assert fake.start(FAKE_PAID=json.dumps(plan)).wait(30) == 0
    assert order(fake) == [*PASSES,
                           ("engine", "new"), ("engine", "existing"), ("engine", "backlog")]
    saved = on_disk(RUN_ID)
    names = [s["name"] for s in saved["steps"]]
    assert names.count("scoring-prepare") == 1, "one scratch scoring: reading the new ad changed what scoring reads, nothing after it did (the free fit line adds none)"
    assert names.index("scoring-prepare") < names.index("scoring") and names[-1] == "scoring"
    engine = call(fake, "engine", "existing")
    assert "--jobs" in engine["argv"] and "scored_jobs.json" not in flag(engine, "--jobs"), "the engine reads the scratch scoring, never scored_jobs.json"
    assert saved["status"] == "ok"


def test_the_job_ops_step_runs_for_new_ads_under_the_shared_budget_and_never_guesses_the_backlog(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10, allowJobopsFit=True)
    plan = {"reading:rank": {"ids": ["n1"], "each": 0.1}, "jobops:new": {"ids": ["n1", "n2"], "each": 0.01, "waiting": 3, "stopped": "run_ads"},
            }
    assert fake.start(FAKE_PAID=json.dumps(plan)).wait(30) == 0
    names = order(fake)
    assert names.index(("jobops", "new")) < names.index(("reading", "rank")), "job-ops first (owner decision 2026-12-02), reading after it"
    assert ("jobops", "existing") not in names, "the existing pass has no job-ops step"
    assert ("jobops", "backlog") not in names, "the Active list cannot be built here (no node): the backlog is never guessed, and the record says so"
    new = call(fake, "jobops", "new")
    assert "--confirm" in new["argv"] and "--rescrape" in new["argv"] and new["trigger"] == "manual"
    assert "scored-for-engine.json" in flag(new, "--scored"), "the scratch scoring (this run's new ads are not in scored_jobs.json yet), never the real list"
    assert "--active-json" not in new["argv"], "a new ad is not filtered by the Active list; the backlog is"
    assert [flag(new, f) for f in ("--max-usd", "--max-ads")] == ["1.000000", "10"], "job-ops is first: the whole budget is still there"
    saved = on_disk(RUN_ID)
    assert saved["paid"]["groups"]["new"]["jobops"]["done"] == 2 and saved["paid"]["groups"]["new"]["jobops"]["waiting"] == 3
    assert saved["paid"]["groups"]["backlog"]["jobops"]["stopped"] == "not_sent"
    assert "Stopped: ads-per-run limit, 3 ads waiting (job-ops fit score, new ads)" in [i["message"] for i in saved["issues"]]
    assert round(saved["paid"]["spentUsd"], 4) == 0.12, "its spend is in the run's total, measured from the ledger"
    reading = call(fake, "reading", "rank")
    assert [flag(reading, f) for f in ("--max-usd", "--max-ads")] == ["0.980000", "8"], "reading gets what job-ops left of the one budget"
    assert saved["status"] == "waiting" and (fake.marks / "scoring-done").exists()


def test_the_job_ops_backlog_pass_runs_with_the_active_list_and_is_skipped_without_one(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10, allowJobopsFit=True)
    active = [{"id": "b1", "group": "strong", "historyState": None, "protectedAd": False, "worked": False, "manualEntry": False, "filtered": False, "closed": False}]
    plan = {"jobops:backlog": {"ids": ["b1"], "each": 0.01}}
    assert fake.start(FAKE_PAID=json.dumps(plan), FAKE_ACTIVE=json.dumps(active)).wait(30) == 0
    names = order(fake)
    assert names.index(("jobops", "new")) < names.index(("jobops", "backlog")), "new ads first, then the Active backlog"
    backlog = call(fake, "jobops", "backlog")
    assert backlog["active"] == active, "the step is handed the Active list the orchestrator built, not a guess"
    assert "scored-for-engine.json" in flag(backlog, "--scored") and "--rescrape" in backlog["argv"]
    saved = on_disk(RUN_ID)
    assert saved["paid"]["groups"]["backlog"]["jobops"]["done"] == 1 and saved["paid"]["groups"]["backlog"]["jobops"]["stopped"] is None


def test_the_job_ops_backlog_pass_without_an_active_list_sends_nothing_and_says_not_sent(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10, allowJobopsFit=True)
    assert fake.start().wait(30) == 0  # no FAKE_ACTIVE: the Active list cannot be built here (no node)
    assert ("jobops", "backlog") not in order(fake) and ("jobops", "new") in order(fake)
    saved = on_disk(RUN_ID)
    assert saved["paid"]["groups"]["backlog"]["jobops"]["stopped"] == "not_sent"
    assert any("job-ops fit score, backlog" in i["message"] for i in saved["issues"]), "never a silent skip"
    assert saved["status"] == "waiting" and (fake.marks / "scoring-done").exists()


def test_the_job_ops_step_sends_nothing_unless_settings_allow_it(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10)
    assert fake.start().wait(30) == 0
    assert not any(step == "jobops" for step, _ in order(fake)), "allowJobopsFit is off: no call, no process"
    saved = on_disk(RUN_ID)
    assert saved["paid"]["groups"]["all"]["jobops"]["stopped"] == "jobops_not_allowed"
    assert saved["status"] == "ok", "a switch that is off is a known state of Settings, not a limit that left ads waiting"


def test_a_failing_paid_step_makes_the_run_partial_and_scoring_still_runs(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10)
    (tmp_path / "fake_paid.py").write_text("import sys\nsys.exit(3)\n")
    assert fake.start().wait(30) == 0
    saved = on_disk(RUN_ID)
    assert (fake.marks / "scoring-done").exists() and saved["status"] == "partial"
    assert any("reading failed with exit code 3" in i["message"] for i in saved["issues"])


# --- job-ops first: the fit line (owner decision 2026-12-02) ---------------------------------------------------------------------


def calls_of(fake, step, group=None):
    lines = [json.loads(line) for line in (fake.marks / "paid-args.jsonl").read_text().splitlines()]
    return [c for c in lines if c["step"] == step and (group is None or c["group"] == group)]


def test_reading_gets_only_the_ads_at_or_above_the_fit_line(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50, allowJobopsFit=True, minFitScore=64)
    plan = {"reading:rank": {"ids": ["n1"], "each": 0.01, "below": 3}}
    assert fake.start(FAKE_PAID=json.dumps(plan), FAKE_FIT_IDS=json.dumps(["n1", "b1"])).wait(30) == 0
    fit = calls_of(fake, "fit-line")
    assert len(fit) == 2 and {flag(c, "--min-fit-score") for c in fit} == {"64"}, "the line is Settings minFitScore, read at run time"
    assert calls_of(fake, "reading", "rank")[0]["only"] == ["n1", "b1"], "reading is limited to the ads at or above the line"
    assert not calls_of(fake, "classification"), "classification is retired"
    saved = on_disk(RUN_ID)
    assert saved["paid"]["fitLine"]["rank"] == {"line": 64, "applied": True, "scored": 7, "atOrAbove": 2}
    assert saved["paid"]["groups"]["rank"]["reading"]["belowLine"] == 3
    assert saved["paid"]["waiting"] == 0, "an ad under the line is not waiting"


def test_the_fit_line_is_made_before_each_reading_walk_after_the_job_ops_pass(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50, allowJobopsFit=True)
    assert fake.start(FAKE_FIT_IDS=json.dumps([])).wait(30) == 0
    saved = on_disk(RUN_ID)
    names = [s["name"] for s in saved["steps"]]
    assert names.count("fit-line") == 2
    first, second = [i for i, n in enumerate(names) if n == "fit-line"]
    readings = [i for i, n in enumerate(names) if n == "reading"]
    assert names.index("jobops") < first < readings[0] and first < second < readings[1], "new ads: job-ops, line, reading walk; then the backlog the same"
    assert names.count("scoring-prepare") == 1, "one scratch scoring before job-ops and none after reading when the engine is off"
    assert saved["paid"]["fitLine"]["rank"]["atOrAbove"] == 0


def test_with_job_ops_off_the_stored_scores_still_gate_reading(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50)  # allowJobopsFit is off, but answers already stored count: the line is free and sends nothing
    assert fake.start(FAKE_FIT_IDS=json.dumps(["n1"])).wait(30) == 0
    assert calls_of(fake, "fit-line"), "the fit line is a free local step: it runs on the stored answers"
    assert not calls_of(fake, "jobops"), "job-ops itself sends nothing while Settings keep it off"
    assert all(c["only"] == ["n1"] for c in calls_of(fake, "reading")), "reading is limited to the stored scores at or above the line"


def test_with_no_stored_scores_reading_reads_nothing(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50)  # no FAKE_FIT_IDS: the fit-line step reports that it applied no line
    assert fake.start().wait(30) == 0
    assert all("--no-fit-line" in c["argv"] for c in calls_of(fake, "reading")), "reading has no score to gate on, so it reads nothing"
    saved = on_disk(RUN_ID)
    assert saved["paid"]["fitLine"]["rank"]["applied"] is False


def test_a_fit_line_step_that_wrote_no_ids_applies_no_line(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50, allowJobopsFit=True)
    assert fake.start().wait(30) == 0  # the fake prints applied=false: no profile, no model or no stored answers
    assert all(c["only"] is None for c in calls_of(fake, "reading"))
    assert on_disk(RUN_ID)["paid"]["fitLine"]["rank"]["applied"] is False


def test_a_big_backlog_cannot_use_up_the_budget_before_the_new_ads_are_read(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=0.20, runLimitAds=50, allowJobopsFit=True)
    active = [{"id": f"b{i}", "group": "strong", "historyState": None, "protectedAd": False, "worked": False, "manualEntry": False, "filtered": False, "closed": False} for i in range(5)]
    plan = {"jobops:new": {"ids": ["n1", "n2"], "each": 0.01}, "reading:rank": {"ids": ["n1"], "each": 0.02},
            "jobops:backlog": {"ids": [f"b{i}" for i in range(5)], "each": 0.05, "waiting": 900, "stopped": "run_usd"}}
    assert fake.start(FAKE_PAID=json.dumps(plan), FAKE_ACTIVE=json.dumps(active), FAKE_FIT_IDS=json.dumps(["n1"])).wait(30) == 0
    names = order(fake)
    assert names.index(("reading", "rank")) < names.index(("jobops", "backlog")), "every step of the new ads ran before the backlog was scored"
    assert flag(call(fake, "jobops", "backlog"), "--max-usd") == "0.160000", "the backlog only gets what the new ads left of the one budget"


def test_reading_walks_to_the_target_from_settings_and_the_two_walks_share_the_safety_cap(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=5.0, runLimitAds=50, allowJobopsFit=True, matchTarget=7)
    plan = {"reading:rank": {"ids": ["n1", "n2"], "each": 0.01}}
    assert fake.start(FAKE_PAID=json.dumps(plan), FAKE_FIT_IDS=json.dumps(["n1"])).wait(30) == 0
    first, second = calls_of(fake, "reading", "rank")
    assert flag(first, "--target") == "7" and "--rank-ids" in first["argv"]
    assert int(flag(second, "--walk-cap")) == int(flag(first, "--walk-cap")) - 2
    assert "--qualify" not in first["argv"], "candidate data is not sent while matching is off in Settings"
    assert on_disk(RUN_ID)["paid"]["groups"]["rank"]["reading"]["done"] == 2, "the second walk adds to the first, it does not replace it"


# --- scheduled runs (owner brief 2026-12-15) -----------------------------------------------------------------------------------------------------------

SCHEDULED = ("--trigger", "scheduled", "--schedule-id", "sch-1", "--scheduled-at", "2026-12-16T06:00:00+00:00")


def test_a_scheduled_run_is_the_same_run_with_the_trigger_scheduled_and_its_identity(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10)
    assert fake.start(args=("--providers", "serbia", *SCHEDULED)).wait(30) == 0
    saved = on_disk(RUN_ID)
    assert saved["trigger"] == "scheduled" and saved["status"] in ("ok", "waiting") and saved["runType"] == "full"
    assert saved["schedule"] == {"id": "sch-1", "scheduledAt": "2026-12-16T06:00:00+00:00"}
    assert [e for e in events_of(saved) if e["type"] == "run_start"][0]["trigger"] == "scheduled"
    assert order(fake) == PASSES, "the same passes in the same order as a manual run"
    assert {c["trigger"] for c in paid_calls(fake) if c["trigger"]} <= {"manual"}, "the AI gate trigger stays manual: the automation switch is not read"
    assert lock_is_free()


def test_a_scheduled_run_needs_its_schedule_id_and_time(fake):
    assert run_rescrape.main(["start", "--run-id", "x2", "--providers", "serbia", "--trigger", "scheduled"]) == 2
    assert run_rescrape.main(["start", "--run-id", "x2", "--providers", "serbia", "--trigger", "scheduled", "--schedule-id", "bad id!", "--scheduled-at", "t"]) == 2
    assert on_disk("x2") is None


def test_used_up_paid_budget_with_the_free_option_runs_the_free_steps_only_and_says_so(fake, tmp_path):
    set_settings(tmp_path, dailyLimit=0.5, monthlyLimit=50, runLimitUsd=1.0, runLimitAds=10)
    now = datetime.now(timezone.utc).isoformat()
    seed(tmp_path, "ledger", {"lines": [{"type": "call", "id": "c1", "ts": now, "feature": "jobops-fit", "provider": "openai", "model": "m", "class": "paid", "decision": "allowed", "cost": 0.6}]})
    assert fake.start(args=("--providers", "serbia", *SCHEDULED, "--when-budget-used-up", "free")).wait(30) == 0
    assert paid_calls(fake) == [], "no paid pass and no scratch scoring for one"
    assert (fake.marks / "discovery-done").exists() and (fake.marks / "scoring-done").exists(), "discovery and the real scoring still ran"
    saved = on_disk(RUN_ID)
    assert saved["schedule"]["freeOnly"] == "daily" and saved["status"] == "waiting"
    messages = [i["message"] for i in saved["issues"]]
    assert "Paid budget used up: paid steps skipped" in messages and "Stopped: daily AI budget (reading)" in messages
    assert saved["paid"]["groups"]["all"]["reading"]["stopped"] == "daily" and saved["paid"]["groups"]["all"]["jobops"]["stopped"] == "daily"
    assert [e.get("reason") for e in events_of(saved) if e["type"] == "step_skipped" and e.get("step") == "reading"] == ["paid_budget_used_up"]


def test_used_up_paid_budget_without_the_free_option_skips_the_whole_run_with_the_reason(fake, tmp_path):
    set_settings(tmp_path, dailyLimit=10, monthlyLimit=50)
    seed(tmp_path, "ledger", {"lines": [{"type": "call", "id": "c1", "ts": datetime.now(timezone.utc).isoformat(), "feature": "jobops-fit", "provider": "openai", "model": "m", "class": "paid", "decision": "allowed", "cost": 60}]})
    assert fake.start(args=("--providers", "serbia", *SCHEDULED, "--when-budget-used-up", "skip")).wait(30) == 0  # the month is used up (60 >= 50)
    saved = on_disk(RUN_ID)
    assert saved["status"] == "skipped" and saved["schedule"]["skipReason"] == "budget_used_up" and saved["finishedAt"]
    assert "Scheduled run skipped — the paid budget is used up." in [i["message"] for i in saved["issues"]]
    assert not (fake.marks / "discovery-started").exists() and not (fake.marks / "scoring-done").exists() and paid_calls(fake) == []
    assert lock_is_free()


def test_process_pending_is_fully_paid_so_a_used_up_budget_skips_it_even_with_the_free_option(fake, tmp_path):
    set_settings(tmp_path, dailyLimit=0, monthlyLimit=50)  # a limit of 0 counts as used up: no paid call could go
    assert fake.start(args=("--mode", "pending", *SCHEDULED, "--when-budget-used-up", "free")).wait(30) == 0
    saved = on_disk(RUN_ID)
    assert saved["status"] == "skipped" and saved["schedule"]["skipReason"] == "budget_used_up_pending" and saved["runType"] == "pending"
    assert paid_calls(fake) == [] and not (fake.marks / "scoring-done").exists()


def test_a_budget_that_is_not_used_up_runs_in_full_with_both_options(fake, tmp_path):
    set_settings(tmp_path, runLimitUsd=1.0, runLimitAds=10)  # daily 10, monthly 50, nothing spent
    for option in ("free", "skip"):
        run_id = f"b{option}"
        assert fake.start(run_id=run_id, args=("--providers", "serbia", *SCHEDULED, "--when-budget-used-up", option)).wait(30) == 0
        saved = on_disk(run_id)
        assert saved["status"] in ("ok", "waiting") and "freeOnly" not in saved["schedule"] and "skipReason" not in saved["schedule"]
    assert order(fake) == PASSES * 2


def test_the_gate_says_used_up_from_the_spent_cost_and_counts_a_zero_limit(tmp_path, monkeypatch):
    import ai_gate  # noqa: PLC0415
    base = {"dailyLimit": 5, "monthlyLimit": 20}
    monkeypatch.setattr(ai_gate, "totals", lambda now=None, settings=None: {"today": {"cost": 4.99}, "thisMonth": {"cost": 19.0}})
    assert ai_gate.budget_used_up(base) is None
    monkeypatch.setattr(ai_gate, "totals", lambda now=None, settings=None: {"today": {"cost": 5.0}, "thisMonth": {"cost": 5.0}})
    assert ai_gate.budget_used_up(base) == "daily"
    monkeypatch.setattr(ai_gate, "totals", lambda now=None, settings=None: {"today": {"cost": 1.0}, "thisMonth": {"cost": 20.0}})
    assert ai_gate.budget_used_up(base) == "monthly"
    monkeypatch.setattr(ai_gate, "totals", lambda now=None, settings=None: {"today": {"cost": 0.0}, "thisMonth": {"cost": 0.0}})
    assert ai_gate.budget_used_up({"dailyLimit": 0, "monthlyLimit": 20}) == "daily"


def test_record_skip_writes_a_finished_skipped_record_without_the_lock_and_refuses_an_unknown_reason(held):
    args = ["record-skip", "--run-id", "sk1", "--reason", "manual_active", "--schedule-id", "sch-1", "--scheduled-at", "2026-12-16T06:00:00+00:00", "--schedule-name", "Morning"]
    assert run_rescrape.main(args) == 0, "it takes no lock: it works while a run holds it"
    saved = on_disk("sk1")
    assert saved["status"] == "skipped" and saved["trigger"] == "scheduled" and saved["finishedAt"] and "orchestrator" not in saved
    assert saved["schedule"] == {"id": "sch-1", "scheduledAt": "2026-12-16T06:00:00+00:00", "name": "Morning", "skipReason": "manual_active"}
    assert [i["message"] for i in saved["issues"]] == ["Scheduled run skipped — a manual run is active."]
    assert run_rescrape.main([*args[:4], "made_up", *args[5:]]) == 2 and on_disk("sk1")["schedule"]["skipReason"] == "manual_active"
    assert run_rescrape.main(["record-skip", "--run-id", "sk3", "--reason", "same_time", "--schedule-id", "x y", "--scheduled-at", "t"]) == 2


def test_every_skip_reason_has_a_text_that_starts_the_same_way():
    assert set(run_rescrape.skip_reasons()) >= {"manual_active", "pending_active", "scheduled_active", "same_time", "budget_used_up", "budget_used_up_pending"}
    assert all(text.startswith("Scheduled run skipped — ") and text.endswith(".") for text in run_rescrape.skip_reasons().values())


def test_a_free_steps_only_skip_reaches_the_protected_ads_audit_as_the_known_budget_reason():
    """Owner standing rule 2026-12-08: an Applied, Saved or Keep ad a step leaves unread is shown on Activity with a reason. The free-only mode's skip is recorded as the
    daily or monthly stop code, which the audit already turns into the reason `budget` (no new code, so `run-history.js` and `runView.js` already have its words)."""
    import protected_audit  # noqa: PLC0415
    for code in ("daily", "monthly"):
        groups = {"all": {"reading": {"stopped": code}, "jobops": {"stopped": code}}}
        assert protected_audit._step_reason("reading", groups, False) == "budget"
        assert protected_audit._step_reason("jobops", groups, False) == "budget"
