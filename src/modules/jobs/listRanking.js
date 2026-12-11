// The default order of the Active Jobs list. Nothing is scored or sent here: it reads what python/job_scoring/jobops_fit.py stamped from the
// stored job-ops answer.
//
// Owner decision 2026-12-01: the job-ops fit score replaces P3 as the basis of the order. It was chosen by the pre-registered benchmark
// (python/calibration/bench_fit/PREREG.md: AUC 0.953 against P3 core coverage 0.700 on 64 owner labels):
//   1. scored     ads with a job-ops score (0..100), highest first; an answer from an older profile, CV, prompt or model (`jobopsCurrent` false)
//                 keeps its place and is marked stale until it is asked again;
//   2. notScored  no job-ops score yet: below every scored ad, under its own heading.
// Blocked and closed ads stay in their own groups after these (jobTableModel.defaultSortKey); ties keep the neutral order there. Active
// membership, Blocked, History and the gates are unchanged. P3 (fitCategory / fitCoverage) no longer decides the order; its badge is unchanged
// pending the owner's decision.

import { isClosedAd } from './jobHistory.js'
import { DEFAULT_MATCH_CUTS, matchBandOf } from './qualification.js'

export const RANK_SCORED = 'scored'
export const RANK_NOT_SCORED = 'notScored'
const RANK_INDEX = { [RANK_SCORED]: 0, [RANK_NOT_SCORED]: 1 }

/** The job-ops fit score, a whole number 0..100, or null when the row has none. */
export function fitScoreOf(row) {
  const value = row?.jobopsScore
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : null
}

/**
 * The score the order and the Recommended cut use: the raw job-ops score less the ranking layer's adjustments (`rankScore`, stamped by
 * `rankingLayer.applyRanking`; never stored), else the raw score. Null without a score. The score a row SHOWS is always the raw one (`fitScoreOf`).
 */
export function rankScoreOf(row) {
  const raw = fitScoreOf(row)
  if (raw === null) return null
  // Only a stamp the layer made (it always stamps `rankAdjustments` with it): a stray `rankScore` alone is no adjustment.
  return Array.isArray(row?.rankAdjustments) && typeof row?.rankScore === 'number' && Number.isFinite(row.rankScore) ? row.rankScore : raw
}

/** Whether the row's job-ops score is from an older profile, CV, prompt or model (it is asked again by the next run). */
export const isStaleFitScore = (row) => fitScoreOf(row) !== null && row?.jobopsCurrent === false

/** The rank group of a row (see the head of this file). */
export const rankGroupOf = (row) => (fitScoreOf(row) === null ? RANK_NOT_SCORED : RANK_SCORED)

// The match bands come first (owner spec 2026-12-08: the Fit Score orders within a band); an ad below the lower threshold sits after the ads not matched yet.
const BAND_INDEX = { high: -3, main: -2, unclear: -1, low: 0.5 }

/**
 * The two sort fields the default order takes from the ranking: the group index (lowest first) and the score as a descending key in 0..1 (0 first).
 * `matchFirst` false is the order of the All active tab (owner brief 2026-12-10): the Fit score alone, no Match band in front (a Fit 88 above a Fit 3 whatever its
 * Match range), the rows without a Fit score after the scored ones. Recommended and the Match tabs keep `matchFirst` true.
 */
export function rankKey(row, matchFirst = true) {
  const score = rankScoreOf(row)
  const group = matchFirst ? (BAND_INDEX[matchBandOf(row)] ?? RANK_INDEX[rankGroupOf(row)]) : RANK_INDEX[rankGroupOf(row)]
  return [group, score === null ? 1 : (100 - score) / 100]
}

/**
 * Why the row sits where it does in the default order, for Job Details: { group, score, stale, text }. `adjustmentNote` is the ranking layer's sentence
 * (`rankingLayer.rankingNote`) naming every non-zero adjustment; empty when the layer takes nothing off this row, so the line is unchanged then.
 */
export function rankBasis(row, adjustmentNote = '') {
  const group = rankGroupOf(row)
  const score = fitScoreOf(row)
  const stale = isStaleFitScore(row)
  const text = group === RANK_SCORED
    ? `Ranked by the job-ops fit score: ${score} of 100, highest first${stale ? ' (stale: from an older profile, CV, prompt or model; the next run asks again)' : ''}.${adjustmentNote ? ` ${adjustmentNote}` : ''}`
    : 'Not scored: no job-ops fit score yet, so it sits below the scored ads.'
  return { group, score, stale, text }
}

/** The group a row sits in under the default order (`jobTableModel.defaultSortKey`): closed, blocked, or its rank group. */
export function defaultGroupOf(row, matchFirst = true) {
  if (isClosedAd(row)) return 'closed'
  if ((row?.blockedBy || []).length > 0) return 'blocked'
  if (!matchFirst) return rankGroupOf(row)
  const band = matchBandOf(row)
  return BAND_INDEX[band] === undefined ? rankGroupOf(row) : `match_${band}`
}

const GROUP_HEADING = {
  [RANK_SCORED]: 'Ranked by fit: the job-ops fit score, highest first',
  [RANK_NOT_SCORED]: 'Not scored: no job-ops fit score yet',
  match_unclear: 'Unclear: review these yourself',
  blocked: 'Blocked: a hard rule fails (work authorization, location, language or an explicit barrier)',
  closed: 'Closed or no longer on the board',
}

/** The heading above row `index` in the default order: the group's heading where the group starts, else null. */
export function groupHeading(rows, index, matchFirst = true) {
  const group = defaultGroupOf(rows[index], matchFirst)
  if (index > 0 && defaultGroupOf(rows[index - 1], matchFirst) === group) return null
  const { high, main } = rows[index]?.matchCuts ?? DEFAULT_MATCH_CUTS
  if (group === 'match_high') return `Match ${high}% or more`
  if (group === 'match_main') return `Match ${main} to ${high - 1}%`
  if (group === 'match_low') return `Match below ${main}%`
  return GROUP_HEADING[group]
}
