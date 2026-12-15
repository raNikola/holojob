"""Pytest path setup for Holojob Python modules."""

import contextlib
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]

import real_data_guard  # noqa: E402

real_data_guard.install()  # from here on, any access to the real data folder raises (see real_data_guard.py)

# Module-level path constants (`KEPT_PATH = DATA / "jobs" / ...`) are fixed when a module is imported, before any fixture runs. So the
# session already has a data folder of its own at import time (one per xdist worker); each test then gets a fresh one on top (below).
import atexit  # noqa: E402
import shutil  # noqa: E402
import tempfile  # noqa: E402

_SESSION_DATA = tempfile.mkdtemp(prefix="holojob-test-data-")
os.environ["HOLOJOB_DATA_DIR"] = _SESSION_DATA
atexit.register(shutil.rmtree, _SESSION_DATA, ignore_errors=True)

DATA_SKELETON = ("profile", "intelligence", "jobs", "config", "analytics", "ai", "cache", "applications")


def pytest_sessionstart(session):
    session.config._real_data_before = real_data_guard.fingerprint()


def pytest_sessionfinish(session, exitstatus):
    """Fail the run when a test changed the owner's real profile, intelligence or applications (see real_data_guard.py)."""
    before = getattr(session.config, "_real_data_before", None)
    if before is None:
        return
    moved = real_data_guard.changes(before, real_data_guard.fingerprint())
    if moved:
        print("\nREAL DATA CHANGED DURING THE TEST RUN (a test must use a temp directory; if you saved the profile in the app meanwhile, run again):")
        for line in moved:
            print(f"  {line}")
        session.exitstatus = pytest.ExitCode.TESTS_FAILED

# Insert in reverse so job_scoring (last) wins import precedence over resume_generator.
for sub in ("job_import", "llm", "job_discovery", "resume_generator", "job_scoring", "cv_analysis"):
    path = ROOT / "python" / sub
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

# match_engine is a package: python/ itself goes last, so none of its folders
# shadows a flat module above.
if str(ROOT / "python") not in sys.path:
    sys.path.append(str(ROOT / "python"))


@pytest.fixture(autouse=True)
def _no_jobdrop_worker(monkeypatch):
    """No test starts the JobDrop worker (it would search LinkedIn): the environment is "not found" unless a test points it at a fake."""
    monkeypatch.setenv("HOLOJOB_JOBDROP_PYTHON", "/nonexistent/jobdrop-python")


@pytest.fixture(autouse=True)
def _requirement_frames_in_tmp(tmp_path, monkeypatch):
    """No test reads or writes the server's data/cache/requirement-frames.json."""
    import requirement_frames

    monkeypatch.setattr(requirement_frames, "FRAMES_PATH", tmp_path / "requirement-frames.json")


@pytest.fixture(autouse=True)
def _competency_files_in_tmp(tmp_path, monkeypatch):
    """No test reads or writes the server's learned aliases or remap table."""
    import competency_mapping

    monkeypatch.setattr(competency_mapping, "ALIASES_PATH", tmp_path / "competency-aliases.json")
    monkeypatch.setattr(competency_mapping, "REMAP_PATH", tmp_path / "requirement-remap.json")
    from match_engine import fit2

    monkeypatch.setattr(fit2, "LEARNED_ALIASES_PATH", tmp_path / "competency-aliases.json")


@pytest.fixture(autouse=True)
def _fit_store_in_tmp(tmp_path, monkeypatch):
    """The fit assessment's answer store (2026-11-30) never resolves to the real data dir in a test: every scoring path reads it when it exists."""
    import fit_assess
    monkeypatch.setattr(fit_assess, "store_path", lambda: tmp_path / "fit-assessments.json")


