"""Muted companies (owner brief 2026-12-10): paid steps turn away a muted company's ads, protected and hand-entered ads are never turned away, Unmute restores, an aggregator
placeholder cannot be muted. No network, no model."""

import json
import os
import stat
from pathlib import Path
from types import SimpleNamespace

import company_mutes as cm
import run_budget
import run_rescrape
from ledger_io import cut_over_ledger


def entry(company, **job):
    return {"job": {"company": company, **job}, "companyKey": "acme"}  # the ledger's lenient key, which a mute must not use


LEDGER = {
    "a1": entry("Acme Inc."), "a2": entry("ACME"), "a3": entry("Acme"), "b1": entry("Beta Ltd"),
    "u1": entry("Unknown"), "m1": entry("Acme", manualEntry=True),
}


def test_mute_and_unmute_round_trip_with_a_private_file():
    assert cm.mute("Acme Inc.")["ok"]
    assert cm.employer_key("ACME") in cm.muted_keys() and cm.is_muted("Acme") and cm.is_muted("The ACME, Inc.")
    assert not cm.is_muted("Acme Group") and not cm.is_muted("Acme Labs") and not cm.is_muted("Acme Technologies")
    assert stat.S_IMODE(os.stat(cm.path()).st_mode) == 0o600
    again = cm.mute("acme")  # the same company under another spelling: still one entry
    assert again["ok"] and len(again["muted"]) == 1
    assert cm.unmute(cm.employer_key("Acme"))["ok"] and not cm.muted_keys()
    assert cm.unmute("acme")["ok"] is False


def test_the_strict_key_matches_the_shared_cases():
    cases = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "employer-keys.json").read_text(encoding="utf-8"))["cases"]
    for name, key in cases:
        assert cm.employer_key(name) == key, name


def test_a_mute_stored_under_the_old_lenient_key_is_moved_to_the_key_of_its_name_and_the_watchlist_is_untouched():
    cm.path().parent.mkdir(parents=True, exist_ok=True)
    cm.path().write_text(json.dumps({"version": 1, "updatedAt": None, "muted": {"acme": {"name": "Acme Group", "mutedAt": "2026-12-01T00:00:00+00:00"}}}), encoding="utf-8")
    assert cm.muted_keys() == {"acme group"}  # already right in memory, before any rewrite
    assert cm.get()["muted"][0]["key"] == "acme group"
    assert list(json.loads(cm.path().read_text(encoding="utf-8"))["muted"]) == ["acme group"]  # and rewritten once
    assert cm.is_muted("Acme Group") and not cm.is_muted("Acme")


def test_an_aggregator_placeholder_cannot_be_muted_and_never_matches():
    for name in ("Unknown", "YC Startup", "  ", "n/a"):
        assert cm.mute(name)["ok"] is False
    assert cm.muted_keys() == set()
    assert cm.is_muted("Unknown", {"unknown"}) is False  # even a hand-edited file cannot mute a feed


def test_the_paid_steps_leave_out_a_muted_companys_ads_but_never_a_protected_or_hand_entered_one():
    keys = {cm.employer_key("Acme")}
    assert cm.excluded_ids(LEDGER, set(), keys) == {"a1", "a2", "a3"}  # not b1, not the placeholder, not the hand-entered m1
    assert cm.excluded_ids(LEDGER, {"a2"}, keys) == {"a1", "a3"}  # Saved, Applied or Keep: a2 stays in
    assert cm.excluded_ids(LEDGER, {"a1", "a2", "a3"}, keys) == set()
    assert cm.excluded_ids(LEDGER, set(), set()) == set()  # nothing muted, nothing excluded


def test_an_unreadable_mutes_file_mutes_nothing_and_is_left_as_it_is():
    cm.path().parent.mkdir(parents=True, exist_ok=True)
    cm.path().write_text("{not json", encoding="utf-8")
    assert cm.muted_keys() == set()
    assert cm.mute("Acme")["ok"] is False and cm.path().read_text(encoding="utf-8") == "{not json"


