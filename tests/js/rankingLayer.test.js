// The ranking layer above the job-ops score (owner brief 2026-12-01): deterministic, every default leaves the list as it was, it changes only the order and the
// Recommended cut, the displayed score stays the raw job-ops score, and Job Details names every non-zero adjustment.
import { describe, expect, it } from 'vitest'
import { RANKING_OFF, applyRanking, isRankingOn, percentileLine, rankingConfigOf, rankingNote } from '../../src/modules/jobs/rankingLayer.js'
import { fitScoreOf, rankKey, rankScoreOf } from '../../src/modules/jobs/listRanking.js'
import { fitBandCounts, fitBandOf, isRecommended } from '../../src/modules/jobs/fitTier.js'
import { fitViewCut } from '../../src/modules/jobs/jobListView.js'
import { orderRows } from '../../src/modules/jobs/jobTableModel.js'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'
import { stripDisplayFields } from '../../src/modules/jobs/allAds.js'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString()
const row = (jobId, score, extra = {}) => ({ jobId, title: jobId, company: 'Acme', matchScore: 60, matchLabel: 'x', jobopsScore: score, jobopsCurrent: true, firstSeen: daysAgo(1), ...extra })
const on = (settings) => rankingConfigOf(settings)

describe('every default leaves the list as it was', () => {
  it('no settings, or settings at their defaults, are off and the rows, the line and the order are untouched', () => {
    const rows = [row('a', 90), row('b', 75, { repostCount: 4, eligibility: { state: 'unknown' } }), row('c', 60, { isClosed: true }), row('d', undefined)]
    for (const settings of [undefined, {}, { rankWeightAdAge: 0, rankWeightReposts: 0, rankWeightAuthUnconfirmed: 0, rankWeightModeNotStated: 0, rankExcludeClosed: false, recommendedPercentile: null }]) {
      const config = rankingConfigOf(settings)
      expect(isRankingOn(config)).toBe(false)
      const layer = applyRanking(rows, config, { reference: NOW, minFitScore: 70 })
      expect(layer.rows).toBe(rows)
      expect(layer.line).toBe(70)
      expect(rankingNote(rows[1], config, NOW)).toBe('')
    }
    expect(rankingConfigOf(undefined)).toEqual(RANKING_OFF)
  })

  it('a value that is not a number or a switch counts as off, never as something else', () => {
    const config = rankingConfigOf({ rankWeightAdAge: '5', rankWeightReposts: -3, rankWeightAuthUnconfirmed: NaN, rankWeightModeNotStated: 500, rankExcludeClosed: 'yes', recommendedPercentile: 0 })
    expect(isRankingOn(config)).toBe(false)
    expect(rankingConfigOf({ recommendedPercentile: 20.5 }).percentile).toBeNull()
  })

  it('the list a query gives is the same with the layer off, with null or with all-zero settings', () => {
    const stored = ['a:90', 'b:75', 'c:72', 'd:40'].map((s) => row(s.split(':')[0], Number(s.split(':')[1]), { repostCount: 3 }))
    const ask = (ranking) => queryJobList({ stored, server: null, applications: null, jobStateDoc: null, reference: NOW, mode: 'active', filters: { fitView: 'recommended' }, offset: 0, limit: 50, activeWindowDays: 14, minFitScore: 70, ranking })
    const plain = ask(undefined)
    expect(ask(null).rows.map((r) => r.jobId)).toEqual(plain.rows.map((r) => r.jobId))
    expect(ask(on({})).rows.map((r) => r.jobId)).toEqual(plain.rows.map((r) => r.jobId))
    expect(ask(on({})).counts.fit).toEqual(plain.counts.fit)
  })
})

describe('the adjustments change order and the cut, never the displayed score', () => {
  const rows = [row('fresh', 80, { firstSeen: daysAgo(3) }), row('old', 85, { firstSeen: daysAgo(150), repostCount: 2, eligibility: { state: 'unknown' } }), row('mid', 78, { firstSeen: daysAgo(30) })]

  it('takes points per unit off the score for the order and the cut, and names every non-zero one', () => {
    const config = on({ rankWeightAdAge: 2, rankWeightReposts: 3, rankWeightAuthUnconfirmed: 4, rankWeightModeNotStated: 0 })
    const layer = applyRanking(rows, config, { reference: NOW, minFitScore: 70 })
    const old = layer.rows.find((r) => r.jobId === 'old')
    expect(fitScoreOf(old)).toBe(85) // the displayed score is the raw one
    expect(old.rankScore).toBe(85 - 10 - 6 - 4)
    expect(old.rankAdjustments.map((a) => a.key)).toEqual(['adAge', 'reposts', 'authUnconfirmed'])
    const note = rankingNote(rows[1], config, NOW)
    for (const word of ['ad age 150 days', '2 reposts', 'work authorization unconfirmed']) expect(note).toContain(word)
    expect(note).not.toContain('work mode') // a zero weight is not named
    expect(note).toContain('65, not 85')
    // a higher raw score now sits lower, and the cut follows the adjusted score
    expect(orderRows(layer.rows, null, 0).map((r) => r.jobId)).toEqual(['fresh', 'mid', 'old'])
    expect(rankKey(old)[1]).toBeGreaterThan(rankKey(layer.rows[0])[1])
    expect(isRecommended(old, layer.line)).toBe(false)
    expect(isRecommended(layer.rows[0], layer.line)).toBe(true)
  })

  it('work mode not stated is a signal of its own', () => {
    const config = on({ rankWeightModeNotStated: 5 })
    const stated = row('s', 80, { isRemote: true })
    const unstated = row('u', 80, { llmFacts: { workMode: 'unclear' } }) // the ad was read and states none
    const notLoaded = row('n', 80) // no read on this row: nothing can be said, so nothing is taken off
    const { rows: out } = applyRanking([stated, unstated, notLoaded], config, { reference: NOW, minFitScore: 70 })
    expect(rankScoreOf(out[0])).toBe(80)
    expect(rankScoreOf(out[1])).toBe(75)
    expect(rankScoreOf(out[2])).toBe(80)
  })

  it('an ad without a score gets nothing and stays Not scored', () => {
    const { rows: out } = applyRanking([row('n', undefined)], on({ rankWeightReposts: 9 }), { reference: NOW, minFitScore: 70 })
    expect(rankScoreOf(out[0])).toBeNull()
    expect(fitBandOf(out[0], 70)).toBe('notScored')
  })
})