@pytest.fixture(autouse=True)
def _ai_gate_in_tmp(tmp_path, monkeypatch):
    """No test reads the server's AI budget settings or writes its usage ledger."""
    monkeypatch.setenv("HOLOJOB_AI_DIR", str(tmp_path / "ai"))
    monkeypatch.delenv("HOLOJOB_AI_PRICING", raising=False)
    # Set, not deleted, so teardown also removes what enrich_jobs.main() writes into os.environ.
    monkeypatch.setenv("HOLOJOB_AI_TRIGGER", "manual")


@pytest.fixture(autouse=True)
def _no_real_active_list(monkeypatch):
    """No test builds the real Active list: that runs Node over the server's data. A test of the backlog pass hands in its own rows."""
    import backlog_rows

    monkeypatch.setattr(backlog_rows, "active_rows", lambda *a, **k: None)


@pytest.fixture(autouse=True)
def _ai_selection_in_tmp(tmp_path, monkeypatch):
    """No test reads the server's data/config/ai-settings.json. By default nothing is selected, so a call refuses."""
    monkeypatch.setenv("HOLOJOB_AI_SELECTION", str(tmp_path / "config" / "ai-settings.json"))
    monkeypatch.delenv("HOLOJOB_LLM_PROVIDER", raising=False)


@pytest.fixture(autouse=True)
def _source_settings_in_tmp(tmp_path, monkeypatch):
    """No test reads the server's data/config/sources.json: every opt-in source starts off."""
    monkeypatch.setenv("HOLOJOB_SOURCES", str(tmp_path / "config" / "sources.json"))


@pytest.fixture(autouse=True)
def _watchlist_and_regional_rules_in_tmp(tmp_path, monkeypatch):
    """No test reads the server's data/config/watchlist.json or regional-rules.json: nothing is watched and the default rules apply."""
    monkeypatch.setenv("HOLOJOB_WATCHLIST", str(tmp_path / "config" / "watchlist.json"))
    monkeypatch.setenv("HOLOJOB_REGIONAL_RULES", str(tmp_path / "config" / "regional-rules.json"))
    monkeypatch.setenv("HOLOJOB_BOARD_HEALTH", str(tmp_path / "jobs" / "board_health.json"))
    monkeypatch.setenv("HOLOJOB_MUTES", str(tmp_path / "config" / "company-mutes.json"))


@pytest.fixture(autouse=True)
def _run_log_in_tmp(tmp_path, monkeypatch):
    """No test writes the server's data/analytics/runs/."""
    monkeypatch.setenv("HOLOJOB_ANALYTICS_DIR", str(tmp_path / "analytics"))


@pytest.fixture(autouse=True)
def _pipeline_lock_in_tmp(tmp_path, monkeypatch):
    """No test takes the server's data/jobs/.pipeline.lock, and none inherits a lock handed down by a run."""
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "pipeline.lock"))
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)


@pytest.fixture(autouse=True)
def _manual_jobs_in_tmp(tmp_path, monkeypatch):
    """No test reads the owner's data/jobs/manual_jobs.json: a scoring run merges that file in, which changes what it scores and sends."""
    import manual_jobs

    monkeypatch.setattr(manual_jobs, "MANUAL_PATH", tmp_path / "jobs" / "manual_jobs.json")


