"""Stage 7 (docs/plans/sqlite-stage7.md): a retired store never reads or writes its JSON file in normal operation, and the way back still works from the database."""

import json
import re
from pathlib import Path

import pytest

from seed_store import seed
from storage import cutover, job_state_repo, ledger_repo, porting_cli, storage_config, wal_guard

ROOT = Path(__file__).resolve().parents[2]

STATE = {"version": 1, "updatedAt": "2026-12-01T00:00:00Z", "jobs": {"url:https://x/1": {"jobId": "j1", "status": "saved", "statusAt": None, "keep": True}}}
DOCS = {}  # flag name -> a small document of that store
DOCS["paid_fit3"] = {"entries": {}}
DOCS["paid_jobops"] = {"entries": {}}
DOCS["paid_qualification"] = {"entries": {}}
DOCS["manual_jobs"] = {"jobs": []}
DOCS["scored_jobs"] = {"jobs": []}
DOCS["filtered_ads"] = {"ads": {}}
DOCS["job_history"] = {"version": 1, "jobs": {}}
SOURCES = {"job_state": "job_state", "ai_ledger": "ledger", "application_settings": "application_settings", "applications": "applications", "paid_fit3": "paid_fit3", "paid_jobops": "paid_jobops", "paid_qualification": "paid_qualification", "manual_jobs": "manual", "scored_jobs": "scored", "filtered_ads": "filtered", "job_history": "history"}  # flag name -> porting name of every retired store


@pytest.fixture(autouse=True)
def lock(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "pipeline.lock"))


def test_every_retired_store_is_covered_here():
    assert set(SOURCES) == set(storage_config.RETIRED)


def test_a_file_that_was_never_cut_over_is_refused_and_left_alone(tmp_path):
    file = tmp_path / storage_config.RETIRED["job_state"]
    file.parent.mkdir(parents=True)
    file.write_text(json.dumps(STATE))
    with pytest.raises(storage_config.StorageNotReady, match="cutover job_state"):
        job_state_repo.load(tmp_path)
    assert file.read_text() == json.dumps(STATE) and not storage_config.database_path(tmp_path).exists()


def test_a_fresh_instance_reads_empty_without_creating_a_database(tmp_path):
    assert job_state_repo.load(tmp_path)["jobs"] == {}
    assert not storage_config.database_path(tmp_path).exists()


def test_cutover_after_a_rollback_and_rollback_from_the_database_alone(tmp_path):
    seed(tmp_path, "job_state", STATE)
    storage_config.set_backend(tmp_path, "job_state", "sqlite")
    file = tmp_path / storage_config.RETIRED["job_state"]
    assert cutover.rollback_check(tmp_path, "job_state")["verified"]["ok"]
    assert not file.exists()
    cutover.rollback(tmp_path, "job_state")
    assert json.loads(file.read_text()) == STATE and storage_config.backend(tmp_path, "job_state") == "json"
    cutover.cutover(tmp_path, "job_state")
    assert job_state_repo.load(tmp_path) == STATE


def test_a_cutover_never_empties_a_database_that_has_no_file_to_import(tmp_path):
    seed(tmp_path, "job_state", STATE)
    with pytest.raises(cutover.CutoverRefused, match="would empty it"):
        cutover.cutover(tmp_path, "job_state", allow_missing=True)


# A read or write call on a line (or a path handed to one) that names a retired store's file. `porting` is the one reader and writer (cutover, export, rollback).
OPEN = re.compile(r"read_text|write_text|read_bytes|write_bytes|readFileSync|writeFileSync|\bopen\(|load_json\(|\bread\(")


def _names(rel: str) -> re.Pattern:
    """The file as code spells it: by name, or for a name other folders also use (`settings.json`), only beside its own folder."""
    folder, name = rel.split("/")
    if name != "settings.json":
        return re.compile(re.escape(name))
    return re.compile(rf"{folder}[^\n]*{re.escape(name)}")


def test_no_code_outside_porting_opens_a_retired_file():
    patterns = [_names(rel) for rel in storage_config.RETIRED.values()]
    offenders = []
    for base in ("python", "scripts", "src"):
        for path in (ROOT / base).rglob("*"):
            if path.suffix not in (".py", ".js", ".mjs") or path.name == "porting.py" or "node_modules" in path.parts:
                continue
            for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                code = "" if line.lstrip().startswith("*") else line.split("#")[0].split("//")[0]
                if any(p.search(code) for p in patterns) and OPEN.search(code) and not path.name.startswith(("measure_node_busy", "measure_recalc_commit")):  # both seed a temp folder, then cut it over
                    offenders.append(f"{path.relative_to(ROOT)}:{number}")
    assert not offenders


