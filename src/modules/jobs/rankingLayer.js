// The ranking layer above the job-ops fit score (owner brief 2026-12-01). Deterministic: no model call, no stored value changes, and every setting is a Settings
// field whose default leaves the behaviour exactly as it was (`rankingConfigOf` of nothing is `RANKING_OFF`, and `applyRanking` then returns the same rows).
//
// What it does, and only this:
//   - it takes points off a row's job-ops score for the LIST ORDER and the RECOMMENDED CUT: ad age, reposts, work authorization unconfirmed, work mode not stated;
//   - it can leave closed / expired ads out of Recommended (Saved, applied and Keep ads, the `protectedAd` rows, are never touched by it);
//   - it can make the Recommended cut "the top N percent of the scored ads" instead of Settings minFitScore.
// The displayed score is always the raw job-ops score; Job Details names every non-zero adjustment (`rankingNote`).
//
// The form of the penalty (points per unit, taken off the score) is the code's own proposal, not a benchmark's and not calibrated; the owner sets the weights.
// A unit is: 30 days of ad age (since the board's posting date, else since the ad was first seen), one repost, "work authorization Unconfirmed", "work mode not stated".

import { isClosedAd } from './jobHistory.js'
import { fitScoreOf, rankScoreOf } from './listRanking.js'
import { matchCutsOf, withMatchCuts } from './qualification.js'
import { workModeStateOf, WORK_MODE_NOT_STATED } from './workAuthorization.js'

export const RANKING_OFF = Object.freeze({
  weights: Object.freeze({ adAge: 0, reposts: 0, authUnconfirmed: 0, modeNotStated: 0 }),
  excludeClosed: false,
  percentile: null,
  hideForeign: false,
})

const DAY_MS = 86400000
export const AGE_UNIT_DAYS = 30

const weightOf = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100 ? value : 0)

/** The ranking settings from the Settings object (the gate's `settings`); anything missing or invalid counts as off, never as a guess. */
export function rankingConfigOf(settings) {
  const percentile = settings?.recommendedPercentile
  return {
    weights: {
      adAge: weightOf(settings?.rankWeightAdAge),
      reposts: weightOf(settings?.rankWeightReposts),
      authUnconfirmed: weightOf(settings?.rankWeightAuthUnconfirmed),
      modeNotStated: weightOf(settings?.rankWeightModeNotStated),
    },
    excludeClosed: settings?.rankExcludeClosed === true,
    // Owner brief 2026-12-15: part of the window's formation, not of the layer (it adjusts no score), so it alone does not turn the layer on. Settings not read: off.
    hideForeign: settings?.hideForeignLanguageAds === true,
    percentile: Number.isInteger(percentile) && percentile >= 1 && percentile <= 100 ? percentile : null,
    // The most ads of the matched main list (Settings matchTarget): part of the cut, not of the layer, so it alone does not turn the layer on.
    ...(Number.isInteger(settings?.matchTarget) && settings.matchTarget > 0 ? { matchTarget: settings.matchTarget } : {}),
    ...(matchCutsOf(settings) ? { matchCuts: matchCutsOf(settings) } : {}),
  }
}

/** Whether any part of the layer is on. Off means rows, order and counts are exactly what they were. */
export function isRankingOn(config) {
  const c = config || RANKING_OFF
  return Object.values(c.weights || {}).some((w) => w > 0) || c.excludeClosed === true || c.percentile !== null
}

const round1 = (value) => Math.round(value * 10) / 10

/** Days since the ad was posted (the board's date), else first seen; null when neither is a usable date in the past. */
export function adAgeDays(row, reference) {
  const at = Date.parse(row?.datePosted || row?.firstSeen || '')
  const now = typeof reference === 'number' ? reference : Date.parse(reference)
  if (!Number.isFinite(at) || !Number.isFinite(now) || at > now) return null
  return (now - at) / DAY_MS
}

/** The signals of one row: age in days, reposts, and the two flags. `repostCount` may be given where the row does not carry it (Job Details reads it from the route). */
export function signalsOf(row, reference, repostCount) {
  const reposts = Number.isInteger(repostCount ?? row?.repostCount) ? (repostCount ?? row.repostCount) : 0
  return {
    ageDays: adAgeDays(row, reference),
    reposts: Math.max(0, reposts),
    authUnconfirmed: row?.eligibility?.state === 'unknown',
    modeNotStated: workModeStateOf(row) === WORK_MODE_NOT_STATED,
  }
}

