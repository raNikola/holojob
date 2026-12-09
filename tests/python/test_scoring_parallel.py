"""Scoring pass speed (owner brief 2026-12-09): the speed-ups change no row.

Synthetic ads only. Three invariants: `fold_accents` / `normalize_text` give what the old definitions gave for every character; scoring the rows in several processes gives
the same rows, in the same order, as the plain loop (run in a fresh interpreter: the scorer never forks from a process with other threads); and a row that raises ends the pass in both.
"""

from __future__ import annotations

import html
import json
import os
import re
import subprocess
import sys
import threading
import unicodedata
from pathlib import Path

import pytest

import scorer
import text_utils
from test_scoring_16 import BANK, intel, job


def old_fold_accents(text: str) -> str:
    """The definition before the speed-up."""
    decomposed = unicodedata.normalize("NFKD", text.translate(text_utils._FOLD_MAP))
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def old_normalize_text(text: str) -> str:
    if not text:
        return ""
    unescaped = html.unescape(text)
    no_tags = re.sub(r"<[^>]+>", " ", unescaped)
    collapsed = re.sub(r"\s+", " ", no_tags).strip().lower()
    return old_fold_accents(collapsed)


def test_fold_accents_is_the_old_function_for_every_code_point():
    chunk = 4096
    for start in range(0, 0x110000, chunk):
        text = "".join(chr(cp) for cp in range(start, min(start + chunk, 0x110000)) if not 0xD800 <= cp <= 0xDFFF)
        assert text_utils.fold_accents(text) == old_fold_accents(text), hex(start)


@pytest.mark.parametrize("text", [
    "", "plain ascii text", "Niš, Đorđe Čačak Žabalj", "Straße Øresund Łódź", "<p>Ni&scaron;  &amp;\n\tCo</p>", "Ｆｕｌｌｗｉｄｔｈ ① ﬁ café", "é combining", "100% remote – “quoted” •",
])
def test_normalize_text_is_the_old_function(text):
    assert text_utils.normalize_text(text) == old_normalize_text(text)
    assert text_utils.normalize_text(text) == old_normalize_text(text)  # the remembered answer is the same answer


def ads(n: int) -> list[dict]:
    places = ["Belgrade, Serbia", "Remote (EU)", "Berlin, Germany", "Niš, Serbia", "Remote - US only", "Zürich, Switzerland"]
    texts = [
        "We need roadmap ownership and experimentation. Candidates must be based in Germany. Fluent German is required.",
        "This is a fully remote role. Open to candidates located anywhere in Europe. Experimentation matters.",
        "Product Owner for a payments team. Security clearance required. Relocation and visa sponsorship are not offered.",
        "Hybrid, 3 days per week in the office. Strong roadmap experience. Serbian and English.",
    ]
    rows = []
    for i in range(n):
        row = job(title=["Product Manager", "Senior Product Owner", "Delivery Lead", "Data Engineer"][i % 4], location=places[i % len(places)], jobId=f"j{i}")
        row["description"] = f"{texts[i % len(texts)]} Ad number {i}. " + row["description"]
        rows.append(row)
    return rows


def dump(rows):
    return json.dumps(rows, sort_keys=True, default=repr)


def serial_and_parallel(rows, profile, factory):
    """(rows of the loop, rows of several processes). Only called where there are no other threads (see `compare_everything`)."""
    scorer.PARALLEL_MIN_ROWS, scorer._CHUNK_ROWS = 2, 7
    os.environ["HOLOJOB_SCORING_PROCESSES"] = "1"
    serial = scorer.score_jobs(rows, profile, factory(), workers=4)
    os.environ["HOLOJOB_SCORING_PROCESSES"] = "4"
    parallel = scorer.score_jobs(rows, profile, factory(), workers=4)
    return serial, parallel


def compare_everything() -> None:
    """Run in a fresh interpreter (below): a pytest-xdist worker has threads, and forking from one is exactly what the scorer refuses to do."""
    from llm_enhancer import NoOpEnhancer

    rows, profile = ads(60), intel(**BANK)
    assert threading.active_count() == 1
    for factory in (lambda: None, NoOpEnhancer):
        serial, parallel = serial_and_parallel(rows, profile, factory)
        assert [r["jobId"] for r in parallel] == [r["jobId"] for r in rows]  # input order
        assert dump(parallel) == dump(serial)
    assert scorer.scoring_processes(4) == min(4, os.cpu_count() or 1)
    # it really was several processes: the pool is asked for, and the rows still came back whole
    asked = []
    real_context = scorer.multiprocessing.get_context
    scorer.multiprocessing.get_context = lambda *a: asked.append(a) or real_context(*a)
    serial_and_parallel(rows, profile, lambda: None)
    scorer.multiprocessing.get_context = real_context
    assert asked == [("fork",)] * (1 if (os.cpu_count() or 1) > 1 else 0)
    # a row that raises ends the pass, in the loop and in the pool
    broken = list(rows)
    broken[13] = {**broken[13], "description": 12345}  # not text: the scorer cannot read it
    for processes in ("1", "4"):
        os.environ["HOLOJOB_SCORING_PROCESSES"] = processes
        try:
            scorer.score_jobs(broken, profile, None, workers=4)
        except Exception:
            continue
        raise AssertionError(f"no error with {processes} processes")


def test_rows_scored_in_several_processes_are_the_rows_of_the_loop_in_a_fresh_interpreter():
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}
    done = subprocess.run([sys.executable, str(Path(__file__).resolve())], env=env, capture_output=True, text=True, timeout=300)
    assert done.returncode == 0, done.stderr[-2000:]
    assert "DeprecationWarning" not in done.stderr


def test_with_other_threads_around_the_scorer_stays_in_this_process(monkeypatch):
    monkeypatch.setattr(scorer, "PARALLEL_MIN_ROWS", 2)
    monkeypatch.delenv("HOLOJOB_SCORING_PROCESSES", raising=False)
    stop = threading.Event()
    other = threading.Thread(target=stop.wait, daemon=True)
    other.start()
    monkeypatch.setattr(scorer.multiprocessing, "get_context", lambda *a: (_ for _ in ()).throw(AssertionError("no fork with other threads")))
    try:
        assert len(scorer.score_jobs(ads(6), intel(**BANK), None, workers=4)) == 6
    finally:
        stop.set()
        other.join()


def test_small_lists_and_one_worker_run_in_this_process(monkeypatch):
    called = []
    monkeypatch.setattr(scorer.multiprocessing, "get_context", lambda *a: called.append(a) or (_ for _ in ()).throw(AssertionError("no pool expected")))
    rows, profile = ads(5), intel(**BANK)
    assert len(scorer.score_jobs(rows, profile, None, workers=8)) == 5  # under PARALLEL_MIN_ROWS
    monkeypatch.setattr(scorer, "PARALLEL_MIN_ROWS", 2)
    monkeypatch.setenv("HOLOJOB_SCORING_PROCESSES", "1")
    assert len(scorer.score_jobs(rows, profile, None, workers=8)) == 5
    assert called == []


if __name__ == "__main__":
    compare_everything()
    print("ok")
