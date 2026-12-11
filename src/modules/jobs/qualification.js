// The match of an ad against the profile, as the list shows it (owner spec 2026-12-08). Nothing is decided here: python/job_scoring/qualification.py
// stamps `qualification` ("matched" | "unclear" | "blocked"), `matchPercent`, `matchCoverage` and `requirementMarks`; this file only names the band,
// the same way its `band()` does.

import { isNotRead } from './matchScore.js'

/** The defaults of the two thresholds (Settings matchHighPercent / matchMainPercent, edited on the Jobs page; owner decision 2026-12-09). */
export const DEFAULT_MATCH_CUTS = Object.freeze({ high: 90, main: 65 })

/** `{ high, main }` from the Settings object, or null when they are not two whole numbers 0..100 with the high one not under the main one. */
export function matchCutsOf(settings) {
  const high = settings?.matchHighPercent
  const main = settings?.matchMainPercent
  return [high, main].every((v) => Number.isInteger(v) && v >= 0 && v <= 100) && high >= main ? { high, main } : null
}

/** The matched rows carrying the current thresholds (`matchCuts`, display only), so every reader of a row names the same band. */
export const withMatchCuts = (rows, cuts) => (cuts ? rows.map((row) => (Number.isInteger(row?.matchPercent) ? { ...row, matchCuts: cuts } : row)) : rows)

/** The Jobs page's band tabs beside Recommended (the lower threshold and more) and All active. 'main' is the band between the two thresholds; it overlaps Recommended, which is not exclusive. */
export const MATCH_VIEWS = ['high', 'main', 'unclear', 'low']

/**
 * "high" | "main" | "low" | "unclear" | "blocked", or null for an ad not matched yet. A blocked row is blocked whatever was stamped before.
 * Not read, not matched yet, unclear (owner brief 2026-12-10): an ad with no usable text (`isNotRead`) is "not matched yet" (null) and keeps its Not read badge, whatever was
 * stamped before: a stored `unclear` on such an ad (older versions of qualification.py stamped one) is read as null here, with no rewrite of the record. Unclear is only
 * matching done on usable text whose requirements give no conclusion.
 */
export function matchBandOf(row) {
  if ((row?.blockedBy || []).length > 0 || row?.applyRecommendation === 'Blocked' || row?.qualification === 'blocked') return 'blocked'
  if (row?.qualification === 'unclear') return isNotRead(row) ? null : 'unclear'
  const percent = row?.matchPercent
  if (row?.qualification !== 'matched' || !Number.isInteger(percent)) return null
  const cuts = row.matchCuts ?? DEFAULT_MATCH_CUTS
  if (percent >= cuts.high) return 'high'
  return percent >= cuts.main ? 'main' : 'low'
}

/** Whether matching has run at all: until one ad carries a percentage, the list behaves as it did before. */
export const hasMatches = (rows) => (rows || []).some((row) => Number.isInteger(row?.matchPercent))

/** `{ matchHigh, matchMain, matchLow, unclear, notMatched }` over `rows`; every row that is not blocked counts once. */
export function matchCounts(rows, include) {
  const counts = { matchHigh: 0, matchMain: 0, matchLow: 0, unclear: 0, notMatched: 0 }
  const key = { high: 'matchHigh', main: 'matchMain', low: 'matchLow', unclear: 'unclear' }
  for (const row of rows || []) {
    if (include && !include(row)) continue
    const band = matchBandOf(row)
    if (band !== 'blocked') counts[key[band] ?? 'notMatched'] += 1
  }
  return counts
}

/** The row chip: "Match 84%", "Unclear", or null. */
export function matchChipLabel(row) {
  const band = matchBandOf(row)
  if (band === 'unclear') return 'Unclear'
  return band === 'high' || band === 'main' || band === 'low' ? `Match ${row.matchPercent}%` : null
}

const STATUS_GROUPS = [
  ['met', 'Confirmed'],
  ['partial', 'Partly'],
  ['gap', 'Gaps'],
  ['unknown', 'Unknown: your profile does not say'],
  ['not_checkable', 'Not checkable from a profile'],
]
const CONDITION_WORDS = {
  location: 'the place or work mode is not confirmed',
  language: 'a required language is not confirmed',
  clearance: 'a security clearance requirement is not confirmed',
}
const WHY_WORDS = {
  coverage: 'too few requirements could be checked against your profile',
  nothing_checkable: 'the ad states no requirement a profile can answer',
}

/** What Job Details shows: `{ summary, notes, groups: [{ status, title, items }], stale }`, or null for an ad not matched. */
export function matchDetails(row) {
  const band = matchBandOf(row)
  if (band === null || band === 'blocked') return null
  const marks = Array.isArray(row.requirementMarks) ? row.requirementMarks : []
  const coverage = Number.isInteger(row.matchCoverage) ? ` ${row.matchCoverage}% of the checkable requirements could be judged.` : ''
  const percent = Number.isInteger(row.matchPercent) ? `${row.matchPercent}% of the judged requirements are met.` : 'No percentage.'
  const notes = [
    ...(row.qualificationConditions || []).map((code) => CONDITION_WORDS[code]),
    ...(row.qualificationWhy || []).map((code) => WHY_WORDS[code]),
  ].filter(Boolean)
  return {
    summary: `${band === 'unclear' ? 'Unclear: review this one yourself. ' : ''}${percent}${coverage}`,
    notes,
    groups: STATUS_GROUPS.map(([status, title]) => ({ status, title, items: marks.filter((m) => m?.status === status).map((m) => m.text) })).filter((g) => g.items.length),
    stale: row.qualificationCurrent === false,
    // the drawer reads the slim row: the marks are only in the scored file, which the full page reads
    marksElsewhere: !Array.isArray(row.requirementMarks),
  }
}
