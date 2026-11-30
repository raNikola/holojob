// Coarse tiers of the Jobs list (owner decision 2026-11-21, option A) and the group headings. Since 2026-11-30 the tier is the fit assessment's
// (`fitTier` stamped by python/job_scoring/fit_assess.py); the Fit Score no longer decides it.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import FitTier from '../../src/components/jobs/FitTier.jsx'
import { TIER_POSSIBLE, TIER_STRONG, TIER_WEAK, groupHeading, isProvisionalTier, listGroupOf, tierCounts, tierOf } from '../../src/modules/jobs/fitTier.js'
import { defaultOrder } from '../../src/modules/jobs/jobTableModel.js'

// A row as scoring writes it; `fitTier` stands for the fit answer this placement needs (the order and heading tests below are about groups, not the rule).
const fitTierFor = (score) => (score === undefined ? undefined : score >= 70 ? TIER_STRONG : score >= 55 ? TIER_POSSIBLE : TIER_WEAK)
const row = (jobId, matchScore, extra = {}) => ({ jobId, matchScore, matchLabel: 'x', fitTier: fitTierFor(matchScore), ...extra })

describe('tier assignment', () => {
  it('takes the tier from the fit answer, never from the Fit Score', () => {
    expect(tierOf(row('a', 95, { fitTier: TIER_WEAK }))).toBe(TIER_WEAK)
    expect(tierOf(row('a', 10, { fitTier: TIER_STRONG }))).toBe(TIER_STRONG)
    expect(tierOf(row('a', 60, { fitTier: TIER_POSSIBLE }))).toBe(TIER_POSSIBLE)
  })

  it('an ad without a fit answer is in no tier and sits in the Not read group, whatever its old score', () => {
    const r = row('a', 95, { fitTier: undefined })
    expect(tierOf(r)).toBeNull()
    expect(listGroupOf(r)).toBe('notRead')
  })

  it('a blocked ad is in no tier, whatever its fit answer', () => {
    expect(tierOf(row('a', 95, { blockedBy: [{ kind: 'language', text: 'x' }] }))).toBeNull()
    expect(tierOf(row('a', 95, { applyRecommendation: 'Blocked' }))).toBeNull()
    expect(listGroupOf(row('a', 95, { fitTier: undefined, blockedBy: [{ kind: 'language', text: 'x' }] }))).toBe('blocked')
  })

  it('an ad with no text is in no tier', () => {
    expect(tierOf(row('a', undefined))).toBeNull()
    expect(listGroupOf(row('a', 3, { matchLabel: 'Not read', readStatus: 'not_read' }))).toBe('notRead')
  })
})

describe('groups and headings in the default order', () => {
  it('a blocked ad sits in its own group after every tier, never under a tier heading', () => {
    const rows = [row('blocked', 99, { blockedBy: [{ kind: 'location', text: 'x' }] }), row('weak', 10), row('strong', 80)]
    const ordered = defaultOrder(rows).map((r) => listGroupOf(r))
    expect(ordered).toEqual([TIER_STRONG, TIER_WEAK, 'blocked'])
  })

  it('shows a heading only where a group starts, and says the group is not ranked', () => {
    const rows = [row('s1', 90), row('s2', 80), row('p', 60)]
    expect(groupHeading(rows, 0)).toContain('Strong fit')
    expect(groupHeading(rows, 0)).toContain('Not ranked by fit')
    expect(groupHeading(rows, 1)).toBeNull()
    expect(groupHeading(rows, 2)).toContain('Possible fit')
  })
})

describe('the Engine not run marker (a Strong fit without an engine answer is provisional)', () => {
  const cell = (r) => renderToStaticMarkup(createElement(FitTier, { job: r }))
  const notRun = { engineCoverage: { status: 'not_evaluated', reason: 'no_answer' } }

  it('marks a Strong fit the engine has not evaluated, and says the placement is provisional', () => {
    const r = row('a', 80, notRun)
    expect(isProvisionalTier(r)).toBe(true)
    const html = cell(r)
    expect(html).toContain('Strong fit')
    expect(html).toContain('Engine not run')
    expect(html).toContain('provisional until the evidence engine has run')
  })

  it('marks no other case: answered, not applicable, or a tier the engine ceiling cannot lower', () => {
    for (const r of [row('a', 80, { engineCoverage: { status: 'answered' } }), row('b', 80, { engineCoverage: { status: 'not_applicable' } }), row('c', 80), row('d', 60, notRun), row('e', 30, notRun), row('f', 90, { ...notRun, blockedBy: [{ kind: 'language', text: 'x' }] })]) {
      expect(isProvisionalTier(r)).toBe(false)
      expect(cell(r)).not.toContain('Engine not run')
    }
  })

  it('a marked ad keeps its tier and its place: the marker changes no tier and no order', () => {
    expect(tierOf(row('a', 80, notRun))).toBe(tierOf(row('a', 80)))
    expect(defaultOrder([row('b', 80, notRun), row('a', 80)]).map((r) => r.jobId)).toEqual(['a', 'b'])
  })
})

describe('tierCounts', () => {
  it('counts the tiers, leaves blocked and unscored rows out, and honours the filter', () => {
    const rows = [row('a', 80), row('b', 71, { isClosed: true }), row('c', 60), row('d', 20), row('e', 90, { blockedBy: [{ kind: 'location', text: 'x' }] }), row('f', undefined)]
    expect(tierCounts(rows)).toEqual({ strong: 2, possible: 1, weak: 1 })
    expect(tierCounts(rows, (r) => !r.isClosed)).toEqual({ strong: 1, possible: 1, weak: 1 })
  })
})
