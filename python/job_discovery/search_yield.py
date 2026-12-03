"""Which narrower searches of a capped search spend the extra-search budget.

A capped search (for example "Product Manager" in Europe) is cut into pieces (one per country, then one per term qualifier). The budget
(`maxExtraSearchesPerRun`) does not reach every piece. It is spent in three shares (owner decision 2026-12-03):

1. **Coverage** (`extraSearchCoverageSlots`, 11): first, every capped base search gets one first-level piece, so no term goes without. Only the
   first level: a piece of a piece (the term cut of a capped country) never counts. More capped base searches than slots: the first in search order.
   Fewer: the unused slots are spent by yield.
2. **Re-check** (`extraSearchRecheckSlots`, 10): places the yield ranking would not pick, spread through the rest of the run, alternating between
   places never tried and places that returned little (mean at or under `extraSearchLowYieldKept`, the longest untried first). Nothing to look
   at: the slot goes by yield. A market that changes is found again.
3. **Yield** (the rest, 19): the pieces expected to add the most ads.

History is read from the run records of earlier runs (`data/analytics/runs`, the `searches` rows of the LinkedIn source). Signal per piece: `new`,
the ads new to the ledger after dedup that the search was the first to return; a record written before that count existed gives `kept` (past the
title filter, before dedup) instead, unscaled, and the observation says so (`signal`).

- **Estimate:** the mean signal of the place over every term it was searched with, pulled toward the mean of all places by one imaginary
  observation (so a single 0 does not bury a market and a single 40 does not crown one); then the exact (term, place) pair, pulled toward the
  place the same way. A place with no history gets the mean of all places (the neutral default); with no history at all every piece is equal.
- **Diminishing return:** each piece already picked in the same place in this run multiplies the next one there by `extraSearchRepeatDecay`.
- Reads history only; writes nothing. The loader takes the run records as a list so a test never reads the real `data/`.
"""

from __future__ import annotations

from dataclasses import dataclass

import search_split

PRIOR_WEIGHT = 1.0  # imaginary observations at the neutral default that every estimate starts with
SKIP_STATUSES = ("running", "interrupted")  # a run that did not end has no finished rows (and the current run may be one of them)
COVERAGE, YIELD, NEW_PLACE, RECHECK = "coverage", "yield", "new place", "re-check"
NEW_SIGNAL, KEPT_SIGNAL = "new", "kept"


@dataclass(frozen=True)
class Observation:
    """One finished narrower search of an earlier run."""
    term: str
    place: str
    value: int  # the signal below
    started: str  # ISO moment the run started
    cut: str  # "location" (a country of a region) or "term" (a qualified term in a country)
    signal: str = KEPT_SIGNAL  # what `value` counts: "new" (new to the ledger) or "kept" (an older record)


@dataclass
class Candidate:
    """One piece that could run next. `served` and `order` belong to the capped search it comes from (the tie-break that spreads the terms)."""
    term: str
    place: str
    depth: int
    served: int = 0
    order: int = 0
    ref: object = None  # whatever the caller needs to find the piece again


def observations(records: list[dict], *, before: str | None = None) -> list[Observation]:
    """The finished narrower searches of the LinkedIn source in `records` (run records, as run_log reads them), oldest first.
    A rate-limited or failed search says nothing about the place, a run still going or lost has no finished rows, and `before` (an ISO
    moment) leaves out every run that started at or after it."""
    found: list[Observation] = []
    for record in sorted(records, key=lambda r: str(r.get("startedAt") or "")):
        if record.get("status") in SKIP_STATUSES:
            continue
        started = str(record.get("startedAt") or "")
        if before is not None and started >= before:
            continue
        for source in record.get("sources") or []:
            if source.get("name") != "jobspy":
                continue
            rows = source.get("searches") or []
            for row in rows:
                parent = row.get("parent")
                if row.get("kind") != "split" or not isinstance(parent, int) or not 0 <= parent < len(rows):
                    continue
                if row.get("state") not in (search_split.COMPLETE, search_split.CAPPED) or not isinstance(row.get("kept"), int):
                    continue
                cut = rows[parent].get("splitBy")
                if cut in ("location", "term") and row.get("term") and row.get("location"):
                    new = row.get("new")
                    value, signal = (new, NEW_SIGNAL) if isinstance(new, int) else (row["kept"], KEPT_SIGNAL)
                    found.append(Observation(str(row["term"]), str(row["location"]), int(value), started, cut, signal))
    return found