describe('closed and expired ads (a switch, off by default)', () => {
  const rows = [row('open', 90), row('expired', 90, { historyState: 'expired' }), row('savedExpired', 90, { historyState: 'expired', protectedAd: true }), row('below', 50)]

  it('leaves unprotected closed or expired ads out of Recommended (the window drops them itself); Saved, applied and Keep ads stay as they are', () => {
    const off = applyRanking(rows, on({}), { reference: NOW, minFitScore: 70 })
    expect(fitViewCut(off.rows, 'recommended', off.line).map((r) => r.jobId)).toEqual(['open', 'savedExpired'])
    const layer = applyRanking(rows, on({ rankExcludeClosed: true }), { reference: NOW, minFitScore: 70 })
    expect(fitViewCut(layer.rows, 'recommended', layer.line).map((r) => r.jobId)).toEqual(['open', 'savedExpired'])
    expect(fitBandOf(layer.rows[1], layer.line)).toBe('excludedClosed')
    const counts = fitBandCounts(layer.rows, layer.line)
    expect(counts.recommended + counts.belowMin + counts.excludedClosed).toBe(4)
    expect(fitViewCut(layer.rows, 'all', layer.line)).toHaveLength(4) // All active still shows every ad
  })
})

describe('the percentile cut (an alternative next to minFitScore)', () => {
  it('the line is the k-th highest adjusted score, k = ceil(n x percent / 100)', () => {
    expect(percentileLine([10, 90, 80, 70, 60, 50, 40, 30, 20, 100], 20)).toBe(90)
    expect(percentileLine([10, 90], 1)).toBe(90)
    expect(percentileLine([], 20)).toBeNull()
    expect(percentileLine([5, 6], 0)).toBeNull()
  })

  it('works out the percentile line over open scored ads that are not Blocked (Recommended itself is the fixed window since 2026-12-11 and no longer follows it)', () => {
    const scored = Array.from({ length: 10 }, (_, i) => row(`r${i}`, 50 + i * 5)) // 50..95
    const rows = [...scored, row('blocked', 99, { blockedBy: [{ kind: 'x', text: 'x' }] }), row('closed', 99, { isClosed: true }), row('none', undefined)]
    const layer = applyRanking(rows, on({ recommendedPercentile: 30 }), { reference: NOW, minFitScore: 70 })
    expect(layer.percentile).toEqual({ percent: 30, scored: 10, line: 85 })
    expect(fitViewCut(layer.rows, 'recommended', 70).map((r) => r.jobId)).toEqual(['r4', 'r5', 'r6', 'r7', 'r8', 'r9']) // Fit 70 and more, the window
  })

  it('the stats cards use the same adjusted scores and the same cut as the Recommended list', () => {
    const stored = Array.from({ length: 10 }, (_, i) => row(`r${i}`, 50 + i * 5, { repostCount: i === 9 ? 3 : 0 }))
    const ranking = on({ rankWeightReposts: 10, recommendedPercentile: 30 })
    const result = queryJobList({ stored, server: null, applications: null, jobStateDoc: null, reference: NOW, mode: 'active', filters: { fitView: 'all' }, offset: 0, limit: 50, activeWindowDays: 14, minFitScore: 70, ranking })
    const fit = result.counts.fit
    const { recommended, belowMin, excludedClosed } = result.counts.stats
    expect({ recommended, belowMin, excludedClosed }).toEqual({ recommended: fit.recommended, belowMin: fit.belowMin, excludedClosed: fit.excludedClosed })
    expect(fit.recommended).toBeGreaterThan(0)
  })

  it('the query counts, the cut rows and the toggle agree', () => {
    const stored = Array.from({ length: 10 }, (_, i) => row(`r${i}`, 50 + i * 5))
    const result = queryJobList({ stored, server: null, applications: null, jobStateDoc: null, reference: NOW, mode: 'active', filters: { fitView: 'recommended' }, offset: 0, limit: 50, activeWindowDays: 14, minFitScore: 70, ranking: on({ recommendedPercentile: 30 }) })
    expect(result.total).toBe(result.counts.fit.recommended)
    expect(result.total).toBe(6)
    expect(result.fitView.line).toBe(85)
    expect(result.counts.fit.all).toBe(10)
  })
})

describe('the layer never reaches a stored record', () => {
  it('a row it stamped carries no rank field once the display-only fields are stripped (the save paths strip them)', () => {
    const { rows } = applyRanking([row('a', 80, { repostCount: 2 })], on({ rankWeightReposts: 5, rankExcludeClosed: true }), { reference: NOW, minFitScore: 70 })
    expect(rows[0].rankScore).toBe(70)
    const saved = stripDisplayFields({ ...rows[0], rankExcluded: true })
    expect(Object.keys(saved).filter((key) => key.startsWith('rank'))).toEqual([])
    // and a stray value alone cannot move a row: `rankScoreOf` trusts only a stamp the layer made
    expect(rankScoreOf({ ...saved, rankScore: 1 })).toBe(80)
  })
})
