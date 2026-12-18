"""TD-02: the profile and the intelligence in the database. The owner's cutover copies the two files byte for byte (no regeneration, no paid call), verifies by reading back, and
sets the flag; the project scan's merge goes through the row and rewrites the file as its projection. Temp folders only."""

import importlib.util
import json
from pathlib import Path

import pytest

from storage import candidate_repo as repo
from storage import storage_config as sc
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]
PROFILE = {"basicProfile": {"fullName": "Test Person", "targetRoles": ["PM"]}, "meta": {"updatedAt": "2026-01-01T00:00:00Z"}}
INTEL = {"meta": {"generatedAt": "2026-01-02T00:00:00Z"}, "scoringWeights": {"skills": 3}, "resumeKeywords": ["a"]}


def _cli():
    spec = importlib.util.spec_from_file_location("_candidate_cutover", ROOT / "scripts" / "candidate_cutover.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(tmp_path / "pipeline.lock"))
    connect(sc.database_path(tmp_path)).close()
    for domain, doc in (("profile", PROFILE), ("intelligence", INTEL)):
        path = repo.projection_path(tmp_path, domain)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    return tmp_path


def test_without_confirm_nothing_changes(data, capsys):
    assert _cli().main(["--data-dir", str(data)]) == 0
    assert sc.backend(data, "candidate_data") == "json"
    assert json.loads(capsys.readouterr().out)["files"] == {"profile": True, "intelligence": True}


def test_cutover_copies_the_files_byte_for_byte_and_sets_the_flag(data, capsys):
    before = {d: repo.projection_path(data, d).read_bytes() for d in repo.DOMAINS}
    assert _cli().main(["--data-dir", str(data), "--confirm"]) == 0
    assert sc.backend(data, "candidate_data") == "sqlite"
    assert repo.read(data, "profile") == (PROFILE, 1)
    assert repo.read(data, "intelligence") == (INTEL, 1)
    assert {d: repo.projection_path(data, d).read_bytes() for d in repo.DOMAINS} == before  # the files are untouched
    out = capsys.readouterr().out
    assert "Test Person" not in out  # counts and hashes only
    conn = sc.open_store_db(data)
    try:
        assert conn.execute("SELECT profile_rev, stale FROM candidate_docs WHERE domain = 'intelligence'").fetchone()[:] == (1, 0)  # taken as built for the profile
    finally:
        conn.close()


def test_a_second_cutover_changes_nothing_and_a_differing_row_refuses(data):
    assert _cli().main(["--data-dir", str(data), "--confirm"]) == 0
    assert _cli().main(["--data-dir", str(data), "--confirm"]) == 0
    assert repo.read(data, "profile")[1] == 1
    repo.projection_path(data, "profile").write_text(json.dumps({**PROFILE, "x": 1}), encoding="utf-8")
    assert _cli().main(["--data-dir", str(data), "--confirm"]) == 1  # the file is not what the database holds: nothing is overwritten


def test_if_needed_leaves_a_server_that_already_holds_them_alone(data):
    assert _cli().main(["--data-dir", str(data), "--confirm", "--if-needed"]) == 0
    repo.projection_path(data, "profile").write_text(json.dumps({**PROFILE, "x": 1}), encoding="utf-8")
    assert _cli().main(["--data-dir", str(data), "--confirm", "--if-needed"]) == 0
    assert repo.read(data, "profile") == (PROFILE, 1)


def test_rollback_only_moves_the_flag(data):
    assert _cli().main(["--data-dir", str(data), "--confirm"]) == 0
    assert _cli().main(["--data-dir", str(data), "--confirm", "--rollback"]) == 0
    assert sc.backend(data, "candidate_data") == "json"
    assert repo.read(data, "profile")[0] == PROFILE


def test_the_project_scan_merge_goes_through_the_row_and_keeps_the_pair_marks(data):
    assert _cli().main(["--data-dir", str(data), "--confirm"]) == 0

    def mutate(doc):
        doc["resumeKeywords"].append("b")

    assert repo.merge_intelligence(data, mutate) is True
    doc, rev = repo.read(data, "intelligence")
    assert doc["resumeKeywords"] == ["a", "b"] and rev == 2
    assert json.loads(repo.projection_path(data, "intelligence").read_text(encoding="utf-8")) == doc  # the projection follows
    conn = sc.open_store_db(data)
    try:
        assert conn.execute("SELECT profile_rev, stale FROM candidate_docs WHERE domain = 'intelligence'").fetchone()[:] == (1, 0)
    finally:
        conn.close()


def test_the_merge_refuses_without_an_intelligence(tmp_path):
    connect(sc.database_path(tmp_path)).close()
    assert repo.merge_intelligence(tmp_path, lambda doc: None) is False