@pytest.fixture(autouse=True)
def _secret_store_in_tmp(tmp_path, monkeypatch):
    """No test reads the server's data/secrets/, and no key from the host shell reaches a test."""
    monkeypatch.setenv("HOLOJOB_SECRETS_DIR", str(tmp_path / "secrets"))
    for name in ("OPENAI_API_KEY", "OPENROUTER_API_KEY", "DEEPSEEK_API_KEY", "GROQ_API_KEY", "LLM_API_KEY",
                 "ANTHROPIC_API_KEY", "OPENAI_BASE_URL", "OPENROUTER_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    import secret_store

    monkeypatch.setattr(secret_store, "_masked", set())


class _ScopedMonkeyPatch(pytest.MonkeyPatch):
    """`undo()` here would also undo every isolation fixture below (the temp data folder, the pipeline lock, the run log): the rest of
    the test then took the REAL pipeline lock and wrote the real run log. Two xdist workers did that at once, and the loser failed with
    "A job run is in progress": the two flaky tests of TECH_DEBT TD-06. A test that wants to take back its own patches uses
    `with monkeypatch.context() as patch:`."""

    @contextlib.contextmanager
    def context(self):
        patch = pytest.MonkeyPatch()  # a plain one: its own undo() is the whole point of `context()`
        try:
            yield patch
        finally:
            patch.undo()

    def undo(self):
        if getattr(self, "_teardown", False):
            return super().undo()
        raise AssertionError("monkeypatch.undo() also undoes the isolation fixtures; use `with monkeypatch.context() as patch:` for patches a test takes back")


@pytest.fixture
def monkeypatch():
    patch = _ScopedMonkeyPatch()
    yield patch
    patch._teardown = True
    patch.undo()


@pytest.fixture(autouse=True)
def holojob_data_dir(tmp_path_factory, monkeypatch):
    """Each test gets its own, empty data folder (synthetic content only: `seed_synthetic_data` copies the tracked examples) and the
    code is told to use it. Nothing in a test may resolve to the real data/: the audit hook refuses it, and a refusal that the code
    swallowed (`except Exception: pass`) still fails the test here, at teardown."""
    data = tmp_path_factory.mktemp("holojob-data")
    for name in DATA_SKELETON:
        (data / name).mkdir(mode=0o700)
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(data))
    monkeypatch.setenv("HOLOJOB_CONFIG_DIR", str(data / "config"))  # an import that set it to the real folder once leaked into every later test of the worker
    # A Python process the test starts gets the same guard (tests/python/guard_site/sitecustomize.py).
    monkeypatch.setenv("HOLOJOB_TEST_GUARD", "1")
    guard_site = str(Path(__file__).resolve().parent / "guard_site")
    monkeypatch.setenv("PYTHONPATH", os.pathsep.join(filter(None, [guard_site, os.environ.get("PYTHONPATH")])))
    before = len(real_data_guard.VIOLATIONS)
    yield data
    swallowed = real_data_guard.VIOLATIONS[before:]
    assert not swallowed, f"this test reached the real data folder (a refusal was swallowed by the code): {swallowed}"


def seed_synthetic_data(data: Path) -> None:
    """The tracked, synthetic examples (data/examples) under the names the code reads. Never copies anything else."""
    import shutil

    examples = ROOT / "data" / "examples"
    shutil.copyfile(examples / "candidate-profile.example.json", data / "profile" / "candidate-profile.json")
    shutil.copyfile(examples / "candidate-intelligence.example.json", data / "intelligence" / "candidate-intelligence.json")
    shutil.copyfile(examples / "scored_jobs.example.json", data / "jobs" / "scored_jobs.json")


def fail_replacing(monkeypatch, target):
    """Make the rename onto `target` fail, and only that one, so no other write can be what the test sees fail.
    Returns the names of the temp files it was asked to rename, which proves the write went through a temp file."""
    import os
    from pathlib import Path

    real_replace, temps = os.replace, []

    def replace(src, dst, **kwargs):
        if Path(dst) == Path(target):
            assert Path(src).exists()
            temps.append(Path(src).name)
            raise OSError("disk full")
        return real_replace(src, dst, **kwargs)

    monkeypatch.setattr(os, "replace", replace)
    return temps


def write_secret_store(tmp_path, entries, mode=0o600):
    """Write data/secrets/ai.json the way the Node store would (directory 700, file 600 unless told otherwise)."""
    import json
    import os

    directory = tmp_path / "secrets"
    directory.mkdir(parents=True, exist_ok=True)
    os.chmod(directory, 0o700)
    path = directory / "ai.json"
    path.write_text(json.dumps(entries))
    os.chmod(path, mode)
    return path


