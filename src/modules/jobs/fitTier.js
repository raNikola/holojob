// Fit of the Jobs list's rows (owner decision 2026-12-01: job-ops replaces P3). Nothing is scored here.
//
// The list shows the job-ops fit score (`jobopsScore`, stamped by python/job_scoring/jobops_fit.py from the stored answer) as a chip, "Fit 82",
// and counts open ads in four buckets: recommended (score at or above Settings minFitScore), below the minimum, not scored, Blocked. A stale
// answer counts by its score and carries a "Stale" mark. The P3 categories (Excellent / Strong / Possible / Weak / Irrelevant) are no longer a
// tier, a count or a reason to move an ad: they stay only as a collapsed old value on Job Details, and the stored P3 answers are kept.
//
// `listGroupOf` is not shown anywhere: it groups the Active list for the paid steps' backlog pass (`scripts/list-active-groups.js`,
// run_budget.BACKLOG_TIERS) by the rule from before P3: the old Fit Score (70+ strong, 55-69 possible, else or a Skip verdict weak), with the
// same cut-offs as run_budget.tier_rank (STRONG_MIN / POSSIBLE_MIN).

import { fitScoreOf as oldFitScoreOf, isNotRead } from './matchScore.js'
import { isClosedAd } from './jobHistory.js'
import { fitScoreOf, isStaleFitScore, rankScoreOf } from './listRanking.js'

export const BAND_RECOMMENDED = 'recommended'
export const BAND_BELOW_MIN = 'belowMin'
export const BAND_NOT_SCORED = 'notScored'
export const BAND_BLOCKED = 'blocked'
export const BAND_EXCLUDED = 'excludedClosed' // closed or expired, left out of Recommended by the ranking layer's setting
export const FIT_BANDS = [
  { id: BAND_RECOMMENDED, label: 'Recommended' },
  { id: BAND_BELOW_MIN, label: 'Below minimum' },
  { id: BAND_NOT_SCORED, label: 'Not scored' },
  { id: BAND_BLOCKED, label: 'Blocked' },
]

export const isBlockedRow = (row) => (row?.blockedBy || []).length > 0 || row?.applyRecommendation === 'Blocked'

/** Settings minFitScore when it is a whole number 0..100, else null (the caller then cannot tell recommended from below the minimum). */
export const validMinFitScore = (value) => (Number.isInteger(value) && value >= 0 && value <= 100 ? value : null)

/** The line of the recommended cut: Settings minFitScore, or (ranking layer, percentile) a score that need not be a whole number. Null when there is none. */
export const validFitLine = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/**
 * The bucket of a row: Blocked first, then by the job-ops score (less the ranking layer's adjustments, `rankScoreOf`, when it is on) against `line`. Without a
 * valid line a scored row has no bucket of its own (null), so nothing is called recommended on a guessed line. A closed or expired ad the ranking layer
 * leaves out of Recommended (`rankExcluded`, a setting) is in its own bucket.
 */
export function fitBandOf(row, line) {
  if (isBlockedRow(row)) return BAND_BLOCKED
  const score = rankScoreOf(row)
  if (score === null) return BAND_NOT_SCORED
  const min = validFitLine(line)
  if (min === null) return null
  if (row?.rankExcluded === true) return BAND_EXCLUDED
  return score >= min ? BAND_RECOMMENDED : BAND_BELOW_MIN
}

/** Whether the row is in the recommended list: scored at or above the minimum, not Blocked, not closed. */
export const isRecommended = (row, minFitScore) => !isClosedAd(row) && fitBandOf(row, minFitScore) === BAND_RECOMMENDED

/** `{ recommended, belowMin, notScored, blocked, excludedClosed, scored }` over `rows`; `include` leaves rows out (closed ads, by default). Every row counts once. */
export function fitBandCounts(rows, minFitScore, include = (row) => !isClosedAd(row)) {
  const counts = { recommended: 0, belowMin: 0, notScored: 0, blocked: 0, excludedClosed: 0, scored: 0 }
  for (const row of rows || []) {
    if (!include(row)) continue
    const band = fitBandOf(row, minFitScore)
    if (band) counts[band] += 1
    if (band !== BAND_BLOCKED && fitScoreOf(row) !== null) counts.scored += 1
  }
  return counts
}

/** The chip text of a scored row ("Fit 82"), or null without a score. */
export const fitChipLabel = (row) => (fitScoreOf(row) === null ? null : `Fit ${fitScoreOf(row)}`)
export { isStaleFitScore }

/** The pre-P3 tier of a row by the old Fit Score, for the paid steps' backlog order only (never shown): strong, possible, weak, or null. */
export function selectionTierOf(row) {
  if (isBlockedRow(row)) return null
  const score = oldFitScoreOf(row)
  if (score === null) return null
  if (row.applyRecommendation === 'Skip') return 'weak'
  return score >= 70 ? 'strong' : score >= 55 ? 'possible' : 'weak'
}

/** The group of a row for the backlog pass and measurements: not read, closed, blocked, the selection tier, or unscored. */
export function listGroupOf(row) {
  if (isNotRead(row)) return 'notRead'
  if (isClosedAd(row)) return 'closed'
  if (isBlockedRow(row)) return 'blocked'
  return selectionTierOf(row) ?? 'unscored'
}

/**
 * "Many unknown musts" (owner decision 2026-11-23, display only): among the MUST requirements of a current engine answer, the count with status
 * UNKNOWN or NOT_EVIDENCED; the label shows at 30% or more of the musts. Preferred requirements and the language gate are not counted.
 * Order and counts never read this. Returns { unknown, total } or null without an engine answer or without musts.
 */
export const MANY_UNKNOWN_MUSTS_PERCENT = 30

export function unknownMustCounts(row) {
  const shadow = row?.engineShadow
  if (!shadow || shadow.error || !Array.isArray(shadow.requirements)) return null
  const musts = shadow.requirements.filter((r) => r?.importance === 'must')
  if (musts.length === 0) return null
  const unknown = musts.filter((r) => r.status === 'UNKNOWN' || r.status === 'NOT_EVIDENCED').length
  return { unknown, total: musts.length }
}

/** The label text ("4 of 9 musts unknown") or null when the row is under the threshold or has no engine answer. */
export function manyUnknownMustsLabel(row) {
  const counts = unknownMustCounts(row)
  if (!counts || counts.unknown * 100 < MANY_UNKNOWN_MUSTS_PERCENT * counts.total) return null
  return `${counts.unknown} of ${counts.total} musts unknown`
}

/**
 * "Ad not read: sponsorship and language not checked" (owner decision 2026-11-23, display only): a row scored without the ad's extracted facts
 * (`aiEnrichment: 'missing'`, set by run_scoring) has had no sponsorship or language check, so no Blocked flag from those can apply yet.
 * It changes no score, count or order. Null for a row whose ad was read.
 */
export const AD_NOT_READ_LABEL = 'Ad not read: sponsorship and language not checked'
export const adNotReadLabel = (row) => (row?.aiEnrichment === 'missing' ? AD_NOT_READ_LABEL : null)
