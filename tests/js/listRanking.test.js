// The Jobs list's default order (owner decision 2026-12-01): ads by the job-ops fit score, highest first, ads without a score below the scored ones,
// Blocked and closed last. Invariants only; neither the P3 category nor its coverage decides the order any more.
import { describe, expect, it } from 'vitest'
import { DEFAULT_SORT, orderRows } from '../../src/modules/jobs/jobTableModel.js'
import { RANK_NOT_SCORED, RANK_SCORED, defaultGroupOf, fitScoreOf, groupHeading, isStaleFitScore, rankBasis, rankGroupOf } from '../../src/modules/jobs/listRanking.js'

const scored = (jobId, score, extra = {}) => ({ jobId, jobopsScore: score, jobopsCurrent: true, ...extra })
const ids = (rows) => rows.map((r) => r.jobId)
const order = (rows) => ids(orderRows(rows, DEFAULT_SORT, '2026-12-01'))

describe('default order of the Jobs list', () => {
  it('puts a higher job-ops score first whatever the P3 category or coverage says', () => {
    const rows = [
      scored('excellent-low', 40, { fitCategory: 'Excellent', fitCoverage: { value: 1 } }),
      scored('possible-high', 90, { fitCategory: 'Possible', fitCoverage: { value: 0.1 } }),
      scored('mid', 60),
    ]
    expect(order(rows)).toEqual(['possible-high', 'mid', 'excellent-low'])
  })

  it('ranks scored ads, then ads without a score, then Blocked, then closed', () => {
    const rows = [
      scored('closed', 100, { isClosed: true }),
      scored('blocked', 100, { blockedBy: [{ kind: 'language' }] }),
      { jobId: 'not-read', matchLabel: 'Not read', readStatus: 'not_read' },
      { jobId: 'old-score-only', matchScore: 95, fitCategory: 'Excellent', fitCoverage: { value: 1 } },
      scored('other-role', 10, { roleClass: 'other' }),
      scored('low', 5),
    ]
    const got = order(rows)
    expect(got.slice(0, 2)).toEqual(['other-role', 'low'])
    expect(new Set(got.slice(2, 4))).toEqual(new Set(['not-read', 'old-score-only']))
    expect(got.slice(4)).toEqual(['blocked', 'closed'])
  })

  it('a stale answer keeps its place by score and is marked stale', () => {
    const rows = [scored('current-60', 60), scored('stale-80', 80, { jobopsCurrent: false })]
    expect(order(rows)).toEqual(['stale-80', 'current-60'])
    expect(isStaleFitScore(rows[1])).toBe(true)
    expect(isStaleFitScore(rows[0])).toBe(false)
    expect(rankBasis(rows[1]).text).toMatch(/stale/)
  })

  it('only orders: every ad stays in the list, none is added or dropped', () => {
    const rows = [scored('a', 20), { jobId: 'b' }, scored('c', 80, { blockedBy: [{ kind: 'location' }] }), scored('d', 50, { roleClass: 'other' })]
    expect(order(rows).sort()).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('score and rank group', () => {
  it('reads only a whole-number score in 0..100', () => {
    expect(fitScoreOf(scored('a', 72))).toBe(72)
    expect(fitScoreOf(scored('a', 0))).toBe(0)
    expect(fitScoreOf(scored('a', 101))).toBeNull()
    expect(fitScoreOf(scored('a', 7.5))).toBeNull()
    expect(fitScoreOf({ matchScore: 90 })).toBeNull() // the old score is not the job-ops score
  })

  it('an ad without a score is not scored, and says so on Job Details', () => {
    expect(rankGroupOf({ fitCategory: 'Strong' })).toBe(RANK_NOT_SCORED)
    expect(rankGroupOf(scored('a', 70))).toBe(RANK_SCORED)
    expect(rankBasis({ jobId: 'x' })).toMatchObject({ group: RANK_NOT_SCORED, score: null })
    expect(rankBasis(scored('a', 75))).toMatchObject({ group: RANK_SCORED, score: 75, stale: false })
  })

  it('a heading starts each group of the default order once, and the unscored group is marked', () => {
    const rows = [scored('a', 90), scored('b', 50), { jobId: 'c' }, scored('d', 100, { blockedBy: [{ kind: 'language' }] })]
    expect(rows.map((r) => defaultGroupOf(r))).toEqual([RANK_SCORED, RANK_SCORED, RANK_NOT_SCORED, 'blocked'])
    expect(rows.map((_, i) => groupHeading(rows, i) !== null)).toEqual([true, false, true, true])
    expect(groupHeading(rows, 2)).toMatch(/Not scored/)
  })
})
