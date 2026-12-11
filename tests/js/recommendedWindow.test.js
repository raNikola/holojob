// The Recommended window is one rule on two sides (owner decision 2026-12-11): this file runs the shared fixture through the list's code; the Python side runs the same
// fixture in tests/python/test_recommended_window.py. A drift would show the owner a list the walk did not count.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { recommendedWindowIds, walkOrder } from '../../src/modules/jobs/recommendedWindow.js'
import { fitViewCut } from '../../src/modules/jobs/jobListView.js'

const fixture = JSON.parse(readFileSync(new URL('../fixtures/recommended-window.json', import.meta.url), 'utf8'))
const orderedIds = (set, rows) => [...rows].filter((r) => set.has(r.jobId)).sort(walkOrder).map((r) => r.jobId)

describe('the Recommended window, shared fixture', () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const ids = recommendedWindowIds(fixture.rows, { matching: c.matching, target: c.target, line: c.line })
      expect(orderedIds(ids, fixture.rows)).toEqual(c.ids)
    })
  }

  it('the owner\'s filters never change the window: a narrow search does not pull a lower ad in', () => {
    const windowIds = recommendedWindowIds(fixture.rows, { matching: true, target: 1, line: 70 })
    const searched = fixture.rows.filter((r) => r.jobId !== 'c-main') // a search that leaves the best ad out
    const shown = fitViewCut(searched, 'recommended', 70, { matching: true, windowIds }).map((r) => r.jobId)
    expect(shown).toEqual(['h-saved']) // only the Saved ad: the window's one place belongs to c-main
  })

  it('a Saved or Keep ad is always shown and takes no place; an Applied one is not shown', () => {
    const windowIds = recommendedWindowIds(fixture.rows, { matching: true, target: 1, line: 70 })
    const kept = fitViewCut(fixture.rows, 'recommended', 70, { matching: true, windowIds, appliedIds: new Set() }).map((r) => r.jobId)
    expect(kept).toEqual(['c-main', 'h-saved'])
    const applied = fitViewCut(fixture.rows, 'recommended', 70, { matching: true, windowIds, appliedIds: new Set(['h-saved']) }).map((r) => r.jobId)
    expect(applied).toEqual(['c-main'])
  })
})
