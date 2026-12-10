"""Scoring after the role class was retired (owner decision 2026-12-10): nothing reads or stamps `roleClass`.

Scoring 1.7 had made a Fit 3 class "target" on-track (gate, off-track cap, unrelated-title cap) and 1.6 capped "other" at Weak. Both are gone: the track test
decides alone, and a stored class on a row, whatever it is, changes no score. Synthetic ads only: no test reads the owner's data.
"""

from __future__ import annotations

import ast
import inspect

import pytest

import scorer
from match_engine import gates
from scorer import role_on_track, score_job
from test_scoring_16 import BANK, intel, job

TRACKS = {"product_management", "product_ownership", "program_management"}
MISREAD = {"roleTrack": "project_delivery", "roleTrackEvidence": "coordinate delivery of the programme"}


def ad_row(cls, title="Product Delivery Manager", facts=None, **kw):
    row = job(title=title, **kw)
    row["llmFacts"] = {**(row.get("llmFacts") or {}), **(MISREAD if facts is None else facts)}
    if cls is not None:
        row["roleClass"] = cls
    return row


@pytest.mark.parametrize("cls", ["target", "adjacent", "other", "not available", None])
def test_a_stored_class_changes_no_answer_of_the_track_test(cls):
    assert role_on_track(ad_row(cls), TRACKS) is False
    assert role_on_track(ad_row(cls, facts={"roleTrack": "product_management", "roleTrackEvidence": "owns the roadmap"}), TRACKS) is True
    assert role_on_track(ad_row(cls), None) is None  # unknown never lowers
    assert role_on_track(ad_row(cls, facts={"roleTrack": "engineering"}), TRACKS) is None  # no evidence quote


@pytest.mark.parametrize("cls", ["target", "adjacent", "other", "not available"])
def test_a_stored_class_changes_neither_the_gate_nor_the_score(cls):
    bare = ad_row(None)
    with_class = ad_row(cls)
    assert gates.role_family_result(with_class, "product") == gates.role_family_result(bare, "product")
    a, b = score_job(bare, intel(**BANK)), score_job(with_class, intel(**BANK))
    assert (a["matchScore"], a["matchLabel"], a["reasons"]) == (b["matchScore"], b["matchLabel"], b["reasons"])


def test_nothing_in_the_scoring_path_reads_or_stamps_the_class():
    import import_job_url
    import rescore_kept
    import run_scoring
    import run_budget
    for module in (scorer, gates, run_scoring, import_job_url, rescore_kept, run_budget):
        names = {n.value for n in ast.walk(ast.parse(inspect.getsource(module))) if isinstance(n, ast.Constant) and isinstance(n.value, str)}
        assert "roleClass" not in names, module.__name__
        assert "import role_class" not in inspect.getsource(module), module.__name__
