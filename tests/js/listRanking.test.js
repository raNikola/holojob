// The Jobs list's default order (owner brief 2026-12-01): assessed ads by core coverage, a different track after them, ads without coverage
// below the assessed ones, Blocked and closed last. Invariants only; the category never decides the order.
import { describe, expect, it } from 'vitest'
import { DEFAULT_SORT, orderRows } from '../../src/modules/jobs/jobTableModel.js'
import { RANK_DIFFERENT_TRACK, RANK_NOT_ASSESSED, RANK_RANKED, coverageOf, defaultGroupOf, groupHeading, rankBasis, rankGroupOf } from '../../src/modules/jobs/listRanking.js'

const assessed = (jobId, value, extra = {}) => ({ jobId, fitCategory: 'Strong', fitCoverage: { value, core: 4, resolved: 4, shown: 3, transferable: 0, contradicted: 1, missing: 0, unclear: 0 }, ...extra })
const ids = (rows) => rows.map((r) => r.jobId)
const order = (rows) => ids(orderRows(rows, DEFAULT_SORT, '2026-12-01'))

describe('default order of the Jobs list', () => {
  it('puts higher coverage first whatever the category says', () => {
    const rows = [assessed('excellent-low', 0.4, { fitCategory: 'Excellent' }), assessed('possible-high', 0.9, { fitCategory: 'Possible' }), assessed('mid', 0.6)]
    expect(order(rows)).toEqual(['possible-high', 'mid', 'excellent-low'])
  })

  it('ranks assessed ads, then a different track, then ads without coverage, then Blocked, then closed', () => {
    const rows = [
      assessed('closed', 1, { isClosed: true }),
      assessed('blocked', 1, { blockedBy: [{ kind: 'language' }] }),
      { jobId: 'not-read', matchLabel: 'Not read', readStatus: 'not_read' },
      { jobId: 'no-answer', matchScore: 95 },
      assessed('other-role', 1, { roleClass: 'other' }),
      assessed('p3-different', 1, { fitTrack: 'different' }),
      assessed('low', 0.1),
    ]
    const got = order(rows)
    expect(got.slice(0, 1)).toEqual(['low'])
    expect(new Set(got.slice(1, 3))).toEqual(new Set(['other-role', 'p3-different']))
    expect(new Set(got.slice(3, 5))).toEqual(new Set(['not-read', 'no-answer']))
    expect(got.slice(5)).toEqual(['blocked', 'closed'])
  })

  it('breaks a coverage tie by the neutral order (remote-feasible from Serbia first, then newest)', () => {
    const rows = [
      assessed('old', 0.5, { datePosted: '2026-11-01' }),
      assessed('new', 0.5, { datePosted: '2026-11-20' }),
      assessed('feasible', 0.5, { datePosted: '2026-10-01', eligibility: { state: 'authorized' } }),
    ]
    expect(order(rows)).toEqual(['feasible', 'new', 'old'])
  })

  it('only orders: every ad stays in the list, none is added or dropped', () => {
    const rows = [assessed('a', 0.2), { jobId: 'b' }, assessed('c', 0.8, { blockedBy: [{ kind: 'location' }] }), assessed('d', 0.5, { roleClass: 'other' })]
    expect(order(rows).sort()).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('coverage and rank group', () => {
  it('reads coverage only from a fit answer with a value in 0..1', () => {
    expect(coverageOf(assessed('a', 0.5))).toBe(0.5)
    expect(coverageOf({ fitCoverage: { value: 0.5 } })).toBeNull() // no fit answer
    expect(coverageOf(assessed('a', null))).toBeNull() // no resolved core requirement
    expect(coverageOf(assessed('a', 1.5))).toBeNull()
    expect(coverageOf({ fitCategory: 'Strong' })).toBeNull() // stamped before the ranking
  })

  it('an ad without coverage is not assessed, and says so on Job Details', () => {
    expect(rankGroupOf({ fitCategory: 'Possible' })).toBe(RANK_NOT_ASSESSED)
    expect(rankGroupOf(assessed('a', 0.7))).toBe(RANK_RANKED)
    expect(rankGroupOf(assessed('a', 0.7, { roleClass: 'other' }))).toBe(RANK_DIFFERENT_TRACK)
    expect(rankBasis({ jobId: 'x' })).toMatchObject({ group: RANK_NOT_ASSESSED, coverage: null })
    expect(rankBasis(assessed('a', 0.75))).toMatchObject({ group: RANK_RANKED, coverage: 0.75, counts: { core: 4, shown: 3 } })
  })

  it('a heading starts each group of the default order once', () => {
    const rows = [assessed('a', 0.9), assessed('b', 0.5), { jobId: 'c' }, assessed('d', 1, { blockedBy: [{ kind: 'language' }] })]
    expect(rows.map((r) => defaultGroupOf(r))).toEqual([RANK_RANKED, RANK_RANKED, RANK_NOT_ASSESSED, 'blocked'])
    expect(rows.map((_, i) => groupHeading(rows, i) !== null)).toEqual([true, false, true, true])
  })
})