LEDGER = [{"type": "call", "id": "c1", "ts": "2026-12-01T00:00:00Z", "decision": "allowed", "cost": 0.5}]


def test_the_ledger_goes_back_to_its_file_and_in_again(tmp_path):
    seed(tmp_path, "ledger", {"lines": LEDGER})
    storage_config.set_backend(tmp_path, "ai_ledger", "sqlite")
    assert cutover.rollback_check(tmp_path, "ai_ledger")["verified"]["ok"]
    cutover.rollback(tmp_path, "ai_ledger")
    file = tmp_path / storage_config.RETIRED["ai_ledger"]
    assert [json.loads(line) for line in file.read_text().splitlines()] == LEDGER
    cutover.cutover(tmp_path, "ai_ledger")
    assert [json.loads(line) for line in ledger_repo.lines(tmp_path)] == LEDGER


@pytest.mark.parametrize("flags", [{}, {"job_state": "json"}, {"job_state": "sqlite", "ai_ledger": "json"}, {"job_state": "sqlite", "ai_ledger": "sqlite"}],
                         ids=["no flags", "one on json", "mixed", "all on sqlite"])
def test_the_deploy_step_brings_every_retired_store_to_sqlite_whatever_its_state(tmp_path, monkeypatch, flags):
    monkeypatch.setattr(wal_guard, "check", lambda *a, **k: None)
    for name, value in flags.items():
        if value == "sqlite":
            seed(tmp_path, SOURCES[name], {"job_state": STATE, "ai_ledger": {"lines": LEDGER}}.get(name, DOCS.get(name, {"version": 1, "applications": {}})))
        else:
            file = tmp_path / storage_config.RETIRED[name]
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("".join(json.dumps(r) + "\n" for r in LEDGER) if name == "ai_ledger" else json.dumps(STATE if name == "job_state" else DOCS.get(name, {"version": 1, "applications": {}})))
        storage_config.set_backend(tmp_path, name, value)
    cutover.cutover_retired(tmp_path)
    assert {storage_config.backend(tmp_path, name) for name in storage_config.RETIRED} == {"sqlite"}
    assert job_state_repo.load(tmp_path)["jobs"] == (STATE["jobs"] if "job_state" in flags else {})
    assert len(ledger_repo.lines(tmp_path)) == (1 if "ai_ledger" in flags else 0)


def test_the_database_is_checked_without_any_json_file(tmp_path):
    seed(tmp_path, "job_state", STATE)
    storage_config.set_backend(tmp_path, "job_state", "sqlite")
    report = porting_cli.verify_database(tmp_path)
    assert report["ok"] and report["stores_checked"] == ["job_state"]
    assert not list((tmp_path / "db").glob(".verify-*"))


def test_cutover_retired_brings_the_profile_and_the_owner_data_to_the_database_once(tmp_path):
    from storage import candidate_repo
    data = tmp_path / "data"
    (data / "profile").mkdir(parents=True)
    profile = data / "profile/candidate-profile.json"
    profile.write_text('{"name": "Fictional"}')
    with pytest.raises(storage_config.StorageNotReady, match="candidate_cutover"):
        candidate_repo.enabled(data)  # files without the flag: refused until copied in
    done = cutover.cutover_retired(data)["stores"]
    assert done["candidate_data"] == done["ad_owner_data"] == "flag set"
    assert storage_config.backend(data, "candidate_data") == storage_config.backend(data, "ad_owner_data") == "sqlite"
    assert candidate_repo.rows(data)["profile"]["body"] == profile.read_text() == '{"name": "Fictional"}'
    assert cutover.cutover_retired(data)["stores"]["candidate_data"] == "already master"


def test_the_deploy_step_does_not_copy_the_profile_while_a_run_holds_the_lock(tmp_path):
    from storage import candidate_repo
    import pipeline_lock
    data = tmp_path / "data"
    (data / "profile").mkdir(parents=True)
    (data / "profile/candidate-profile.json").write_text('{"name": "Fictional"}')
    held = pipeline_lock.acquire(path=cutover.lock_file(data))
    try:
        with pytest.raises(cutover.CutoverRefused):
            cutover.cutover_retired(data)
    finally:
        held.release()
    assert storage_config.backend(data, "candidate_data") != "sqlite" and candidate_repo.rows(data) == {}
