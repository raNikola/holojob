// The default order of the Active Jobs list (owner brief 2026-12-01, "most relevant first"). Nothing is scored or sent here: it reads what
// python/job_scoring/fit_assess.py stamped from the stored fit assessment answer.
//
// Ranking (the pre-registered default; scripts/eval_list_ranking.py compared it with the old score, the engine, the category and their rank
// averages on the owner's labels, and none passed the margin rule, docs/DECISIONS.md "Jobs list ranking"):
//   1. ranked          ads with a fit answer and a core coverage value, highest coverage first;
//   2. differentTrack  the same, when the ad is a different career track (role class "other", or the assessment's function rating "different");
//   3. notAssessed     no coverage: not read, no fit answer yet, or an answer with no resolved core requirement.
// Blocked and closed ads stay in their own groups after these (jobTableModel.defaultSortKey); ties keep the neutral order there.
// The category badge (fitTier.js) is unchanged; it no longer decides the order.

import { hasFitAnswer } from './fitTier.js'
import { isClosedAd } from './jobHistory.js'

export const RANK_RANKED = 'ranked'
export const RANK_DIFFERENT_TRACK = 'differentTrack'
export const RANK_NOT_ASSESSED = 'notAssessed'
const RANK_INDEX = { [RANK_RANKED]: 0, [RANK_DIFFERENT_TRACK]: 1, [RANK_NOT_ASSESSED]: 2 }

/** The core coverage of the fit answer, 0..1 (shown + half of transferable, over the resolved core requirements), or null when there is none. */
export function coverageOf(row) {
  if (!hasFitAnswer(row)) return null
  const value = row?.fitCoverage?.value
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
}

/** A different career track: the role class badge says "other", or the fit assessment rated the work a different function. */
export const isDifferentTrack = (row) => row?.roleClass === 'other' || row?.fitTrack === 'different'

/** The rank group of a row (see the head of this file). */
export function rankGroupOf(row) {
  if (coverageOf(row) === null) return RANK_NOT_ASSESSED
  return isDifferentTrack(row) ? RANK_DIFFERENT_TRACK : RANK_RANKED
}

/** The two sort fields the default order takes from the ranking: the group index (0 first) and the coverage as a descending key (0 first). */
export function rankKey(row) {
  const coverage = coverageOf(row)
  return [RANK_INDEX[rankGroupOf(row)], coverage === null ? 1 : 1 - coverage]
}

const percent = (value) => `${Math.round(value * 100)}%`

/**
 * Why the row sits where it does in the default order, for Job Details: { group, coverage, counts, text }. `counts` is the stamped core count
 * breakdown (core, resolved, shown, transferable, contradicted, missing, unclear) or null.
 */
export function rankBasis(row) {
  const group = rankGroupOf(row)
  const coverage = coverageOf(row)
  const c = row?.fitCoverage && typeof row.fitCoverage === 'object' ? row.fitCoverage : null
  const counts = c && Number.isFinite(c.core) ? { core: c.core, resolved: c.resolved, shown: c.shown, transferable: c.transferable, contradicted: c.contradicted, missing: c.missing, unclear: c.unclear } : null
  const breakdown = counts ? ` (${counts.shown} shown, ${counts.transferable} transferable, ${counts.contradicted} contradicted of ${counts.resolved} resolved; ${counts.missing + counts.unclear} of ${counts.core} not resolved)` : ''
  let text
  if (group === RANK_RANKED) text = `Ranked by core coverage: ${percent(coverage)}${breakdown}.`
  else if (group === RANK_DIFFERENT_TRACK) text = `Different career track: ranked after the ads on your track, then by core coverage ${percent(coverage)}${breakdown}.`
  else if (!hasFitAnswer(row)) text = 'Not assessed: no fit assessment yet (or the ad was not read), so it sits below the assessed ads.'
  else if (!c) text = 'Not assessed: this ad\'s fit answer has no coverage stamped yet (scored before the ranking); the next Re-score adds it.'
  else text = `Not assessed: the fit answer resolved none of the ad's ${counts?.core ?? 0} core requirements, so it sits below the assessed ads.`
  return { group, coverage, counts, text }
}

/** The group a row sits in under the default order (`jobTableModel.defaultSortKey`): closed, blocked, or its rank group. */
export function defaultGroupOf(row) {
  if (isClosedAd(row)) return 'closed'
  if ((row?.blockedBy || []).length > 0) return 'blocked'
  return rankGroupOf(row)
}

const GROUP_HEADING = {
  [RANK_RANKED]: 'Ranked by fit: core-requirement coverage from the fit assessment, highest first (the category stays on each row)',
  [RANK_DIFFERENT_TRACK]: 'Different career track: after the ads on your track, by coverage',
  [RANK_NOT_ASSESSED]: 'Not assessed: no coverage yet (not read, no fit assessment, or no core requirement resolved)',
  blocked: 'Blocked: a hard rule fails (work authorization, location, language or an explicit barrier)',
  closed: 'Closed or no longer on the board',
}

/** The heading above row `index` in the default order: the group's heading where the group starts, else null. */
export function groupHeading(rows, index) {
  const group = defaultGroupOf(rows[index])
  if (index > 0 && defaultGroupOf(rows[index - 1]) === group) return null
  return GROUP_HEADING[group]
}
