"""The fit line of Re-scrape (owner decision 2026-12-02, job-ops first): which ads go on to classification and reading. Each test states a rule that would
spend the owner's budget on the wrong ads, or let an ad skip a check, if it broke. Nothing here calls a model or reads the real data folder."""

import json
from types import SimpleNamespace

import jobops_fit
import run_budget


def row(job_id: str, **over) -> dict:
    return {"jobId": job_id, "title": "Product Manager", "company": f"Co {job_id}", "location": "Berlin", "description": f"text {job_id}", **over}


def entry(r: dict, score: int, cv_sha: str = "cv1") -> dict:
    return {"jobId": r["jobId"], "score": score, "rawHash": jobops_fit.raw_hash(r), "model": "p/m", "cvSha": cv_sha,
            "promptHash": jobops_fit.prompt_hash(cv_sha), "at": "2026-12-02T10:00:00+00:00", "reason": ""}


def emit(monkeypatch, tmp_path, rows, entries, line=70):
    ctx = SimpleNamespace(cv={"sha256": "cv1"}, model_key="p/m")
    monkeypatch.setattr(jobops_fit, "_context", lambda args: (ctx, {}, {}))
    monkeypatch.setattr(jobops_fit, "scored_rows", lambda path: rows)
    monkeypatch.setattr(jobops_fit, "read_store", lambda path: entries)
    store = tmp_path / "store.json"
    store.write_text("{}")
    out = tmp_path / "ids.json"
    args = SimpleNamespace(min_fit_score=line, emit_fit_ids=out, store=store, scored=tmp_path / "view.json")
    assert jobops_fit.emit_fit_ids(args) == 0
    return json.loads(out.read_text()) if out.exists() else None


def test_only_open_ads_at_or_above_the_line_that_are_not_blocked_go_on(monkeypatch, tmp_path):
    high, edge, low = row("high"), row("edge"), row("low")
    blocked, closed, unscored = row("blocked", blockedBy=[{"kind": "region_excluded"}]), row("closed", isClosed=True), row("unscored")
    rows = [high, edge, low, blocked, closed, unscored]
    entries = {f"k{i}": entry(r, s) for i, (r, s) in enumerate([(high, 88), (edge, 70), (low, 69), (blocked, 95), (closed, 95)])}
    assert emit(monkeypatch, tmp_path, rows, entries, line=70) == ["edge", "high"], "the line is inclusive; a Blocked, closed or unscored ad never passes it"


def test_the_line_is_the_one_asked_for_and_a_stale_answer_still_counts_by_its_score(monkeypatch, tmp_path):
    r = row("a")
    stale = {"k": entry({**r, "description": "older text"}, 80)}  # the ad text changed since: the answer is kept and stamped stale, as the list shows it
    assert emit(monkeypatch, tmp_path, [r], stale, line=80) == ["a"]
    assert emit(monkeypatch, tmp_path, [r], stale, line=81) == []


def test_no_model_means_no_file_so_no_line_is_applied(monkeypatch, tmp_path):
    monkeypatch.setattr(jobops_fit, "_context", lambda args: (SimpleNamespace(cv={"sha256": "x"}, model_key=None), {}, {}))
    store = tmp_path / "store.json"
    store.write_text("{}")
    out = tmp_path / "ids.json"
    assert jobops_fit.emit_fit_ids(SimpleNamespace(min_fit_score=70, emit_fit_ids=out, store=store, scored=tmp_path / "v.json")) == 0
    assert not out.exists()


def test_a_step_limited_to_ids_never_widens_when_the_list_cannot_be_read(tmp_path):
    assert run_budget.read_only_ids(None) is None, "no flag: no limit"
    assert run_budget.read_only_ids(tmp_path / "missing.json") == set(), "an unreadable list limits to nothing, never to everything"
    path = tmp_path / "ids.json"
    path.write_text(json.dumps(["a", 2]))
    assert run_budget.read_only_ids(path) == {"a", "2"}


def test_the_counts_of_a_group_cover_only_its_own_ads(monkeypatch, tmp_path, capsys):
    """Activity prints "<group>: N ads at or above the line": it was the whole list's count (872) for the 17 Applied, Saved and Keep ads."""
    kept, other, fresh = row("kept"), row("other"), row("fresh", firstSeen="2026-12-06T13:00:00+00:00")
    rows = [kept, other, fresh]
    entries = {f"k{i}": entry(r, 90) for i, r in enumerate(rows)}
    ctx = SimpleNamespace(cv={"sha256": "cv1"}, model_key="p/m")
    monkeypatch.setattr(jobops_fit, "_context", lambda args: (ctx, {}, {}))
    monkeypatch.setattr(jobops_fit, "scored_rows", lambda path: rows)
    monkeypatch.setattr(jobops_fit, "read_store", lambda path: entries)
    store = tmp_path / "store.json"
    store.write_text("{}")
    protected = tmp_path / "protected.json"
    protected.write_text(json.dumps(["kept"]))

    def counts(group):
        args = SimpleNamespace(min_fit_score=70, emit_fit_ids=tmp_path / "ids.json", store=store, scored=tmp_path / "v.json", group=group,
                               run_start="2026-12-06T12:00:00+00:00", protected_ids=protected)
        assert jobops_fit.emit_fit_ids(args) == 0
        return run_budget.parse_summary(capsys.readouterr().out, "fit-line")

    assert counts("protected")["atOrAbove"] == 1
    assert counts("new")["atOrAbove"] == 1
    assert counts("backlog")["atOrAbove"] == 1
    assert json.loads((tmp_path / "ids.json").read_text()) == ["fresh", "kept", "other"], "the ids file stays whole: each step narrows it to its group"


