/**
 * What the owner saw on the ad when they applied, frozen on the attempt (`attempt.atApply`, owner brief 2026-12-14).
 * Pure. The browser builds it (only it knows the Jobs-settings thresholds that make `matchBand`); the store keeps the six
 * keys below, type-checked, and stamps `capturedAt` itself. No later update, no backfill: older records have no `atApply`.
 */

import { fitScoreOf } from '../jobs/matchScore.js'
import { matchBandOf } from '../jobs/qualification.js'

export const MATCH_BANDS = ['high', 'main', 'low', 'unclear', 'blocked']
export const AT_APPLY_KEYS = ['fit', 'fitCurrent', 'match', 'matchLabel', 'matchBand', 'capturedAt']
const MAX_TEXT = 60

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_TEXT) : null)

/**
 * `fit` is the JobOps Fit score the list showed at that moment (`fitScoreOf`, a number 0..100), `fitCurrent` whether that JobOps answer
 * was current (`jobopsCurrent`; false = stale), `match` the Match percentage, `matchLabel` the stored label, `matchBand` the band under
 * the thresholds `cuts`. A value the ad does not have is null. The retired P3 category is no longer written. `capturedAt` is added by the server.
 */
export function atApplyOf(job, cuts) {
  return {
    fit: fitScoreOf(job),
    fitCurrent: typeof job?.jobopsCurrent === 'boolean' ? job.jobopsCurrent : null,
    match: Number.isInteger(job?.matchPercent) ? job.matchPercent : null,
    matchLabel: text(job?.matchLabel),
    matchBand: matchBandOf(cuts ? { ...job, matchCuts: cuts } : job),
  }
}

/** The stored value for a client's `atApply`, or null when it is absent; throws a message when it is malformed. */
export function cleanAtApply(raw, capturedAt) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('atApply must be an object')
  for (const key of Object.keys(raw)) {
    if (!AT_APPLY_KEYS.includes(key) || key === 'capturedAt') throw new Error(`atApply does not take "${key}"`)
  }
  const { fit = null, fitCurrent = null, match = null, matchLabel = null, matchBand = null } = raw
  if (fit !== null && !(Number.isFinite(fit) && fit >= 0 && fit <= 100)) throw new Error('atApply.fit must be a number 0..100')
  if (fitCurrent !== null && typeof fitCurrent !== 'boolean') throw new Error('atApply.fitCurrent must be true or false')
  if (match !== null && !(Number.isInteger(match) && match >= 0 && match <= 100)) throw new Error('atApply.match must be a whole number 0..100')
  if (matchLabel !== null && (typeof matchLabel !== 'string' || matchLabel.length > MAX_TEXT)) throw new Error('atApply.matchLabel must be text')
  if (matchBand !== null && !MATCH_BANDS.includes(matchBand)) throw new Error('atApply.matchBand is not a known band')
  return { fit, fitCurrent, match, matchLabel, matchBand, capturedAt }
}