def select_provider(tmp_path, monkeypatch, provider="openai", model="test-model", **extra):
    """Write a provider selection the way Settings would (the same file the Node path reads)."""
    import json

    path = tmp_path / "config" / "ai-settings.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"provider": provider, "model": model, **extra}))
    monkeypatch.setenv("HOLOJOB_AI_SELECTION", str(path))
    return path


@pytest.fixture(autouse=True)
def _no_real_model_call(monkeypatch):
    """Tripwire: a test that reaches a real provider or the claude CLI fails, unless it patched the call itself."""
    import subprocess

    import requests

    def no_post(*args, **kwargs):
        raise AssertionError(f"a test made a real HTTP POST: {args[:1]}")

    real_run = subprocess.run

    def guarded_run(args, *rest, **kwargs):
        first = args[0] if isinstance(args, (list, tuple)) and args else args
        if str(first).rsplit("/", 1)[-1] == "claude":
            raise AssertionError("a test ran the claude CLI")
        return real_run(args, *rest, **kwargs)

    monkeypatch.setattr(requests, "post", no_post)
    monkeypatch.setattr(subprocess, "run", guarded_run)


def permissive_ai_budget(tmp_path, monkeypatch, *, price=1.0, daily=1000, monthly=10000, **extra):
    """Settings and a price table under which a paid test call is allowed (for tests of the call itself)."""
    import json

    ai = tmp_path / "ai"
    ai.mkdir(parents=True, exist_ok=True)
    (ai / "settings.json").write_text(json.dumps({"dailyLimit": daily, "monthlyLimit": monthly, **extra}))
    providers = ("openai", "deepseek", "openrouter", "groq", "claude-code", "custom")
    pricing = tmp_path / "pricing.json"
    pricing.write_text(json.dumps({"currency": "USD", "entries": [
        {"provider": "ollama", "model": "*", "class": "local", "inputPerMTok": 0, "outputPerMTok": 0,
         "source": "test", "checkedAt": "2026-10-29"},
        *({"provider": name, "model": "*", "class": "paid", "inputPerMTok": price, "outputPerMTok": price,
           "source": "test", "checkedAt": "2026-10-29"} for name in providers),
    ]}))
    monkeypatch.setenv("HOLOJOB_AI_PRICING", str(pricing))
    return ai


@pytest.fixture
def open_ai_budget(tmp_path, monkeypatch):
    """For tests of the work around a model call, not of the gate: paid calls priced and allowed, automation on."""
    return permissive_ai_budget(tmp_path, monkeypatch, automation={"enabled": True})


def pytest_configure(config):
    config.addinivalue_line(
        "markers", "network: hits a live third-party site; skipped when unreachable"
    )
    config.addinivalue_line(
        "markers", "slow: takes about a second or more (real subprocess kills, parallel processes); the fast pre-push tier skips it, the full tier runs it"
    )


@pytest.fixture(autouse=True)
def _discovery_settings_are_isolated(tmp_path_factory, monkeypatch):
    """No test reads the owner's discovery config, search state or harvested boards, and none sleeps between searches.

    The config file is a temp one with the pauses at 0; the modules that read `data/jobs/*` get a temp root."""
    folder = tmp_path_factory.mktemp("discovery-isolated")
    config = folder / "discovery.json"
    config.write_text('{"pauseBetweenSearchesSec": 0, "rateLimitRetryPauseSec": 0, "linkedinExtraLocations": []}', encoding="utf-8")  # the search-only places are tested on their own
    monkeypatch.setenv("HOLOJOB_DISCOVERY_CONFIG", str(config))
    import board_harvest

    monkeypatch.setattr(board_harvest, "ROOT", folder)
    try:
        from providers import jobspy_provider
    except ImportError:  # an environment without the provider's dependencies: nothing to isolate
        return
    monkeypatch.setattr(jobspy_provider, "ROOT", folder)