# --- the reading ceiling (owner decision 2026-12-08) -----------------------------------------------------------------------------
READ = {"llmFacts": {"_fingerprint": "f"}}


def scored(job_id: str, score: int, **over) -> dict:
    return row(job_id, jobopsScore=score, **over)


def test_the_ceiling_takes_the_top_scores_and_never_fills_up_from_under_the_line():
    rows = [scored("a", 95), scored("b", 80), scored("c", 70), scored("under", 69), scored("closed", 99, isClosed=True), scored("elsewhere", 99)]
    active = {"a", "b", "c", "under", "closed"}
    assert jobops_fit.reading_top_ids(rows, 70, 2, active) == ["a", "b"]
    assert jobops_fit.reading_top_ids(rows, 70, 600, active) == ["a", "b", "c"], "a ceiling, not a target"
    assert jobops_fit.reading_top_ids(rows, 70, 0, active) == []


def test_a_read_ad_keeps_its_slot_so_reading_never_moves_the_ceiling_down_the_list():
    blocked = {"blockedBy": [{"kind": "language"}]}
    rows = [scored("read_then_blocked", 95, **blocked, **READ), scored("blocked_unread", 99, **blocked), scored("next", 80), scored("below", 75)]
    assert jobops_fit.reading_top_ids(rows, 70, 2) == ["read_then_blocked", "next"], "a block that needed no reading takes no slot"


def test_at_the_same_score_an_ad_already_read_wins_so_a_tie_costs_nothing():
    rows = [scored("new", 80, firstSeen="2026-12-08T00:00:00+00:00"), scored("old_read", 80, firstSeen="2026-12-01T00:00:00+00:00", **READ)]
    assert jobops_fit.reading_top_ids(rows, 70, 1) == ["old_read"]


def test_the_ceiling_list_is_separate_and_the_list_classification_uses_is_unchanged(monkeypatch, tmp_path):
    rows = [row("a"), row("b"), row("c")]
    entries = {f"k{i}": entry(r, s) for i, (r, s) in enumerate(zip(rows, (90, 80, 75)))}
    ctx = SimpleNamespace(cv={"sha256": "cv1"}, model_key="p/m")
    monkeypatch.setattr(jobops_fit, "_context", lambda args: (ctx, {}, {}))
    monkeypatch.setattr(jobops_fit, "scored_rows", lambda path: rows)
    monkeypatch.setattr(jobops_fit, "read_store", lambda path: entries)
    store = tmp_path / "store.json"
    store.write_text("{}")
    args = SimpleNamespace(min_fit_score=70, emit_fit_ids=tmp_path / "ids.json", store=store, scored=tmp_path / "v.json",
                           emit_reading_ids=tmp_path / "top.json", reading_top=1, active_json=None)
    assert jobops_fit.emit_fit_ids(args) == 0
    assert json.loads((tmp_path / "ids.json").read_text()) == ["a", "b", "c"]
    assert json.loads((tmp_path / "top.json").read_text()) == ["a"]


def test_applied_saved_and_keep_ads_are_not_held_to_the_ceiling_but_still_need_the_line(monkeypatch, tmp_path):
    """Owner decision 2026-12-08."""
    rows = [row("top"), row("second"), row("kept"), row("kept_low")]
    entries = {f"k{i}": entry(r, s) for i, (r, s) in enumerate(zip(rows, (90, 85, 75, 60)))}
    ctx = SimpleNamespace(cv={"sha256": "cv1"}, model_key="p/m")
    monkeypatch.setattr(jobops_fit, "_context", lambda args: (ctx, {}, {}))
    monkeypatch.setattr(jobops_fit, "scored_rows", lambda path: rows)
    monkeypatch.setattr(jobops_fit, "read_store", lambda path: entries)
    store = tmp_path / "store.json"
    store.write_text("{}")
    active = tmp_path / "active.json"
    active.write_text(json.dumps([{"id": r["jobId"], "ownerProtected": r["jobId"].startswith("kept")} for r in rows]))
    args = SimpleNamespace(min_fit_score=70, emit_fit_ids=tmp_path / "ids.json", store=store, scored=tmp_path / "v.json",
                           emit_reading_ids=tmp_path / "top.json", reading_top=1, active_json=active)
    assert jobops_fit.emit_fit_ids(args) == 0
    assert sorted(json.loads((tmp_path / "top.json").read_text())) == ["kept", "top"]
