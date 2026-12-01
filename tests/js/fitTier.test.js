// Fit of the Jobs list's rows (owner decision 2026-12-01: job-ops replaces P3). The chip and the counts read the job-ops score only; the P3 category
// decides nothing; the backlog's selection groups read the old Fit Score (the rule from before P3), never P3.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import FitTier from '../../src/components/jobs/FitTier.jsx'
import { BAND_BELOW_MIN, BAND_BLOCKED, BAND_NOT_SCORED, BAND_RECOMMENDED, fitBandCounts, fitBandOf, isRecommended, listGroupOf, selectionTierOf } from '../../src/modules/jobs/fitTier.js'

const row = (jobId, jobopsScore, extra = {}) => ({ jobId, matchScore: 60, matchLabel: 'x', ...(jobopsScore === undefined ? {} : { jobopsScore, jobopsCurrent: true }), ...extra })
const blocked = { blockedBy: [{ kind: 'language', text: 'x' }] }

describe('fit buckets by the job-ops score', () => {
  it('at or above the minimum is recommended, below it is below minimum; the P3 category and the old score take no part', () => {
    expect(fitBandOf(row('a', 70, { fitCategory: 'Weak', matchScore: 10 }), 70)).toBe(BAND_RECOMMENDED)
    expect(fitBandOf(row('a', 69, { fitCategory: 'Excellent', matchScore: 99 }), 70)).toBe(BAND_BELOW_MIN)
    expect(fitBandOf(row('a', undefined, { fitCategory: 'Excellent', matchScore: 99 }), 70)).toBe(BAND_NOT_SCORED)
  })

  it('a stale answer counts by its score', () => {
    expect(fitBandOf(row('a', 80, { jobopsCurrent: false }), 70)).toBe(BAND_RECOMMENDED)
  })

  it('a blocked ad is Blocked whatever its score, and never recommended', () => {
    expect(fitBandOf(row('a', 95, blocked), 70)).toBe(BAND_BLOCKED)
    expect(isRecommended(row('a', 95, blocked), 70)).toBe(false)
    expect(isRecommended(row('a', 95, { isClosed: true }), 70)).toBe(false)
  })

  it('without a valid minimum nothing is called recommended on a guessed line', () => {
    // Settings' own range check is validMinFitScore (job-list, jobListQuery, useMinFitScore); the line itself may be a percentile's fractional score (ranking layer)
    for (const bad of [null, undefined, NaN, Infinity, '70']) {
      expect(fitBandOf(row('a', 95), bad)).toBeNull()
      expect(isRecommended(row('a', 95), bad)).toBe(false)
    }
  })

  it('the counts put every open ad in exactly one bucket and add up', () => {
    const rows = [row('a', 90), row('b', 70), row('c', 40), row('d', undefined), row('e', 99, blocked), row('f', 95, { isClosed: true }), row('g', 80, { jobopsCurrent: false })]
    const counts = fitBandCounts(rows, 70)
    expect(counts).toEqual({ recommended: 3, belowMin: 1, notScored: 1, blocked: 1, excludedClosed: 0, scored: 4 })
    const open = rows.filter((r) => !r.isClosed).length
    expect(counts.recommended + counts.belowMin + counts.notScored + counts.blocked).toBe(open)
  })
})

describe('the backlog selection groups ignore P3', () => {
  it('use the old Fit Score (70+ strong, 55-69 possible, Skip weak) and never the P3 tier or category', () => {
    expect(selectionTierOf({ matchScore: 80, fitTier: 'weak', fitCategory: 'Irrelevant' })).toBe('strong')
    expect(selectionTierOf({ matchScore: 60, fitTier: 'strong', fitCategory: 'Excellent' })).toBe('possible')
    expect(selectionTierOf({ matchScore: 90, applyRecommendation: 'Skip' })).toBe('weak')
    expect(listGroupOf({ matchScore: 80, matchLabel: 'x', fitCategory: 'Irrelevant' })).toBe('strong')
    expect(listGroupOf({ matchScore: 80, matchLabel: 'x', ...blocked })).toBe('blocked')
    expect(listGroupOf({ matchScore: 3, matchLabel: 'Not read', readStatus: 'not_read' })).toBe('notRead')
  })
})

describe('the fit chip', () => {
  const cell = (r) => renderToStaticMarkup(createElement(FitTier, { job: r }))

  it('shows "Fit N", Stale when stale, Blocked for a blocked ad, and never a P3 category', () => {
    expect(cell(row('a', 82, { fitCategory: 'Excellent' }))).toContain('Fit 82')
    expect(cell(row('a', 82, { fitCategory: 'Excellent' }))).not.toContain('Excellent')
    expect(cell(row('a', 82, { jobopsCurrent: false }))).toContain('Stale')
    expect(cell(row('a', 82, blocked))).toContain('Blocked')
  })

  it('a score wins over "Not read": job-ops scores an ad the reading has not read', () => {
    const html = cell(row('a', 75, { matchLabel: 'Not read', readStatus: 'not_read' }))
    expect(html).toContain('Fit 75')
    expect(html).not.toContain('Not read<')
  })
})
