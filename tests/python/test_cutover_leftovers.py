"""scripts/list-cutover-leftovers.py on a synthetic data folder: what it lists, and that a delete reaches its own category only."""

import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("leftovers", Path(__file__).resolve().parents[2] / "scripts" / "list-cutover-leftovers.py")
leftovers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(leftovers)

FILES = ("db/holojob.db", "db/holojob.db.new", "db/holojob.db.new-wal", "db/snapshots/holojob.db.new", "jobs/scored_jobs.json", "jobs/scored_jobs.json.from-db",
         "jobs/job-state.json.pre-cutover", "ai/usage-ledger.jsonl.rollback-check", "analytics/runs.from-db/a.json")


def make(data: Path):
    for rel in FILES:
        (data / rel).parent.mkdir(parents=True, exist_ok=True)
        (data / rel).write_text("x" * 7)


def left(data: Path):
    return {str(p.relative_to(data)) for p in data.rglob("*") if p.is_file()}


def test_every_category_is_listed_and_nothing_changes(tmp_path, capsys):
    make(tmp_path)
    assert leftovers.main(["--data-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    for line in ("import-database: 2 item(s), 14 bytes", "from-db: 2 item(s), 14 bytes", "pre-cutover: 1 item(s)", "rollback-check: 1 item(s)", "analytics/runs.from-db/"):
        assert line in out
    assert "snapshots" not in out and left(tmp_path) == set(FILES)


def test_delete_needs_confirm_and_removes_that_category_only(tmp_path, capsys):
    make(tmp_path)
    assert leftovers.main(["--data-dir", str(tmp_path), "--delete", "from-db"]) == 2
    assert left(tmp_path) == set(FILES)
    assert leftovers.main(["--data-dir", str(tmp_path), "--delete", "from-db", "--confirm"]) == 0
    assert left(tmp_path) == set(FILES) - {"jobs/scored_jobs.json.from-db", "analytics/runs.from-db/a.json"}
    assert "removed jobs/scored_jobs.json.from-db" in capsys.readouterr().out


def test_a_symlink_is_neither_listed_nor_followed(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep").write_text("x")
    data = tmp_path / "data"
    (data / "jobs").mkdir(parents=True)
    (data / "jobs" / "linked.from-db").symlink_to(outside)
    assert leftovers.main(["--data-dir", str(data), "--delete", "from-db", "--confirm"]) == 0
    assert (outside / "keep").exists()
