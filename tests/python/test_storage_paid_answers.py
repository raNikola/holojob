"""Stage 5, the paid-answer caches (fit3, jobops-fit, qualification) as master in the database, and the crash test that decides whether `paid_journal.py` may go.

The crash test kills a real subprocess at every point of the window between the provider's reply and the end of the paid call, for BOTH ways (the file journal that
runs today and the database), and expects the same outcome from both: the database gives at least the protection of the journal. Temp data only, no provider."""

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

import paid_journal
from storage import cutover, master, porting, storage_config as sc
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]
CACHE = {"fit3.json": "paid_fit3", "jobops-fit.json": "paid_jobops", "qualification.json": "paid_qualification"}


@pytest.fixture(autouse=True)
def _lock(monkeypatch):
    monkeypatch.delenv("HOLOJOB_PIPELINE_LOCK_FD", raising=False)


def _data(tmp_path, monkeypatch):
    data = tmp_path / "data"
    (data / "cache").mkdir(parents=True)
    (data / "jobs").mkdir()
    monkeypatch.setenv("HOLOJOB_PIPELINE_LOCK", str(data / "jobs" / ".pipeline.lock"))
    return data


def _file(data, name, entries, **extra):
    path = data / "cache" / name
    path.write_text(json.dumps({"version": 1, **extra, "entries": entries}))
    return path


@pytest.mark.parametrize("name, flag", list(CACHE.items()))
def test_cutover_imports_exactly_and_rollback_gives_back_a_verified_file(tmp_path, monkeypatch, name, flag):
    data = _data(tmp_path, monkeypatch)
    entries = {"k1": {"score": 71, "raw": {"nested": [1, None]}}, "k2": {"score": 40}}
    path = _file(data, name, entries, promptVersion="p1")
    cutover.cutover(data, flag)
    assert master.answers_flag(path) == flag
    assert master.answers_read(path, flag) == json.loads(path.read_text())
    conn = connect(sc.database_path(data), read_only=True)
    assert conn.execute("SELECT COUNT(*) FROM paid_answers").fetchone()[0] == 2
    assert conn.execute("SELECT COUNT(*) FROM paid_answers WHERE fingerprint IS NOT NULL OR cost_usd IS NOT NULL").fetchone()[0] == 0  # the ledger owns the money
    conn.close()
    assert cutover.rollback_check(data, flag)["verified"]["ok"] is True
    cutover.rollback(data, flag)
    assert json.loads(path.read_text()) == {"version": 1, "promptVersion": "p1", "entries": entries} and sc.backend(data, flag) == "json"


def test_a_journal_left_by_a_stopped_run_refuses_the_cutover(tmp_path, monkeypatch):
    data = _data(tmp_path, monkeypatch)
    path = _file(data, "jobops-fit.json", {"a": {"score": 1}})
    paid_journal.append(paid_journal.path_for(path), {"key": "b", "entry": {"score": 2}})
    with pytest.raises(cutover.CutoverRefused, match="journal"):
        cutover.cutover(data, "paid_jobops")
    assert sc.backend(data, "paid_jobops") == "json"


def test_master_answers_never_read_the_frozen_file_and_a_scratch_copy_stays_a_file(tmp_path, monkeypatch):
    data = _data(tmp_path, monkeypatch)
    path = _file(data, "fit3.json", {"a": {"role": "x"}})
    cutover.cutover(data, "paid_fit3")
    _file(data, "fit3.json", {"stale": {"role": "old"}})  # the frozen file moves: it must not be read
    paid_journal.append(paid_journal.path_for(path), {"key": "b", "entry": {"role": "y"}})
    assert paid_journal.overlay(path, {"stale": {}}) == {"a": {"role": "x"}, "b": {"role": "y"}}
    paid_journal.append(paid_journal.path_for(path), {"key": "a", "entry": {"role": "never"}, "replace": False})
    assert paid_journal.overlay(path, {})["a"] == {"role": "x"}
    assert paid_journal.has_answers(path)
    scratch = tmp_path / "scratch" / "cache" / "fit3.json"
    assert paid_journal.master_flag(scratch) is None
    paid_journal.clear(paid_journal.path_for(path))  # no journal file exists or is made
    assert not paid_journal.path_for(path).exists()


