# TD-17: scoring pass speed (plan, 2026-12-19)

## Where the time goes

- On the database master (baseline 2026-12-18, `storage-baseline-raw/python-2026-12-18-stage7.json`, 25k rows): `score_jobs` 280 s; loading the inputs and serialising
  about 3 s. So the cost is per-row CPU. Writing the scored store to the database and the pre-Recalculate snapshot are not in that measurement.
- Two earlier rounds (DECISIONS "Scoring pass speed", 2026-12-09 and 2026-12-14) made the pass parallel and removed the repeated work they found. They left
  `domain_transfer._has`, the language scan and others as "no exact shortcut found".
- cProfile of `score_job` on 2,000 seeded synthetic ads today: `domain_transfer.assess` 32 % (`_has`, one regex search per marker per text), `language_demands` 21 %
  (every language pattern over every clause), `term_tokens` 16 % (about 15 calls a row). Synthetic shares are indicative.

## Changes (each exact by construction)

| Change | Why the output cannot differ |
|---|---|
| `domain_transfer._has`: return False when `marker not in text` | the pattern is the literal marker between two lookarounds, no flags |
| `gates`: one combined language-name pattern; a clause it does not match is skipped | each pattern is `\b(?:x)\b` without flags, so the alternation of all matches exactly when one of them does; a clause with no name adds nothing |
| `text_utils.term_tokens`: remember recent texts, hand out a new set each time | a pure function of an immutable string |

Acceptance: new test against the old definitions (edge cases and every marker / language); every field of every scored row and the order equal, old tree against
new tree, on several seeded corpora. Real proof and real timing are the owner's run (`scripts/measure_scoring_pass.py`).

## Proposals only (not built)

- Skipping rows whose inputs did not change between the two passes of a run: the largest gain, not provably identical (DECISIONS, 2026-12-14).
- Measuring the database write of the scored store and the snapshot inside a pass; neither is in the baseline script.

Benchmark: none; `job-ops/orchestrator/src/server/pipeline` (stages as files) is a structure reference, not a speed one, and nothing here changes structure.
