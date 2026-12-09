// One definition of the Jobs counts (owner brief 2026-12-09): every row in exactly one category, the thresholds from Settings (never in the file),
// the boundary at or above, Blocked wins over a stamped match.
import { describe, expect, it } from 'vitest'
import { CATEGORY_IDS, categoryCounts, categoryLabels, categoryOf, filtersNarrow, listFigures, statusCounts } from '../../src/modules/jobs/listFigures.js'

const matched = (percent) => ({ jobId: `m${percent}`, qualification: 'matched', matchPercent: percent })
const rows = [
  matched(95), matched(90), matched(89), matched(65), matched(64),
  { jobId: 'u', qualification: 'unclear' },
  { jobId: 'n' },
  { jobId: 'b', blockedBy: ['x'], qualification: 'matched', matchPercent: 99 },
]

describe('the categories', () => {
  it('count every row once, and the total is their sum', () => {
    const counts = categoryCounts(rows)
    expect(CATEGORY_IDS.reduce((sum, id) => sum + counts[id], 0)).toBe(counts.total)
    expect(counts.total).toBe(rows.length)
    expect(counts).toMatchObject({ high: 2, main: 2, low: 1, unclear: 1, notMatched: 1, blocked: 1 })
  })

  it('read the thresholds they are given, at or above, and the labels follow them', () => {
    const counts = categoryCounts(rows, { high: 95, main: 60 })
    expect(counts).toMatchObject({ high: 1, main: 4, low: 0 })
    expect(categoryLabels({ high: 95, main: 60 })).toMatchObject({ high: 'Match 95% or more', main: 'Match 60% to 94%', low: 'Match below 60%' })
  })

  it('call a blocked ad blocked whatever match was stamped before', () => {
    expect(categoryOf(rows.at(-1))).toBe('blocked')
  })
})

describe('the two numbers', () => {
  it('stay apart: the whole Active list and the rows after the filters; Recommended is only a derived figure', () => {
    const figures = listFigures({ active: rows, filtered: rows.slice(0, 3), recommended: 4, filteredRecommended: 2 })
    expect(figures.active.total).toBe(8)
    expect(figures.filtered.total).toBe(3)
    expect(figures.active.recommended).toBe(4)
    expect(CATEGORY_IDS).not.toContain('recommended')
    expect(filtersNarrow(figures)).toBe(true)
    expect(filtersNarrow(listFigures({ active: rows, filtered: rows }))).toBe(false)
    expect(listFigures({ active: rows }).filtered).toBeNull()
  })
})

describe('the thresholds in force', () => {
  it('are the ones passed in (Settings), carried on the figures so every screen names its categories with them', () => {
    const cuts = { high: 80, main: 50 }
    expect(listFigures({ active: [], cuts }).cuts).toEqual(cuts)
    expect(Object.values(categoryLabels(cuts)).join(' ')).toMatch(/80/)
    expect(Object.values(categoryLabels(cuts)).join(' ')).toMatch(/50/)
  })
})

describe('the status counts', () => {
  it('are counted over the same rows as the total, a saved ad that left the scored file included', () => {
    const rows = [{ status: 'saved', offList: true }, { status: 'saved' }, {}, { status: 'rejected' }, { status: 'applied_manually' }, { status: 'something_else' }]
    const counts = statusCounts(rows)
    expect(counts).toEqual({ new: 1, saved: 2, rejected: 1, applied_manually: 1 })
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(rows.length) // an unknown status is in the total, in no named count
  })
})