def test_run_budget_turns_an_excluded_ad_away_from_every_group_and_only_that_ad(tmp_path, monkeypatch):
    path = tmp_path / "muted-ads.json"
    path.write_text(json.dumps(["a1"]), encoding="utf-8")
    monkeypatch.setenv(run_budget.EXCLUDED_ENV, str(path))
    new = {"jobId": "a1", "firstSeen": "2026-12-10T10:00:00+00:00"}
    other = {"jobId": "b1", "firstSeen": "2026-12-10T10:00:00+00:00"}
    for group in (None, "new", "existing", "backlog", "rank", "protected"):
        assert run_budget.in_group(new, group, {}, "2026-12-10T09:00:00+00:00", set()) is False
    assert run_budget.in_group(other, "new", {}, "2026-12-10T09:00:00+00:00", set()) is True
    assert run_budget.in_group(other, None, {}, None) is True
    monkeypatch.delenv(run_budget.EXCLUDED_ENV)
    assert run_budget.in_group(new, "new", {}, "2026-12-10T09:00:00+00:00", set()) is True  # no list, nothing excluded


def _budget(tmp_path, active, active_ok=True):
    active_file = tmp_path / "active.json"
    active_file.write_text(json.dumps(active), encoding="utf-8")
    return SimpleNamespace(rb=run_budget, active_ok=active_ok, active_file=active_file, excluded_file=tmp_path / "muted-ads.json")


def test_rescrape_writes_the_exclusion_list_without_a_protected_ad(tmp_path, monkeypatch):
    ledger = tmp_path / "data" / "jobs" / "job_history.json"
    ledger.parent.mkdir(parents=True)
    ledger.write_text(json.dumps({"jobs": LEDGER}), encoding="utf-8")
    cut_over_ledger(ledger)
    monkeypatch.setattr(run_rescrape, "ROOT", tmp_path)
    monkeypatch.setenv("HOLOJOB_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv(run_budget.EXCLUDED_ENV, raising=False)
    cm.mute("Acme")
    record = {"issues": []}
    fake = _budget(tmp_path, [{"id": "a2", "ownerProtected": True}, {"id": "a1", "ownerProtected": False}])
    try:
        run_rescrape.PaidBudget.prepare_excluded(fake, record)
        assert os.environ[run_budget.EXCLUDED_ENV] == str(fake.excluded_file)
        assert set(json.loads(fake.excluded_file.read_text())) == {"a1", "a3"}  # a2 is Saved/Applied/Keep: never left out
        assert record["mutedCompanies"] == {"companies": 1, "adsLeftOut": 2}
    finally:
        os.environ.pop(run_budget.EXCLUDED_ENV, None)


def test_rescrape_excludes_nothing_and_says_so_when_the_active_list_is_unknown(tmp_path, monkeypatch):
    monkeypatch.delenv(run_budget.EXCLUDED_ENV, raising=False)
    cm.mute("Acme")
    record = {"issues": []}
    run_rescrape.PaidBudget.prepare_excluded(_budget(tmp_path, [], active_ok=False), record)
    assert run_budget.EXCLUDED_ENV not in os.environ and "mutedCompanies" not in record
    assert any("Muted companies" in issue["message"] for issue in record["issues"])


def test_a_missing_or_unreadable_exclusion_file_excludes_nothing(tmp_path, monkeypatch):
    monkeypatch.setenv(run_budget.EXCLUDED_ENV, str(tmp_path / "nope.json"))
    assert run_budget.excluded_ids() == frozenset()
    bad = tmp_path / "bad.json"
    bad.write_text("oops", encoding="utf-8")
    monkeypatch.setenv(run_budget.EXCLUDED_ENV, str(bad))
    assert run_budget.excluded_ids() == frozenset()
