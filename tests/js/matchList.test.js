// The main list once ads are matched (owner spec 2026-12-08): which ads it holds. A mistake here hides an opportunity.
import { describe, expect, it } from 'vitest'
import { matchBandOf, matchCounts, matchChipLabel } from '../../src/modules/jobs/qualification.js'
import { categoryCounts } from '../../src/modules/jobs/listFigures.js'
import { fitViewCut } from '../../src/modules/jobs/jobListView.js'
import { compareDefault, orderRows } from '../../src/modules/jobs/jobTableModel.js'
import { applyRanking, rankingConfigOf } from '../../src/modules/jobs/rankingLayer.js'

const ad = (jobId, matchPercent, jobopsScore, extra = {}) => ({ jobId, matchPercent, jobopsScore, qualification: 'matched', ...extra })
const ids = (rows) => rows.map((row) => row.jobId)

const rows = [
  ad('high', 95, 71),
  ad('main', 65, 99),
  ad('low', 64, 99),
  { jobId: 'unclear', qualification: 'unclear', matchPercent: 100, jobopsScore: 99 },
  ad('blocked', 100, 99, { blockedBy: [{ kind: 'language' }] }),
  ad('saved', 70, 70, { protectedAd: true }),
  { jobId: 'unmatched', jobopsScore: 100 },
]

describe('the matched main list', () => {
  it('holds the ads at 65% and more only; the others stay reachable by their own filters', () => {
    expect(ids(fitViewCut(rows, 'recommended', 70))).toEqual(['high', 'main', 'saved'])
    expect(ids(fitViewCut(rows, 'low', 70))).toEqual(['low'])
    expect(ids(fitViewCut(rows, 'unclear', 70))).toEqual(['unclear'])
    expect(fitViewCut(rows, 'all', 70)).toHaveLength(rows.length)
  })

  it('is the fixed window: the first N counted ads in the walk\'s order (job-ops score first), a Saved or Keep ad always shown and never counted', () => {
    expect(ids(fitViewCut(rows, 'recommended', 70, { target: 1 }))).toEqual(['main', 'saved'])
    expect(ids(fitViewCut(rows, 'recommended', 70, { target: 5 }))).toEqual(['high', 'main', 'saved']) // no padding: only two ads qualify
  })

  it('orders by band first and the fit score within a band', () => {
    expect(ids([...rows].sort(compareDefault)).slice(0, 3)).toEqual(['high', 'main', 'saved'])
  })

  it('All active is by the Fit score alone (a Fit 88 above a Fit 3 whatever its Match range); the unscored, Blocked and closed rows stay last', () => {
    const mixed = [
      ad('fit3-high-match', 95, 3),
      ad('fit88-low-match', 10, 88),
      { jobId: 'fit50-unclear', qualification: 'unclear', jobopsScore: 50 },
      { jobId: 'no-fit', qualification: 'unclear' },
      ad('blocked', 100, 99, { blockedBy: [{ kind: 'language' }] }),
      ad('closed', 100, 99, { isClosed: true }),
    ]
    expect(ids(orderRows(mixed, null, 0, { matchFirst: false }))).toEqual(['fit88-low-match', 'fit50-unclear', 'fit3-high-match', 'no-fit', 'blocked', 'closed'])
    // the tabs and the Recommended list keep the Match bands first
    expect(ids(orderRows(mixed, null, 0)).slice(0, 2)).toEqual(['fit3-high-match', 'fit50-unclear'])
  })

  it('an ad with no usable text is Not matched yet (and keeps its Not read badge), never Unclear; it moves to Unclear or a band once it is read and matched', () => {
    const stored = { jobId: 'stored-unclear', qualification: 'unclear', readStatus: 'not_read', matchLabel: 'Not read' } // what older versions stamped: no rewrite of the record
    const readUnclear = { jobId: 'read-unclear', qualification: 'unclear', readStatus: 'ok' }
    expect(matchBandOf(stored)).toBeNull()
    expect(matchBandOf(readUnclear)).toBe('unclear')
    expect(matchChipLabel(stored)).toBeNull()
    expect(matchCounts([stored, readUnclear])).toMatchObject({ unclear: 1, notMatched: 1 })
    expect(categoryCounts([stored, readUnclear])).toMatchObject({ unclear: 1, notMatched: 1 })
    expect(ids(fitViewCut([stored, readUnclear], 'unclear', 70))).toEqual(['read-unclear'])
    // read, then matched on usable text: the band follows the new stamp
    expect(matchBandOf({ jobId: 'stored-unclear', qualification: 'matched', matchPercent: 80, readStatus: 'ok' })).toBe('main')
    // Blocked rules unchanged
    expect(matchBandOf({ ...stored, blockedBy: [{ kind: 'language' }] })).toBe('blocked')
  })

  it('follows the thresholds set on the Jobs page', () => {
    const config = rankingConfigOf({ matchHighPercent: 70, matchMainPercent: 64, matchTarget: 2 })
    const banded = applyRanking(rows, config, { reference: 0, minFitScore: 70 }).rows
    expect(ids(fitViewCut(banded, 'high', 70))).toEqual(['high', 'saved'])
    expect(ids(fitViewCut(banded, 'recommended', 70))).toEqual(['high', 'main', 'low', 'saved'])
    expect(ids(fitViewCut(banded, 'recommended', 70, { target: config.matchTarget }))).toEqual(['main', 'low', 'saved']) // 'low' is now in the main band; same score as 'main', so the ad id decides who is first, and 'high' (Fit 71) is pushed out
  })

  it('keeps the earlier fit-score cut until an ad has been matched', () => {
    expect(ids(fitViewCut([{ jobId: 'a', jobopsScore: 80 }, { jobId: 'b', jobopsScore: 10 }], 'recommended', 70))).toEqual(['a'])
  })
})