def test_the_three_modules_read_and_write_the_database(tmp_path, monkeypatch):
    import classify_new
    import jobops_fit
    import qualification
    data = _data(tmp_path, monkeypatch)
    paths = {n: _file(data, n, {"old": {"v": 1}}) for n in CACHE}
    for flag in CACHE.values():
        cutover.cutover(data, flag)
    for n in CACHE:
        _file(data, n, {"stale": {"v": 0}})
    assert jobops_fit.merge_into_store(paths["jobops-fit.json"], {"new": {"score": 9}}) == 1
    assert set(jobops_fit.read_store(paths["jobops-fit.json"])) == {"old", "new"}
    qualification.write_store(paths["qualification.json"], {**qualification.read_store(paths["qualification.json"]), "q": {"percent": 80}})
    assert set(qualification.read_store(paths["qualification.json"])) == {"old", "q"}
    assert classify_new.merge_into_store(paths["fit3.json"], {"c": {"role": "r"}}) == 1
    doc, entries = classify_new.read_store(paths["fit3.json"])
    assert set(entries) == {"old", "c"} and doc["promptVersion"]
    assert json.loads(paths["fit3.json"].read_text())["entries"] == {"stale": {"v": 0}}, "the frozen file is untouched"


# --- the crash test ----------------------------------------------------------------------------------------------------------------------------------

CHILD = textwrap.dedent('''
    import json, os, sys
    from pathlib import Path
    root = Path(sys.argv[1]); point = sys.argv[2]; key = "answer-key"
    for sub in ("python", "python/job_scoring", "python/llm"):
        sys.path.insert(0, str(root / sub))
    import ai_gate, paid_journal
    store = Path(os.environ["HOLOJOB_DATA_DIR"]) / "cache" / "jobops-fit.json"
    found = paid_journal.overlay(store, {})
    if key in found:                                   # a retry finds the paid answer: no new call
        ai_gate.record_cache_hit("openai", "m", feature="crash-test", job_id="j1")
        sys.exit(0)
    ticket = ai_gate.reserve("openai", "m", 4000, feature="crash-test", job_id="j1")   # the reservation is recorded before the call
    entry = {"score": 77, "raw": "the provider's reply"}                              # the reply has arrived
    if point == "reply":
        os._exit(137)                                  # killed with the answer only in memory
    if point == "mid":
        if os.environ["MODE"] == "sqlite":
            from storage import storage_config as sc
            from storage.tx import tx
            conn = sc.open_store_db(store.parent.parent)
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("INSERT INTO paid_answers (feature, answer_key, answer_json, created_at, row_version) VALUES ('jobops_fit', ?, ?, 'x', 1)", (key, json.dumps(entry)))
            os._exit(137)                              # killed inside the write transaction, before COMMIT
        journal = paid_journal.path_for(store)
        journal.write_bytes(json.dumps({"key": key, "entry": entry}).encode()[:20])   # killed in the middle of the append
        os._exit(137)
    paid_journal.append(paid_journal.path_for(store), {"key": key, "entry": entry})   # committed / fsynced
    if point == "answered":
        os._exit(137)                                  # killed after the answer is safe, before the ledger result
    ticket.finish(True, input_tokens=1000, output_tokens=100)
''')


def _run(tmp_path, data, mode, point):
    env = {**os.environ, "HOLOJOB_DATA_DIR": str(data), "HOLOJOB_AI_DIR": str(data / "ai"), "HOLOJOB_AI_PRICING": str(data / "pricing.json"), "MODE": mode,
           "HOLOJOB_PIPELINE_LOCK": str(data / "jobs" / ".pipeline.lock"), "PYTHONDONTWRITEBYTECODE": "1"}
    script = tmp_path / "child.py"
    script.write_text(CHILD)
    return subprocess.run([sys.executable, str(script), str(ROOT), point], env=env, capture_output=True, text=True, timeout=60)


