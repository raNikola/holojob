"""The offline mapping variants compare against the production mapping: with the M-out coverage the variant chain must equal fit_p3.categorize,
or every movement the harness reports would be partly an artefact of the copy. Synthetic ratings only; no data/ path is read."""

from __future__ import annotations

import itertools
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for sub in ("cv_analysis", "llm", "job_scoring"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

from calibration import fit_mapping_variants as fmv  # noqa: E402
from calibration import fit_p3  # noqa: E402

T = {"excellentCoverage": 0.75, "strongCoverage": 0.5, "weakCoverageCore": 0.3333, "weakCoveragePartial": 0.5, "reliableResolvedShare": 0.5}
CORE_MIXES = [(), ("shown",), ("missing",), ("unclear",), ("contradicted",), ("shown", "missing"), ("shown", "unclear", "unclear"),
              ("shown", "transferable", "missing", "missing"), ("contradicted", "contradicted", "shown"), ("transferable", "unclear", "missing"),
              ("shown", "shown", "shown", "contradicted"), ("missing", "missing", "unclear", "shown")]


def ratings(R, T_, I, S, D, mix):
    C = {f"c{i}": {"mark": "core", "status": s, "evidence": None} for i, s in enumerate(mix)}
    C["sec"] = {"mark": "secondary", "status": "shown", "evidence": None}
    return {"R": R, "T": T_, "I": I, "S": S, "D": D, "C": C, "functionQuote": "q", "transferQuote": "q", "interestsQuote": "q", "domainQuote": "q"}


def grid():
    for R, T_, I, S, D, mix, second in itertools.product(("core", "partial", "different", "unclear"), ("direct", "transferable", "none", "unclear"),
                                                         ("aligned", "conflicting", "unclear"), ("match", "above1", "above2", "below1", "unclear"),
                                                         ("match", "different", "unknown"), CORE_MIXES, (None, "other", "target")):
        yield ratings(R, T_, I, S, D, mix), second


def test_mout_chain_equals_production_mapping():
    for r, second in grid():
        prod = fit_p3.categorize(r, second, T)
        mine = fmv.chain(r, second, T, fmv.coverage(r["C"], missing_in=False), missing_resolved=False)
        assert (mine["category"], mine["rule"], mine["reason"], mine["reliable"]) == (prod["category"], prod["rule"], prod["reason"], prod["reliable"]), r


def test_missing_in_never_raises_coverage():
    for mix in CORE_MIXES:
        C = ratings("core", "direct", "aligned", "match", "match", mix)["C"]
        out, inn = fmv.coverage(C, False)["coverage"], fmv.coverage(C, True)["coverage"]
        assert out is None or inn is not None and inn <= out


AD = "We need someone to own the roadmap and run discovery interviews with customers."


def test_unknown_core_id_counts_as_unclear_core_unit():
    """Task A (owner, 2026-11-30): a cited core id outside the closed list is one unclear core unit, with the same quote rule as a known id."""
    raw = {"competencies": [
        {"id": "made_up_id", "mark": "core", "quote": "own the roadmap"},
        {"id": "made_up_id", "mark": "core", "quote": "run discovery interviews"},  # same id twice: one unit
        {"id": "unquoted_id", "mark": "core", "quote": "not in the ad"},            # a known id would be demoted: never core
        {"id": "secondary_id", "mark": "secondary", "quote": "own the roadmap"},    # not core: never in coverage
        {"id": "known_id", "mark": "core", "quote": "own the roadmap"},             # known: production anchoring handles it
    ]}
    assert fmv.unknown_core_units(raw, {"known_id"}, AD) == {"unknown:made_up_id": {"mark": "core", "status": "unclear", "evidence": None}}


def test_unknown_core_unit_only_ever_moves_a_row_to_possible_and_the_baseline_ignores_it():
    """The unit is unclear: it is outside every coverage denominator and can only cost reliability, so a row keeps its category or becomes Possible.
    The baseline stays the production mapping whatever is passed."""
    unknown = {"unknown:x": {"mark": "core", "status": "unclear", "evidence": None}}
    pairs = {"p3-mout-unk-v1": fmv.BASELINE, "p3-min-relA-v2": "p3-min-relA-v1", "p3-min-relB-v2": "p3-min-relB-v1"}
    moved = 0
    for r, second in grid():
        assert fmv.categorize(r, second, fmv.BASELINE, T, unknown)["category"] == fit_p3.categorize(r, second, T)["category"]
        for with_step, without in pairs.items():
            a, b = fmv.categorize(r, second, with_step, T, unknown), fmv.categorize(r, second, without, T)
            assert a["coverage"]["core"] == b["coverage"]["core"] + 1
            assert a["coverage"]["coverage"] == b["coverage"]["coverage"]
            assert a["category"] in (b["category"], "Possible"), (with_step, r)
            moved += a["category"] != b["category"]
    assert moved  # the step is live on this grid