class Ranker:
    """Chooses the next piece, one slot at a time, from the pieces that are left."""

    def __init__(self, history: list[Observation], *, budget: int, coverage_slots: int, recheck_slots: int, low_yield_kept: float, repeat_decay: float) -> None:
        self.budget, self.coverage_slots, self.recheck_slots = int(budget), int(coverage_slots), int(recheck_slots)
        self.low, self.decay = float(low_yield_kept), float(repeat_decay)
        self.covered = 0  # coverage slots spent
        self._signals: dict[str, set[str]] = {}  # place -> the signals its history was counted in
        self._place: dict[str, list] = {}  # place -> [count, kept sum, last started]
        self._pair: dict[tuple[str, str], list] = {}  # (term, place) -> [count, kept sum]
        for obs in history:
            self._add(obs.term, obs.place, obs.value, obs.started)
            self._signals.setdefault(search_split._fold(obs.place), set()).add(obs.signal)
        means = [total / count for count, total, _ in self._place.values()]
        self.neutral = sum(means) / len(means) if means else 1.0  # the same for every piece when there is no history at all
        self.picked_in_place: dict[str, int] = {}
        self.slots = 0
        self.looks = 0  # slots that went to a never-tried or a low-yield place

    def _add(self, term: str, place: str, kept: int, started: str) -> None:
        folded = search_split._fold(place)
        entry = self._place.setdefault(folded, [0, 0, ""])
        entry[0] += 1
        entry[1] += kept
        entry[2] = max(entry[2], started)
        pair = self._pair.setdefault((search_split._fold(term), folded), [0, 0])
        pair[0] += 1
        pair[1] += kept

    def learn(self, term: str, place: str, value: int, started: str) -> None:
        """A piece of this run has answered: the next picks use it (a place that just returned 0 is not picked again, a rich one lifts the rest of its country).
        The neutral default stays what the history made it."""
        self._add(term, place, value, started)

    def basis(self, place: str) -> str:
        """What the earlier runs' history of a place was counted in: "new", "kept", "mixed", or "none"."""
        found = self._signals.get(search_split._fold(place)) or set()
        return "none" if not found else next(iter(found)) if len(found) == 1 else "mixed"

    def place_estimate(self, place: str) -> float:
        entry = self._place.get(search_split._fold(place))
        count, total = (entry[0], entry[1]) if entry else (0, 0)
        return (total + PRIOR_WEIGHT * self.neutral) / (count + PRIOR_WEIGHT)

    def estimate(self, term: str, place: str) -> float:
        """Expected kept ads of one piece, before the repeat decay."""
        base = self.place_estimate(place)
        pair = self._pair.get((search_split._fold(term), search_split._fold(place)))
        count, total = (pair[0], pair[1]) if pair else (0, 0)
        return (total + PRIOR_WEIGHT * base) / (count + PRIOR_WEIGHT)

    def _history_of(self, place: str) -> tuple[int, float, str]:
        entry = self._place.get(search_split._fold(place))
        return (entry[0], entry[1] / entry[0], entry[2]) if entry else (0, 0.0, "")

    def _look_slot(self) -> bool:
        """Is this one of the re-check slots? They are spread evenly over what is left after the coverage slots."""
        left = self.budget - self.covered
        looks = min(self.recheck_slots, left)
        if left <= 0:
            return False
        index = self.slots - self.covered
        return (index + 1) * looks // left > index * looks // left

    def expected(self, candidate: Candidate) -> float:
        """What the piece is expected to add now: its estimate, less for each piece already picked in its place this run."""
        return self.estimate(candidate.term, candidate.place) * self.decay ** self.picked_in_place.get(search_split._fold(candidate.place), 0)

    def choose(self, candidates: list[Candidate]) -> tuple[Candidate, str, float]:
        """(the piece, why it was chosen, the ads it was expected to add). `candidates` must not be empty."""
        picks = lambda c: self.picked_in_place.get(search_split._fold(c.place), 0)  # noqa: E731
        best = lambda pool: min(pool, key=lambda c: (-self.expected(c), c.served, c.order))  # noqa: E731
        chosen, why = None, YIELD
        first = [c for c in candidates if c.depth == 1 and c.served == 0]  # capped base searches that have no piece yet
        if first and self.covered < self.coverage_slots:
            group = min(c.order for c in first)
            chosen, why = best([c for c in first if c.order == group]), COVERAGE
        elif self._look_slot():
            # Only a place this run has not searched yet: a re-check is one look at a place, not two.
            fresh = [c for c in candidates if self._history_of(c.place)[0] == 0 and not picks(c)]
            quiet = [c for c in candidates if 0 < self._history_of(c.place)[0] and self._history_of(c.place)[1] <= self.low and not picks(c)]
            # The look-slots alternate between the two pools (never tried first), so the untried places cannot use up every slot while a low-yield place waits.
            pools = ((fresh, NEW_PLACE), (quiet, RECHECK)) if self.looks % 2 == 0 else ((quiet, RECHECK), (fresh, NEW_PLACE))
            for pool, reason in pools:
                if pool:
                    key = (lambda c: (c.served, c.order)) if reason == NEW_PLACE else (lambda c: (self._history_of(c.place)[2], c.served, c.order))
                    chosen, why = min(pool, key=key), reason
                    self.looks += 1
                    break
        if chosen is None:
            chosen, why = best(candidates), YIELD
        value = self.expected(chosen)
        place = search_split._fold(chosen.place)
        self.picked_in_place[place] = self.picked_in_place.get(place, 0) + 1
        self.slots += 1
        self.covered += why == COVERAGE
        return chosen, why, value
