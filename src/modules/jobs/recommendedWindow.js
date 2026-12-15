// Recommended is a fixed window (owner decision 2026-12-11): the first N ads, N = Settings matchTarget, in the order the Matching walk goes down
// (`reading_rank_ids` in python/job_scoring/jobops_fit.py), counting only the ads the walk counts (`_Matching.counts` in enrich_jobs.py): open, not Blocked,
// not Saved / Keep / Applied (those take no place and are always shown), and either matched at the lower match threshold or more, or, while no ad is matched
// at all, read. The walk only visits ads with a job-ops score at or above Settings minFitScore, so the window applies the same line. No padding: fewer
// qualifying ads, fewer shown. A better new ad enters and pushes the weakest out of the window (it stays in All active); a closed ad leaves it.
// A Dismissed (Rejected) ad leaves it too (owner decision 2026-12-14): it takes no place, the next ranked ad fills it, and it stays in All active until the Settings
// archive period. Rejected wins over Keep for this window (a Saved ad is no longer Saved once it is Dismissed: one status); Keep still protects it from archiving.
//
// The Python side states the same rule over the same stamped rows (`recommended_window_ids` in python/job_scoring/recommended_window.py); the shared
// fixture tests/fixtures/recommended-window.json runs through both.
import { isClosedAd } from './jobHistory.js'
import { isBlockedRow, validMinFitScore } from './fitTier.js'
import { fitScoreOf } from './listRanking.js'
import { matchBandOf } from './qualification.js'

/**
 * The state that keeps an ad out of the window AND out of every new paid step of the walk (owner decision 2026-12-14: one definition for the Matching walk and
 * Recommended): Rejected (Dismissed), closed, expired, or left out by the ranking layer. The reason code, or null. Python states the same in
 * `window_exclusion` (python/job_scoring/recommended_window.py); the shared fixture runs through both. Saved, Keep and Applied are not decided here: they take no place
 * (`protectedAd`) and the walk reads them in its own first pass.
 */
export function windowExclusionOf(row) {
  if (row?.status === 'rejected') return 'rejected'
  if (isClosedAd(row)) return 'closed'
  if (row?.historyState === 'expired') return 'expired'
  if (row?.rankExcluded === true) return 'rank_excluded'
  return null
}

/**
 * An ad whose detected language is clearly outside the profile's (`adLanguageForeign`, stamped at scoring by python/job_scoring/ad_text_facts.py). A viewing option only
 * (owner brief 2026-12-15): it blocks nothing, and Unknown or unclear detection is never foreign. Saved and Keep ads are never hidden by it.
 */
export const foreignAd = (row) => row?.adLanguageForeign === true && row?.protectedAd !== true

/** Does the row belong in the main list the way the walk counts it? */
export function countsInWindow(row, { matching, line }) {
  if (windowExclusionOf(row) || row?.protectedAd === true || isBlockedRow(row)) return false
  const score = fitScoreOf(row)
  if (score === null || (line !== null && score < line)) return false
  if (matching) return ['high', 'main'].includes(matchBandOf(row))
  return row?.aiEnrichment !== 'missing' // nothing matched yet: a read ad that is not Blocked counts, as in the walk
}

/** The walk's order: job-ops score high to low, then the newest first seen, then the ad id. */
export function walkOrder(a, b) {
  const byScore = fitScoreOf(b) - fitScoreOf(a)
  if (byScore) return byScore
  const seenA = String(a.firstSeen || '')
  const seenB = String(b.firstSeen || '')
  if (seenA !== seenB) return seenA < seenB ? 1 : -1
  return String(a.jobId) < String(b.jobId) ? -1 : String(a.jobId) > String(b.jobId) ? 1 : 0
}

/**
 * The ids of the window over the WHOLE Active list (never over rows the owner's filters left: a search must not pull a lower ad in).
 * @param {object[]} rows       the unfiltered Active rows
 * @param {object} input
 * @param {boolean} input.matching  whether any ad of the list is matched at all
 * @param {number|null} input.target  Settings matchTarget; null or under 1 (Settings not read) keeps every qualifying ad
 * @param {number|null} input.line    Settings minFitScore, or null when it is not known
 * @param {boolean} input.hideForeign  Settings hideForeignLanguageAds: foreign-language ads are removed BEFORE the window is formed (it may then hold fewer than `target`)
 */
export function recommendedWindowIds(rows, { matching, target = null, line = null, hideForeign = false }) {
  const min = validMinFitScore(line)
  const ranked = (rows || []).filter((row) => countsInWindow(row, { matching, line: min }) && !(hideForeign && foreignAd(row))).sort(walkOrder)
  const limit = Number.isInteger(target) && target >= 1 ? target : ranked.length
  return new Set(ranked.slice(0, limit).map((row) => row.jobId))
}

/** Saved and Keep ads are always in Recommended and take no place; an Applied ad is in History only. */
export const alwaysShown = (row, appliedIds) => row?.protectedAd === true && row?.status !== 'rejected' && !(appliedIds && appliedIds.has(row.jobId))
