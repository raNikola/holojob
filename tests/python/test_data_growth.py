"""scripts/list-data-growth.py on a synthetic data folder: totals, no private file names, nothing written."""

import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("growth", Path(__file__).resolve().parents[2] / "scripts" / "list-data-growth.py")
growth = importlib.util.module_from_spec(spec)
spec.loader.exec_module(growth)


def test_sizes_are_listed_without_private_names(tmp_path, capsys):
    for rel, size in (("analytics/runs/a.json", 5), ("db/holojob.db", 3), ("db/holojob.db-wal", 4), ("profile/cvs/Jane Doe CV.pdf", 9), ("profile.bak-20261201-100000/x", 2)):
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text("x" * size)
    before = sorted(str(p) for p in tmp_path.rglob("*"))
    assert growth.main(["--data-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "7       2  db/holojob.db -" in out and "9       1  profile/cvs -" in out and "23       5  total" in out
    assert "Jane" not in out and "profile.bak" not in out
    assert sorted(str(p) for p in tmp_path.rglob("*")) == before
