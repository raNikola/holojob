"""Revolut (public ad title), 2026-12-06: two identical copies scored 63 and 70 partly because a re-sighted ad lost the remote flag read from its text."""

import deferred_fetch
from providers.jobspy_provider import JobSpyProvider


class NoFetch:
    def fetch(self, ads):
        assert ads == []
        return {}, []


def test_a_resighted_ad_keeps_the_remote_flag_that_came_with_its_stored_text():
    text = "Remote role. Own the fraud product roadmap with engineering and data. " * 6
    stored = deferred_fetch.StoredText({"920a": {"job": {"description": text, "isRemote": True}}})
    again = {"jobId": "920a", "title": "Lead Product Owner (Fraud)", "company": "Revolut", "location": "", "site": "linkedin",
             "description": "", "isRemote": False}  # the search row: no description, so no remote flag
    found, _, _ = JobSpyProvider.__new__(JobSpyProvider)._deferred_filter([again], ["li-1"], [], ["Product Owner"], stored, NoFetch(), [])
    assert [j["isRemote"] for j in found] == [True]


def test_a_flag_already_lost_comes_back_from_a_copy_of_the_posting_in_the_same_place_only():
    """Owner 2026-12-06 (future runs only, the ledger is not rewritten): a copy that lost the flag takes it from the same posting in the same place; another city's copy never lends it."""
    text = "Remote role. Own the fraud product roadmap with engineering and data. " * 6
    base = {"title": "Lead Product Owner (Fraud)", "company": "Revolut", "description": text}
    stored = deferred_fetch.StoredText({"a": {"job": {**base, "location": "London", "isRemote": True}}, "b": {"job": {**base, "location": "London", "isRemote": False}},
                                        "c": {"job": {**base, "location": "Berlin", "isRemote": False}}})
    assert stored.remote("b", {**base, "location": "London"}) is True
    assert stored.remote("c", {**base, "location": "Berlin"}) is False
    assert stored.remote("b") is False, "without the ad itself nothing is looked up"
