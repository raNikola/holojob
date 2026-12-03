"""Which narrower searches of a capped search spend the extra-search budget: ranked by what the same places returned before.

A capped search (for example "Product Manager" in Europe) is cut into pieces (one per country, then one per term qualifier). The budget
(`maxExtraSearchesPerRun`) does not reach every piece, so the pieces are ranked by the expected number of ads they keep, read from the
run records of earlier runs (`data/analytics/runs`, the `searches` rows of the LinkedIn source). Own proposal, owner brief 2026-12-03.

- **Signal:** `kept` of a piece (ads past the title filter, before dedupe; the run record holds nothing finer). It is a floor for a capped piece.
- **Estimate:** the mean kept of the place over every term it was searched with, pulled toward the mean of all places by one imaginary
  observation (so a single 0 does not bury a market and a single 40 does not crown one); then the exact (term, place) pair, pulled toward the
  place the same way. A place with no history gets the mean of all places (the neutral default); with no history at all every piece is equal.
- **Diminishing return:** each piece already picked in the same place in this run multiplies the next one there by `extraSearchRepeatDecay`,
  because two terms in one country overlap.
- **Re-check share:** `extraSearchRecheckShare` of the slots (spread evenly through the run) go to places the estimate would not pick: places never
  tried, alternating with places whose mean kept is at or under `extraSearchLowYieldKept` (the longest untried first). A market that changes is found again.
- Reads history only; writes nothing. The loader takes the run records as a list so a test never reads the real `data/`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import search_split

PRIOR_WEIGHT = 1.0  # imaginary observations at the neutral default that every estimate starts with
SKIP_STATUSES = ("running", "interrupted")  # a run that did not end has no finished rows (and the current run may be one of them)
YIELD, NEW_PLACE, RECHECK = "yield", "new place", "re-check"


@dataclass(frozen=True)
class Observation:
    """One finished narrower search of an earlier run."""
    term: str
    place: str
    kept: int
    started: str  # ISO moment the run started
    cut: str  # "location" (a country of a region) or "term" (a qualified term in a country)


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
                    found.append(Observation(str(row["term"]), str(row["location"]), int(row["kept"]), started, cut))
    return found


class Ranker:
    """Chooses the next piece, one slot at a time, from the pieces that are left."""

    def __init__(self, history: list[Observation], *, recheck_share: float, low_yield_kept: float, repeat_decay: float) -> None:
        self.share, self.low, self.decay = float(recheck_share), float(low_yield_kept), float(repeat_decay)
        self._place: dict[str, list] = {}  # place -> [count, kept sum, last started]
        self._pair: dict[tuple[str, str], list] = {}  # (term, place) -> [count, kept sum]
        for obs in history:
            self._add(obs.term, obs.place, obs.kept, obs.started)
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

    def learn(self, term: str, place: str, kept: int, started: str) -> None:
        """A piece of this run has answered: the next picks use it (a place that just returned 0 is not picked again, a rich one lifts the rest of its country).
        The neutral default stays what the history made it."""
        self._add(term, place, kept, started)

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

    def _explore_slot(self) -> bool:
        return math.floor(round((self.slots + 1) * self.share, 9)) > math.floor(round(self.slots * self.share, 9))

    def expected(self, candidate: Candidate) -> float:
        """What the piece is expected to add now: its estimate, less for each piece already picked in its place this run."""
        return self.estimate(candidate.term, candidate.place) * self.decay ** self.picked_in_place.get(search_split._fold(candidate.place), 0)

    def choose(self, candidates: list[Candidate]) -> tuple[Candidate, str, float]:
        """(the piece, why it was chosen, the kept ads it was expected to add). `candidates` must not be empty."""
        picks = lambda c: self.picked_in_place.get(search_split._fold(c.place), 0)  # noqa: E731
        chosen, why = None, YIELD
        if self._explore_slot():
            # Only a place this run has not searched yet: a re-check is one look at a place, not two.
            fresh = [c for c in candidates if self._history_of(c.place)[0] == 0 and not picks(c)]
            quiet = [c for c in candidates if 0 < self._history_of(c.place)[0] and self._history_of(c.place)[1] <= self.low and not picks(c)]
            # The look-slots alternate between the two pools (never tried first), so the untried places cannot use up every slot while a low-yield place waits.
            first_new = self.looks % 2 == 0
            for pool, reason in ((fresh, NEW_PLACE), (quiet, RECHECK)) if first_new else ((quiet, RECHECK), (fresh, NEW_PLACE)):
                if pool:
                    key = (lambda c: (c.served, c.order)) if reason == NEW_PLACE else (lambda c: (self._history_of(c.place)[2], c.served, c.order))
                    chosen, why = min(pool, key=key), reason
                    self.looks += 1
                    break
        if chosen is None:
            chosen, why = min(candidates, key=lambda c: (-self.expected(c), c.served, c.order)), YIELD
        value = self.expected(chosen)
        place = search_split._fold(chosen.place)
        self.picked_in_place[place] = self.picked_in_place.get(place, 0) + 1
        self.slots += 1
        return chosen, why, value
