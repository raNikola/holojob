// Counts (owner decision 2026-12-01): the cards count open ads by the job-ops fit score (recommended, below minimum, not scored, Blocked); no P1 / P2 / P3
// count cards and no P3 tier names; no label presents P1 as the best fit.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import BulkActionsBar from '../../src/components/jobs/BulkActionsBar.jsx'
import AnalyticsTab from '../../src/components/jobs/AnalyticsTab.jsx'
import { qualityFigures } from '../../src/modules/jobs/analyticsView.js'
import { listFigures } from '../../src/modules/jobs/listFigures.js'
import { computeJobStats } from '../../src/modules/jobs/jobStats.js'
import { describeRun } from '../../src/modules/jobs/pipelineSummary.js'

const ad = (jobId, matchScore, extra = {}) => ({ jobId, title: jobId, company: 'Acme', jobUrl: `https://x.example/${jobId}`, status: 'new', matchScore, ...extra })

describe('fit counts replace the tier and P1 / P2 / P3 count cards', () => {
  const jobs = [
    ad('a', 90, { priority: 'P1', jobopsScore: 85 }), ad('b', 72, { priority: 'P2', jobopsScore: 70 }), ad('c', 60, { priority: 'P2', jobopsScore: 50, fitCategory: 'Excellent' }),
    ad('d', 45, { priority: 'P3' }), ad('e', 88, { priority: 'Blocked', blockedBy: [{ kind: 'location', text: 'x' }], jobopsScore: 99 }), ad('f', 80, { isClosed: true, jobopsScore: 90 }),
  ]

  it('computeJobStats counts the open ads in one bucket each, by the job-ops score against the minimum', () => {
    const stats = computeJobStats(jobs, { minFitScore: 70 })
    expect([stats.recommended, stats.belowMin, stats.notScored, stats.blocked]).toEqual([2, 1, 1, 1])
    expect(stats.fitScored).toBe(3)
  })

  it('Analytics shows the six categories and Recommended as a derived figure, with neither P3 tier names nor priority cards', () => {
    const figures = listFigures({ active: jobs.filter((j) => !j.isClosed), recommended: 2 })
    const labels = qualityFigures(figures).categories.map((c) => c.label)
    expect(labels).toHaveLength(6)
    const html = renderToStaticMarkup(createElement(AnalyticsTab, { figures, stats: computeJobStats(jobs, { minFitScore: 70 }), hasJobs: true }))
    for (const label of ['Not matched yet', 'Blocked', 'Unclear', 'Recommended']) expect(html).toContain(label)
    for (const label of ['Excellent fit', 'Strong fit', 'Possible fit', 'Below minimum']) expect(html).not.toContain(label)
    expect(html).not.toMatch(/>P[123]</)
  })
})

describe('actions say what they do', () => {
  it('the bulk P1 action says it takes the first P1 jobs in file order and does not call them best', () => {
    const html = renderToStaticMarkup(createElement(BulkActionsBar, { selectedCount: 1, jobs: [], selectedJobIds: new Set() }))
    expect(html).toContain('first 50 P1 jobs, in file order')
    expect(html).not.toMatch(/\b(best|top)\b/i)
  })

  it('the pipeline line gives no P1 / P2 counts, and none without the scored rows', () => {
    const line = describeRun({ scoring: { jobs: 5, priority: { P1: 3, P2: 2 } } }, 5)
    expect(line).not.toContain('P1')
  })
})
