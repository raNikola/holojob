"""scripts/measure_scoring_pass.py on a synthetic database-only data folder: both runs read the same input, each from a working copy of its own,
each with its own tree's code, and neither can reach anything outside it. The "real data folder" here is a temp folder the script is told is real
(HOLOJOB_DATA_DIR); the owner's data is never involved."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

import scoring_measure_fixture
from storage import storage_config
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "measure_scoring_pass.py"
sys.path.insert(0, str(ROOT / "scripts"))
import scoring_pass_child as child  # noqa: E402


def files_of(folder: Path) -> dict[str, str]:
    return {str(p.relative_to(folder)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.rglob("*")) if p.is_file()}


class Bench:
    def __init__(self, base: Path):
        self.base = base
        self.data = scoring_measure_fixture.build(base / "data")
        self.scratch = base / "scratch"
        self.snap = base / "snap"

    def script(self, *args) -> subprocess.CompletedProcess:
        env = {**os.environ, "HOLOJOB_DATA_DIR": str(self.data)}
        # As in the owner's shell. Under this marker storage/isolation.py takes the working copy's own data/ for a real one and refuses it.
        env.pop("PYTEST_CURRENT_TEST", None)
        return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], env=env, capture_output=True, text=True, timeout=300)

    def run(self, label: str, *extra) -> subprocess.CompletedProcess:
        return self.script("run", label, "--data-snapshot", self.snap, "--scratch", self.scratch, "--workers", 1, *extra)

    def result(self, label: str) -> dict:
        return json.loads((self.scratch / f"sp-{label}.json").read_text(encoding="utf-8"))

    def tree(self, name: str, appended: str = "") -> Path:
        """A whole tree of its own (python/, src/, db/), with code appended to its run_scoring.py. Returns its python/."""
        tree = self.base / name
        for part in ("python", "src", "db"):
            shutil.copytree(ROOT / part, tree / part, ignore=shutil.ignore_patterns("__pycache__", "node_modules"))
        with (tree / "python" / "job_scoring" / "run_scoring.py").open("a", encoding="utf-8") as fh:
            fh.write(appended)
        return tree / "python"


@pytest.fixture
def bench(tmp_path):
    made = Bench(tmp_path)
    taken = made.script("snapshot", made.snap)
    assert taken.returncode == 0, taken.stderr
    return made


def after_scoring(body: str) -> str:
    """Code for a fake tree: `body` runs inside the pass, after the real scoring."""
    return "\n_real_score = score\n\n\ndef score(args):\n    code = _real_score(args)\n" + "".join(f"    {line}\n" for line in body.splitlines()) + "    return code\n"


def test_a_database_only_folder_scores_alike_before_and_after(bench):
    assert storage_config.read_config(bench.snap)["manual_jobs"] == "sqlite" and (bench.snap / "db" / "holojob.db").exists()
    untouched = files_of(bench.snap), files_of(bench.data)
    old = bench.tree("old")
    before, after = bench.run("before", "--python-src", old), bench.run("after")
    assert before.returncode == 0 and after.returncode == 0, before.stdout + before.stderr + after.stdout + after.stderr
    assert f"byte-identical copies from {old.parent}; from anywhere else: 0" in before.stdout
    assert f"byte-identical copies from {ROOT}; from anywhere else: 0" in after.stdout
    compared = bench.script("compare", bench.scratch / "sp-before.json", bench.scratch / "sp-after.json")
    assert compared.returncode == 0 and "differing rows: 0" in compared.stdout and "digests equal: True" in compared.stdout, compared.stdout
    assert bench.result("before")["rows"] == 7, "six ledger ads and one hand-entered one, from the database: the frozen JSON files say otherwise"
    assert (files_of(bench.snap), files_of(bench.data)) == untouched
    assert sorted(p.name for p in bench.scratch.iterdir()) == ["sp-after.json", "sp-before.json"], "no working copy is left behind"


def test_the_first_run_cannot_change_the_input_of_the_second(bench):
    """The first run's tree wrecks its own input after scoring (the profile's skills and the job history in the database)."""
    wreck = ("(DATA_DIR / 'intelligence' / 'candidate-intelligence.json').write_text('{}')\n"
             "import sqlite3\n"
             "db = sqlite3.connect(DATA_DIR / 'db' / 'holojob.db')\n"
             "db.execute('DELETE FROM job_history')\n"
             "db.commit()\n"
             "db.close()")
    assert bench.run("clean").returncode == 0
    for label, extra in (("first", ["--python-src", bench.tree("wrecker", after_scoring(wreck))]), ("second", [])):
        done = bench.run(label, *extra)
        assert done.returncode == 0, done.stdout + done.stderr
    assert bench.result("second")["rows"] == bench.result("clean")["rows"]
    assert bench.result("second")["digest"] == bench.result("clean")["digest"]


def test_the_snapshot_holds_what_is_only_in_the_write_ahead_log(bench, tmp_path):
    live = connect(storage_config.database_path(bench.data))
    try:
        live.execute("PRAGMA wal_autocheckpoint = 0")
        live.execute("INSERT INTO store_docs (store, key, value_json) VALUES ('probe', 'k', '1')")
        assert Path(f"{storage_config.database_path(bench.data)}-wal").stat().st_size > 0
        taken = bench.script("snapshot", tmp_path / "second")
    finally:
        live.close()
    assert taken.returncode == 0, taken.stderr
    copy = sqlite3.connect(tmp_path / "second" / "db" / "holojob.db")
    assert copy.execute("SELECT count(*) FROM store_docs WHERE store = 'probe'").fetchone()[0] == 1
    copy.close()
    assert sorted(p.name for p in (tmp_path / "second" / "db").iterdir()) == ["holojob.db"]


def test_a_snapshot_never_goes_into_the_data_folder_or_over_another(bench):
    assert bench.script("snapshot", bench.data / "snap").returncode != 0 and not (bench.data / "snap").exists()
    again = bench.script("snapshot", bench.snap)
    assert again.returncode != 0 and "not empty" in again.stderr


@pytest.mark.parametrize("where", ["checkout", "unrelated"])
def test_a_project_module_from_another_tree_fails_the_run(bench, tmp_path, where):
    other = ROOT / "python" / "storage" / "master.py" if where == "checkout" else tmp_path / "some-other-tree" / "python" / "helper.py"
    stray = ("import sys, types\n"
             f"stray = types.ModuleType('stray')\nstray.__file__ = {str(other)!r}\nsys.modules['stray'] = stray")
    done = bench.run("stray", "--python-src", bench.tree("stray", after_scoring(stray)))
    assert done.returncode != 0 and "module origin: FAILED" in done.stdout and "stray" in done.stdout, done.stdout + done.stderr
    assert not (bench.scratch / "sp-stray.json").exists()


@pytest.mark.parametrize("reach", [
    "outside = Path({out!r}); outside.write_text('x')",
    "Path({data!r}, 'intelligence', 'candidate-intelligence.json').read_text()",
    "import sqlite3; sqlite3.connect(Path({data!r}, 'db', 'holojob.db')).close()",
    "Path({snap!r}, 'intelligence', 'candidate-intelligence.json').write_text('{{}}')",
    "Path({checkout!r}, 'python', 'storage', 'master.py').read_text()",
    "Path({unrelated!r}).read_text()",
    "import subprocess; subprocess.run(['true'])",
], ids=["write-outside", "read-real-data", "open-real-database", "write-snapshot", "read-checkout", "read-anything-else", "start-a-program"])
def test_a_pass_that_reaches_outside_its_working_copy_fails_even_if_it_swallows_the_refusal(bench, tmp_path, reach):
    outside = tmp_path / "outside.txt"
    unrelated = tmp_path / "unrelated.txt"
    unrelated.write_text("x")
    statement = reach.format(out=str(outside), data=str(bench.data), snap=str(bench.snap), checkout=str(ROOT), unrelated=str(unrelated))
    untouched = files_of(bench.snap), files_of(bench.data)
    body = f"try:\n    {statement}\nexcept Exception:\n    pass"
    done = bench.run("reach", "--python-src", bench.tree("reach", after_scoring(body)))
    assert done.returncode != 0 and "guard: FAILED" in done.stdout, done.stdout + done.stderr
    assert not outside.exists() and not (bench.scratch / "sp-reach.json").exists()
    assert (files_of(bench.snap), files_of(bench.data)) == untouched


def test_a_pass_whose_data_folder_is_the_real_one_is_refused_before_it_scores(bench):
    done = bench.run("real", "--python-src", bench.tree("pointed", f"\nDATA_DIR = Path({str(bench.data)!r})\n"))
    assert done.returncode != 0 and "refused: the data folder is the real data folder" in done.stderr, done.stdout + done.stderr
    assert "Scored" not in done.stdout


def test_the_data_folder_must_be_inside_the_working_copy_and_not_a_real_one(tmp_path):
    work, real = tmp_path / "work", tmp_path / "real"
    child.check_data_dir(work / "data", work, [real])
    for bad, why in ((real, "real data"), (real / "x", "real data"), (tmp_path / "elsewhere", "outside the working copy"), (work / ".." / "elsewhere", "outside")):
        with pytest.raises(child.Refused, match=why):
            child.check_data_dir(bad, work, [real])
    work.mkdir()
    (work / "data").symlink_to(real)
    with pytest.raises(child.Refused, match="real data"):
        child.check_data_dir(work / "data", work, [real])
