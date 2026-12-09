// The main list once ads are matched (owner spec 2026-12-08): which ads it holds. A mistake here hides an opportunity.
import { describe, expect, it } from 'vitest'
import { fitViewCut } from '../../src/modules/jobs/jobListView.js'
import { compareDefault } from '../../src/modules/jobs/jobTableModel.js'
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

  it('is held to the target in the order the list shows, and a Saved, applied or Keep ad is never dropped for it', () => {
    expect(ids(fitViewCut(rows, 'recommended', 70, { target: 1 }))).toEqual(['high', 'saved'])
  })

  it('orders by band first and the fit score within a band', () => {
    expect(ids([...rows].sort(compareDefault)).slice(0, 3)).toEqual(['high', 'main', 'saved'])
  })

  it('follows the thresholds set on the Jobs page', () => {
    const config = rankingConfigOf({ matchHighPercent: 70, matchMainPercent: 64, matchTarget: 2 })
    const banded = applyRanking(rows, config, { reference: 0, minFitScore: 70 }).rows
    expect(ids(fitViewCut(banded, 'high', 70))).toEqual(['high', 'saved'])
    expect(ids(fitViewCut(banded, 'recommended', 70))).toEqual(['high', 'main', 'low', 'saved'])
    expect(ids(fitViewCut(banded, 'recommended', 70, { target: config.matchTarget }))).toEqual(['high', 'low', 'saved']) // 'low' is now in the main band; same fit score as 'main', so the ad id decides
  })

  it('keeps the earlier fit-score cut until an ad has been matched', () => {
    expect(ids(fitViewCut([{ jobId: 'a', jobopsScore: 80 }, { jobId: 'b', jobopsScore: 10 }], 'recommended', 70))).toEqual(['a'])
  })
})