/** The non-zero adjustments of a row, `[{ key, label, points }]` (points taken off, > 0). Empty when the layer takes nothing off this row. */
export function adjustmentsOf(row, config, reference, repostCount) {
  const w = (config || RANKING_OFF).weights
  if (fitScoreOf(row) === null) return []
  const s = signalsOf(row, reference, repostCount)
  const found = [
    ['adAge', s.ageDays === null ? 0 : (s.ageDays / AGE_UNIT_DAYS) * w.adAge, s.ageDays === null ? '' : `ad age ${Math.floor(s.ageDays)} days`],
    ['reposts', s.reposts * w.reposts, `${s.reposts} ${s.reposts === 1 ? 'repost' : 'reposts'}`],
    ['authUnconfirmed', s.authUnconfirmed ? w.authUnconfirmed : 0, 'work authorization unconfirmed'],
    ['modeNotStated', s.modeNotStated ? w.modeNotStated : 0, 'work mode not stated'],
  ]
  return found.map(([key, points, label]) => ({ key, label, points: round1(points) })).filter((a) => a.points > 0)
}

/** Closed or expired and not Saved, applied or Keep: what `excludeClosed` leaves out of Recommended. */
export const isExpiredUnprotected = (row) => (isClosedAd(row) || row?.historyState === 'expired') && row?.protectedAd !== true

/** The line of "the top `percent` percent": the k-th highest score, k = ceil(n x percent / 100); an ad at or above it is in (ties may add a few). Null for no scores. */
export function percentileLine(scores, percent) {
  const sorted = scores.filter((s) => Number.isFinite(s)).sort((a, b) => b - a)
  if (!sorted.length || !Number.isInteger(percent) || percent < 1 || percent > 100) return null
  return sorted[Math.max(1, Math.ceil((sorted.length * percent) / 100)) - 1]
}

/**
 * Lay the layer over rows: each scored row gets `rankScore` (the adjusted score), `rankAdjustments` and, with `excludeClosed`, `rankExcluded`; returns the rows and
 * `line`, the cut Recommended uses (minFitScore, or the percentile's score). With the layer off it takes nothing off and returns minFitScore; matched rows only gain the current match thresholds.
 * The percentile is taken over the open, scored, not Blocked ads of `rows` after the adjustments (an open decision of the owner: on the raw score instead).
 */
export function stampRanking(rows, config, reference) {
  const banded = withMatchCuts(rows, config?.matchCuts)
  if (!isRankingOn(config)) return banded
  return banded.map((row) => {
    if (fitScoreOf(row) === null) return row
    const adjustments = adjustmentsOf(row, config, reference)
    const points = adjustments.reduce((sum, a) => sum + a.points, 0)
    const next = { ...row, rankScore: round1(fitScoreOf(row) - points), rankAdjustments: adjustments }
    if (config.excludeClosed && isExpiredUnprotected(row)) next.rankExcluded = true
    return next
  })
}

export function applyRanking(rows, config, { reference, minFitScore }) {
  if (!isRankingOn(config)) return { rows: stampRanking(rows, config, reference), line: minFitScore, percentile: null }
  const stamped = stampRanking(rows, config, reference)
  if (config.percentile === null) return { rows: stamped, line: minFitScore, percentile: null }
  const blocked = (row) => (row?.blockedBy || []).length > 0 || row?.applyRecommendation === 'Blocked'
  const population = stamped.filter((row) => fitScoreOf(row) !== null && !blocked(row) && !isClosedAd(row) && row.rankExcluded !== true)
  const line = percentileLine(population.map(rankScoreOf), config.percentile)
  return { rows: stamped, line, percentile: { percent: config.percentile, scored: population.length, line } }
}

/** The "List position" sentence part naming every non-zero adjustment, or '' when none applies. The closed-ad switch is not named here: the stored row lacks the Saved / applied / Keep mark it depends on. */
export function rankingNote(row, config, reference, repostCount) {
  if (!isRankingOn(config)) return ''
  const raw = fitScoreOf(row)
  if (raw === null) return ''
  const adjustments = adjustmentsOf(row, config, reference, repostCount)
  if (!adjustments.length) return ''
  const total = round1(adjustments.reduce((sum, a) => sum + a.points, 0))
  return `For the list order and the Recommended cut the score is ${round1(raw - total)}, not ${raw}: ${adjustments.map((a) => `-${a.points} for ${a.label}`).join(', ')}.`
}