@pytest.mark.parametrize("mode", ["journal", "sqlite"])
@pytest.mark.parametrize("point, paid, answer_kept", [("reply", 2, True), ("mid", 2, True), ("answered", 1, True), ("finished", 1, True)])
def test_a_process_killed_at_every_point_of_the_paid_call(tmp_path, monkeypatch, mode, point, paid, answer_kept):
    """Same outcome for the journal and the database. A reply that never became durable has to be paid for again (nothing can prevent that); every answer that was
    committed is found by the retry (no second payment); the reservation is one ledger row per call, settled once or counted at its estimate, never twice."""
    data = _data(tmp_path, monkeypatch)
    (data / "ai").mkdir()
    (data / "ai" / "settings.json").write_text(json.dumps({"dailyLimit": 1000, "monthlyLimit": 10000}))
    (data / "pricing.json").write_text(json.dumps({"currency": "USD", "entries": [{"provider": "openai", "model": "*", "class": "paid", "inputPerMTok": 1.0, "outputPerMTok": 1.0, "source": "t", "checkedAt": "2026-10-29"}]}))
    store = _file(data, "jobops-fit.json", {"older": {"score": 1}})
    if mode == "sqlite":
        cutover.cutover(data, "paid_jobops")
    first = _run(tmp_path, data, mode, point)
    assert first.returncode in (0, 137), first.stderr
    second = _run(tmp_path, data, mode, "finished")  # the retry after the restart
    assert second.returncode == 0, second.stderr
    entries = paid_journal.overlay(store, json.loads(store.read_text())["entries"] if mode == "journal" else {})
    assert entries["answer-key"]["score"] == 77 and entries["older"] == {"score": 1}, "the paid answer and the earlier ones are readable after the restart"
    rows = [json.loads(line) for line in (data / "ai" / "usage-ledger.jsonl").read_text().splitlines() if line.strip()]
    allowed = [r for r in rows if r.get("type") == "call" and r.get("decision") == "allowed"]
    hits = [r for r in rows if r.get("type") == "call" and r.get("decision") == "cache-hit"]
    results = [r for r in rows if r.get("type") == "result"]
    assert len(allowed) == paid and len(hits) == 2 - paid, "no double payment of a committed answer"
    assert len({r["id"] for r in allowed}) == len(allowed) and len({r["id"] for r in results}) == len(results), "no duplicate ledger row"
    assert {r["id"] for r in results} <= {r["id"] for r in allowed}, "a result belongs to a reservation"
    if mode == "sqlite" and point == "mid":
        conn = connect(sc.database_path(data), read_only=True)
        assert conn.execute("SELECT COUNT(*) FROM paid_answers WHERE answer_key = 'answer-key'").fetchone()[0] == 1, "the killed transaction left no half row; the retry wrote one"
        conn.close()


# --- nothing opens the three cache files by itself -----------------------------------------------------------------------------------------------------

import re  # noqa: E402

NAMES = re.compile(r"(fit3|jobops-fit|qualification)\.json")
ACCESS = re.compile(r"read_text|read_bytes|open\(|readFileSync|writeFileSync|existsSync|json\.loads|write_private_text|write_text|write_text_atomic|\.exists\(\)|statSync|copyFile")
# Reviewed by hand: each is the access layer itself, an offline tool, or only names the file.
REVIEWED = {
    "python/job_scoring/paid_journal.py", "python/storage/master.py", "python/storage/porting.py", "python/storage/cutover.py", "python/storage/porting_cli.py",
    "python/job_scoring/jobops_fit.py", "python/job_scoring/qualification.py", "python/job_scoring/classify_new.py", "python/match_engine/shadow.py",
    "python/job_scoring/role_class.py",  # retired, unplugged (2026-12-10)
    "python/job_scoring/fit_assess.py",  # its own store fit-assessments.json; it only reads fit3 entries through classify_new.read_store
    "scripts/master-store.js", "scripts/backup-handler.js",
}


def test_no_other_line_opens_a_paid_cache_file_by_name():
    offenders = []
    for base in ("python", "scripts"):
        for path in (ROOT / base).rglob("*"):
            rel = str(path.relative_to(ROOT))
            if path.suffix not in (".py", ".js", ".mjs") or rel in REVIEWED or {"tests", "node_modules", ".venv", "data"} & set(path.relative_to(ROOT).parts):
                continue
            if rel.startswith(("python/calibration/", "scripts/measure", "scripts/experiment", "scripts/simulate", "scripts/analyze", "scripts/audit", "scripts/import_qualification", "scripts/merge_fit3", "scripts/ats_pilot")):
                continue  # evaluation tools, listed as reading frozen files by name
            for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                code = line.split("#")[0] if path.suffix == ".py" else line.split(" //")[0]
                if NAMES.search(code) and ACCESS.search(code) and not code.strip().startswith(("*", '"""')):
                    offenders.append(f"{rel}:{number}")
    assert not offenders, "these open a paid answer cache directly (go through paid_journal / the module's read_store): " + ", ".join(offenders)
