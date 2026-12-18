"""Stage 3, master mode of the job history ledger (`job_history` = sqlite): the database is the ledger, the JSON file is frozen, discovered_jobs.json stays the
file derived from it, and the generation handshake between the two follows the database.

Invariants: real imports give the same ledger, view and filtered ads in both modes; the view can always be rebuilt from the database; a view one generation
behind is rebuilt from the database, never from the frozen file; nothing falls back to the frozen file; only the canonical ledger path is the database's;
the cutover imports afresh and the rollback restores a verified file whose generation matches the view."""

import json
from pathlib import Path

import pytest

import filtered_ads
import importer
import job_history
import view_guard
from storage import cutover, master, porting, shadow, storage_config as sc
from storage.connect import connect
from test_filtered_ads import T, ad, imported, stage_run
from test_import import canon


@pytest.fixture(autouse=True)
def _lock(tmp_path, monkeypatch):
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)


def _paths(root):
    jobs = root / "data" / "jobs"
    return jobs / "discovered_jobs.json", jobs / "job_history.json"


def _runs(root, monkeypatch, which):
    plan = {"a": (T[0], [canon(1), canon(2)], [ad(3)]), "b": (T[1], [canon(2), canon(4)], [ad(3), ad(5)]), "c": (T[2], [canon(1)], [])}
    for name in which:
        at, kept, dropped = plan[name]
        stage_run(root, monkeypatch, name, at, kept=kept, dropped=dropped)
        imported(root, name)


def _master(root, monkeypatch):
    """Make `root` an UPGRADED install: what a fresh one holds goes to the files an older version wrote, the database is dropped, and the owner's cutover
    imports them. The files stay behind, frozen."""
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(root / "data" / "jobs" / ".pipeline.lock"))
    data = root / "data"
    documents = {flag: master.read(data, flag) for flag in ("job_history", "filtered_ads")}
    for extra in data.glob("db/holojob.db*"):
        extra.unlink()
    sc.config_path(data).unlink(missing_ok=True)
    for flag, document in documents.items():
        (data / "jobs" / f"{flag}.json").write_text(json.dumps(document, indent=2))
        cutover.cutover(data, flag)


def _state(root):
    jobs_file, ledger_file = _paths(root)
    ledger = job_history.load(ledger_file, read_only=True)
    return ledger, json.loads(jobs_file.read_text()), filtered_ads.load(root)


def test_real_imports_give_the_same_ledger_view_and_filtered_ads_on_an_upgraded_and_on_a_fresh_install(tmp_path, monkeypatch):
    plain, mastered = tmp_path / "plain", tmp_path / "mastered"
    for root in (plain, mastered):
        monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(root / "data" / "jobs" / ".pipeline.lock"))
        _runs(root, monkeypatch, "a")
    _master(mastered, monkeypatch)
    for root in (plain, mastered):
        _runs(root, monkeypatch, "bc")
    frozen = _paths(mastered)[1].read_bytes()
    a, b = _state(plain), _state(mastered)
    assert a[0]["generation"] == 3 and a == b  # the ledger (text included), the derived view and the filtered ads
    assert _paths(mastered)[1].read_bytes() == frozen  # the frozen file never moved after the cutover
    assert json.loads(frozen)["generation"] == 1
    assert view_guard.state(*_paths(mastered))["consistent"] and view_guard.state(*_paths(mastered))["ledgerGeneration"] == 3


def test_the_view_can_be_rebuilt_from_the_database(tmp_path, monkeypatch):
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    _runs(tmp_path, monkeypatch, "bc")
    jobs_file, ledger_file = _paths(tmp_path)
    live = json.loads(jobs_file.read_text())
    assert view_guard.derive_view(job_history.load(ledger_file)) == live  # derive_view(compose(...)) is the file
    jobs_file.unlink()
    assert view_guard.ensure(jobs_file, ledger_file)["regenerated"] is True
    assert json.loads(jobs_file.read_text()) == live


def test_a_view_one_generation_behind_is_rebuilt_from_the_database_not_the_frozen_file(tmp_path, monkeypatch):
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    _runs(tmp_path, monkeypatch, "b")
    jobs_file, ledger_file = _paths(tmp_path)
    current = json.loads(jobs_file.read_text())
    stale = json.loads(json.dumps(current))
    stale["meta"]["ledgerGeneration"] -= 1  # a stop between the ledger commit and the view write
    jobs_file.write_text(json.dumps(stale))
    assert not view_guard.state(jobs_file, ledger_file)["consistent"]
    assert json.loads(ledger_file.read_text())["generation"] == 1  # the frozen file would have said generation 1 and "consistent" with nothing
    out = view_guard.ensure(jobs_file, ledger_file)
    assert out["regenerated"] and out["ledgerGeneration"] == 2 and json.loads(jobs_file.read_text()) == current


