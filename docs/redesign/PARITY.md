# JS / Python parity fixtures (TD-05)

Status: built 2026-12-15, branch `list-cleanup`. Nothing here changes a product rule.

## What exists

One JSON fixture per rule in `tests/fixtures/parity/`, each a list of `{name, input, expected}` cases. The same file is read by both
`tests/js/parity.test.js` (Vitest) and `tests/python/test_parity_fixtures.py` (pytest), so a case that fails on one side only is a divergence.
The older shared fixture `tests/fixtures/recommended-window.json` (rows and windows, `recommendedWindow.test.js` / `test_recommended_window.py`) stays as it is.

| Fixture | JS side | Python side | Cases |
|---|---|---|---|
| `match-band.json` (the band of a row, with custom cuts, stamps, blocked and not-read rows) | `qualification.js` `matchBandOf` | `recommended_window.match_band`, and `qualification.band` for the matched percent | 24 |
| `match-cuts.json` (Settings to the two cuts in force) | `matchCutsOf` with `DEFAULT_MATCH_CUTS` | `ai_gate.match_thresholds` | 11 |
| `not-read.json` (an ad with no usable text) | `matchScore.js` `isNotRead` | `qualification.usable_text` (negated) | 7 |
| `closed-ad.json` | `jobHistory.js` `isClosedAd` | `recommended_window.window_exclusion == "closed"` | 7 |
| `foreign-ad.json` | `recommendedWindow.js` `foreignAd` | `recommended_window.foreign_ad` | 6 |
| `clear-remote.json` (the "fully remote" phrase and its negations and allowances) | `workAuthorization.js` `clearRemoteText` | `remote_text.clear_remote_text` | 28 |
| `remote-mode.json` (remote by flag, board mode, ad read or clear wording) | `workModeStateOf(job) === 'remote'` | `location_match.is_remote_job` | 17 |
| `deadline-day.json` (the closing day of a board `expiresAt`) | `jobDeadline.js` `deadlineDayOf` | `deadline.deadline_metadata().applyDeadline` | 19 |

## What is NOT duplicated (so no fixture)

- **Blocking and qualification percentages:** decided in Python only (`qualification.py`, `blocking.py`, `eligibility.py`). The JS side reads the stamps (`blockedBy`, `qualification`, `matchPercent`) and names the band. The band is the duplicated part and is covered.
- **Language detection and the language gate:** Python only (`gates.py`, `ad_text_facts.py`). JS reads `adLanguageForeign` and `languageState`; `foreignAd` is covered.
- **Text dates in the ad** ("apply by ..."): Python only (`deadline.date_in_text`). JS shows what the scorer stamped.
- **Salary:** JS formats and filters what `salary.py` parsed; there is no second parser.

## Divergences found

| # | Divergence | Which side the owner sees | Action |
|---|---|---|---|
| 1 | A row with `qualification: "unclear"` and `dataStatus: "not_read"`: JS says "not matched yet" (null), the Python window said "unclear". `qualification.usable_text` (Python) already agrees with JS. | The list (JS). | **Fixed** in `recommended_window.match_band` (one more condition; matches the JS function and `usable_text`). Own decision: a clear bug, no rule change, and the walk's count of such a row follows the list. |
| 2 | A board `expiresAt` in the shape `20261231` or `2026-W10-1`: Python read it (`date.fromisoformat`), JS did not. | The Apply by column (JS), display only. | **Fixed** in `deadline._board_date` (only `YYYY-MM-DD...` is read). Display metadata, reaches no score. |
| 3 | `isRemote`: JS needs `=== true`, Python takes any truthy value (`1`, `"yes"`). | Both, but the data holds a boolean. | **Recorded, not fixed.** No such value is stored; changing either side is a decision for a day the shape changes. |
| 4 | `protectedAd`: JS needs `!== true`, Python any falsy value. Same reasoning. | Both. | **Recorded, not fixed.** |

No other case differs: the clear-remote list and its negation, allowance and people-after rules, the cuts, the not-read flags and the closed-ad rule agree.

## Rule for the future

A new duplicated rule gets a case in the matching fixture in the same commit. A failing case is fixed or recorded here; the fixture is never edited to make it pass.
