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
