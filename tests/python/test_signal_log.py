"""User signals (owner brief 2026-12-02): the event file is private, filled from the server's own stores, and the report is read only. Temp directories only."""

import importlib.util
import json
import math
import os
import stat
from pathlib import Path

import signal_log
from seed_store import cut_over
from ledger_io import cut_over_ledger

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("report_user_signals", ROOT / "scripts" / "report_user_signals.py")
report = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(report)


def seed(root: Path):
    jobs = root / "data" / "jobs"
    jobs.mkdir(parents=True)
    (jobs / "job_history.json").write_text(json.dumps({"version": 1, "jobs": {
        "adA": {"job": {"company": "Acme", "title": "Senior Product Manager", "provider": "ashby", "site": "ashby", "location": "Berlin, Germany"}},
        "adB": {"job": {"company": "Beta", "title": "Sales Engineer", "provider": "jobspy", "site": "linkedin", "location": "Austin, TX"}},
    }}), encoding="utf-8")
    cut_over_ledger(jobs / "job_history.json")
    cache = root / "data" / "cache"
    cache.mkdir(parents=True)
    (cache / "jobops-fit.json").write_text(json.dumps({"version": 1, "entries": {
        "k1": {"jobId": "adA", "score": 71, "at": "2026-11-30T10:00:00+00:00"},
        "k2": {"jobId": "adA", "score": 83, "at": "2026-12-01T10:00:00+00:00"},
    }}), encoding="utf-8")
    cut_over(root / "data", "paid_jobops")


def test_an_event_is_filled_from_the_servers_own_stores_and_the_file_is_private(tmp_path):
    seed(tmp_path)
    result = signal_log.record(tmp_path, [{"type": "saved", "jobId": "adA"}, {"type": "rejected", "jobId": "adB"}, {"type": "keep", "jobId": "adA"}, {"type": "saved"}], now="2026-12-02T00:00:00+00:00")
    assert result == {"written": 2, "skipped": 2}, "Keep is not a signal, and an event with no ad id is dropped"
    path = signal_log.signals_path(tmp_path)
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600 and stat.S_IMODE(os.stat(path.parent).st_mode) == 0o700
    first, second = signal_log.read_events(path)
    assert (first["company"], first["title"], first["provider"], first["region"], first["fit"]) == ("Acme", "Senior Product Manager", "ashby", "europe", 83), "the newest answer"
    assert (second["type"], second["region"], second["country"], second["fit"]) == ("rejected", "us", "US", None)


def test_an_ad_the_stores_do_not_know_is_still_recorded_with_its_id_and_nothing_invented(tmp_path):
    signal_log.record(tmp_path, [{"type": "applied", "jobId": "ghost"}])
    (event,) = signal_log.read_events(signal_log.signals_path(tmp_path))
    assert event["company"] is None and event["fit"] is None and event["region"] == "unknown"


def test_a_damaged_line_is_skipped_and_a_missing_file_is_empty(tmp_path):
    assert signal_log.read_events(tmp_path / "none.jsonl") == []
    path = tmp_path / "s.jsonl"
    path.write_text('{"type": "saved", "jobId": "a"}\nnot json\n{"type": "keep"}\n', encoding="utf-8")
    assert [e["jobId"] for e in signal_log.read_events(path)] == ["a"]


def events(rows):
    return [{"type": t, "jobId": f"j{i}", "company": c, "title": title, "provider": p, "region": r, "fit": f, "at": "2026-12-01"} for i, (t, c, title, p, r, f) in enumerate(rows)]


def test_the_report_counts_by_group_says_when_the_sample_is_small_and_changes_nothing(tmp_path, capsys):
    rows = [("applied", "Acme", "Product Manager", "ashby", "europe", 85)] * 6 + [("rejected", "Beta", "Sales Engineer", "jobspy", "us", 30)] * 6
    text = report.render(events(rows), 3)
    assert "12 events on 12 ads: 6 applied, 0 saved, 6 rejected" in text and "small sample" in text
    assert "Acme" in text and "positive 100%" in text and "chi-square" in text
    stat, df, p = report.chi_square({"a": report.Counter(applied=6), "b": report.Counter(rejected=6)})
    assert df == 1 and p < 0.01 and abs(stat - 12) < 1e-6
    assert report.chi_square({"a": report.Counter(applied=6)}) is None
    assert not (tmp_path / "data").exists(), "the report writes nothing"


def test_wilson_interval_and_the_chi_square_p_value_are_right_on_known_values():
    low, high = report.wilson(5, 10)
    assert abs(low - 0.2366) < 0.001 and abs(high - 0.7634) < 0.001
    assert abs(report._gammainc_upper(1.0, 1.0) - math.exp(-1)) < 1e-9
    assert abs(report.chi_square({"a": report.Counter(x=10, y=10), "b": report.Counter(x=10, y=10)})[2] - 1.0) < 1e-9


def test_an_undo_is_recorded_with_the_original_fields_and_cancels_the_latest_matching_event(tmp_path):
    seed(tmp_path)
    signal_log.record(tmp_path, [{"type": "saved", "jobId": "adA"}, {"type": "undo", "undoes": "saved", "jobId": "adA"}, {"type": "undo", "jobId": "adA"}, {"type": "undo", "undoes": "keep", "jobId": "adA"}])
    first, undo = signal_log.read_events(signal_log.signals_path(tmp_path))
    assert undo["type"] == "undo" and undo["undoes"] == "saved"
    assert {k: undo[k] for k in ("company", "title", "provider", "region", "fit")} == {k: first[k] for k in ("company", "title", "provider", "region", "fit")}, "same fields as the original"
    standing, cancelled, orphans = signal_log.cancel_undone([first, undo, {"type": "undo", "undoes": "rejected", "jobId": "adA"}, {"type": "saved", "jobId": "adA"}])
    assert (len(standing), cancelled, orphans) == (1, 1, 1), "the second saved stands; an undo with no original is counted apart"


def test_the_report_counts_an_undone_signal_neither_for_nor_against_and_says_how_many():
    rows = events([("saved", "Acme", "Product Manager", "ashby", "europe", 80), ("rejected", "Beta", "Sales", "linkedin", "us", 30)])
    undo = {**rows[0], "type": "undo", "undoes": "saved"}
    text = report.render(rows + [undo], 3)
    assert "1 signals were undone" in text and "1 events on 1 ads: 0 applied, 0 saved, 1 rejected" in text