def test_nothing_falls_back_to_the_frozen_file(tmp_path, monkeypatch):
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    jobs_file, ledger_file = _paths(tmp_path)
    ledger_file.write_text("{ not json")  # a damaged frozen file is irrelevant now
    assert job_history.load(ledger_file)["generation"] == 1 and job_history.read_raw(ledger_file)["generation"] == 1
    sc.database_path(tmp_path / "data").rename(tmp_path / "data" / "db" / "moved.db")
    for call in (lambda: job_history.load(ledger_file), lambda: job_history.load(ledger_file, read_only=True), lambda: view_guard.state(jobs_file, ledger_file),
                 lambda: job_history.save(ledger_file, {"jobs": {}}), lambda: job_history.read_raw(ledger_file)):
        with pytest.raises(sc.StorageNotReady):
            call()
    assert ledger_file.read_text() == "{ not json"  # and nothing was set aside or overwritten


def test_only_the_canonical_ledger_path_is_the_databases(tmp_path, monkeypatch):
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    other = tmp_path / "scratch" / "job_history.json"
    other.parent.mkdir()
    other.write_text(json.dumps({"version": 1, "jobs": {"x": {"job": {"jobId": "x"}}}}))
    assert list(job_history.load(other)["jobs"]) == ["x"]
    job_history.save(other, {"version": 1, "jobs": {}})
    assert json.loads(other.read_text())["jobs"] == {} and job_history.master_dir(other) is None
    assert job_history.load(_paths(tmp_path)[1])["jobs"]  # the database's ledger is untouched


def test_the_ledger_before_a_run_is_kept_from_the_database(tmp_path, monkeypatch):
    import staging
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    _runs(tmp_path, monkeypatch, "b")
    _, ledger_file = _paths(tmp_path)
    kept = staging._keep_file(tmp_path / "data" / "jobs" / "staging", "r9", ledger_file, ".ledger-before.json") if (tmp_path / "data" / "jobs" / "staging").is_dir() else None
    assert kept and kept["fromDatabase"]
    target = tmp_path / "data" / "jobs" / "staging" / "r9.ledger-before.json"
    assert json.loads(target.read_text()) == job_history.load(ledger_file) and json.loads(target.read_text())["generation"] == 2


def test_the_ledger_sha_is_the_revision_in_master_mode_and_moves_with_every_write(tmp_path, monkeypatch):
    import older_key_retention
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    one = older_key_retention.live_ledger_sha(tmp_path)
    assert one.startswith("db:")
    _runs(tmp_path, monkeypatch, "b")
    assert older_key_retention.live_ledger_sha(tmp_path) != one


def test_a_cutover_discards_stale_rows_and_a_shadow_refresh_never_touches_the_master(tmp_path, monkeypatch):
    _runs(tmp_path, monkeypatch, "a")
    data = tmp_path / "data"
    _master(tmp_path, monkeypatch)
    conn = connect(sc.database_path(data))
    with conn:  # rows left behind by the older shadow mode, then the cutover's own import over them
        conn.execute("UPDATE job_history SET entry_json = '{}'")
        conn.execute("UPDATE history_text SET description = 'stale'")
    conn.close()
    sc.config_path(data).write_text(json.dumps({"filtered_ads": "sqlite"}))
    from_file = json.loads(_paths(tmp_path)[1].read_text())
    cutover.cutover(data, "job_history")
    assert job_history.load(_paths(tmp_path)[1]) == from_file
    _runs(tmp_path, monkeypatch, "b")
    before = master.read(data, "job_history")
    _paths(tmp_path)[1].write_text(json.dumps({"version": 1, "jobs": {}}))  # the frozen file now says something else
    assert shadow.refresh(data, ["job_history"]) == []  # it is not a store that can be shadowed any more
    shadow.refresh_quietly(data)
    assert master.read(data, "job_history") == before


def test_the_rollback_restores_a_verified_ledger_whose_generation_matches_the_view(tmp_path, monkeypatch):
    _runs(tmp_path, monkeypatch, "a")
    _master(tmp_path, monkeypatch)
    _runs(tmp_path, monkeypatch, "bc")
    data = tmp_path / "data"
    jobs_file, ledger_file = _paths(tmp_path)
    before = job_history.load(ledger_file)
    frozen = ledger_file.read_bytes()
    assert cutover.rollback_check(data, "job_history")["verified"]["ok"]
    out = cutover.rollback(data, "job_history")
    assert out["flag"] == "json" and Path(str(ledger_file) + ".pre-cutover").read_bytes() == frozen
    assert json.loads(ledger_file.read_text()) == before
    assert view_guard.ledger_generation(ledger_file) == 3 == view_guard.view_generation(jobs_file)  # the pair the previous image will read
    with pytest.raises(sc.StorageNotReady):  # the database is no longer its home: this version refuses the file, the previous image reads it
        job_history.load(ledger_file)


def test_a_cutover_of_a_ledger_with_no_file_is_refused_and_a_broken_one_does_not_fit(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "data" / "jobs" / ".pipeline.lock"))
    (tmp_path / "data" / "jobs").mkdir(parents=True)
    with pytest.raises(cutover.CutoverRefused):
        cutover.cutover(tmp_path / "data", "job_history")
    _paths(tmp_path)[1].write_text(json.dumps({"version": 1, "jobs": {"x": "not an object"}}))
    with pytest.raises(cutover.CutoverRefused):
        cutover.cutover(tmp_path / "data", "job_history")
    assert sc.backend(tmp_path / "data", "job_history") == "json"
