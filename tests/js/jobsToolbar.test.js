// The Jobs toolbar's rules (owner brief 2026-12-10): the result count, the view tabs and their boundaries, what "Clear all" touches, the multi-select tags and the
// list options' defaults. Invariants, not markup.
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'
import { fitTabs, shownCountText } from '../../src/modules/jobs/fitTabs.js'
import { CLEAR_ALL_FILTERS, activeFilterChips, userFiltersDiffer } from '../../src/modules/jobs/jobFilters.js'
import { fitViewCut } from '../../src/modules/jobs/jobListView.js'
import { matchBandOf } from '../../src/modules/jobs/qualification.js'
import { LIST_OPTION_DEFAULTS } from '../../src/modules/ai/gateClient.js'

const stored = (jobId, extra = {}) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', status: 'new', ...extra })
const routeRow = (jobId, extra = {}) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', site: 'linkedin', class: 'found', firstSeen: '2026-11-19T00:00:00Z', lastSeen: '2026-11-19T00:00:00Z', ...extra })
const matched = (percent) => ({ qualification: 'matched', matchPercent: percent })

describe('result count: "Showing N of M jobs"', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  const percents = { a: 95, b: 80, c: 70, d: 40, e: 66 }
  const input = {
    stored: ids.map((id) => stored(id, { ...matched(percents[id]), company: id === 'a' ? 'Zed' : 'Acme' })),
    server: ids.map((id) => routeRow(id, { ...matched(percents[id]), company: id === 'a' ? 'Zed' : 'Acme' })),
    applications: { status: 'ready', store: { applications: {} } },
    reference: Date.parse('2026-11-20T12:00:00Z'), offset: 0, limit: 2, activeWindowDays: 14, mode: 'active',
  }

  it('M is the selected view before the user filters, whatever the page size; N is what the filters leave', () => {
    const view = queryJobList({ ...input, filters: { fitView: 'main' } })
    expect(view.total).toBe(3) // 80, 70 and 66 sit between 65 and 89
    expect(view.rows).toHaveLength(2) // paging does not enter
    expect(view.counts.viewTotal).toBe(3)
    const filtered = queryJobList({ ...input, filters: { fitView: 'main', company: ['Zed'] } })
    expect(filtered.total).toBe(0)
    expect(filtered.counts.viewTotal).toBe(3) // unchanged by the filter
    expect(queryJobList({ ...input, filters: { fitView: 'all', searchText: ['Ad a'] } }).counts.viewTotal).toBe(5)
  })

  it('History counts the whole of History before its own filters', () => {
    const history = queryJobList({ ...input, mode: 'all', filters: { searchText: ['Ad c'] } })
    expect(history.total).toBe(1)
    expect(history.counts.viewTotal).toBe(5)
  })

  it('says "Showing M jobs" when nothing is left out, and "N of M" when something is', () => {
    expect(shownCountText(5, 5)).toBe('Showing 5 jobs')
    expect(shownCountText(1, 1)).toBe('Showing 1 job')
    expect(shownCountText(2, 5)).toBe('Showing 2 of 5 jobs')
    expect(shownCountText(0, 5)).toBe('Showing 0 of 5 jobs')
    expect(shownCountText(4, null)).toBe('Showing 4 jobs')
  })
})

describe('view tabs', () => {
  const counts = { matching: true, recommended: 9, matchHigh: 3, matchMain: 6, unclear: 2, matchLow: 4, all: 20 }

  it('are Recommended, the top band, the middle band, Unclear, Below, All active, with the configured boundaries', () => {
    expect(fitTabs({ view: 'recommended', counts, matchCuts: { high: 90, main: 65 } }).map((t) => t.label)).toEqual([
      'Recommended (9)', 'Match 90%+ (3)', 'Match 65-89% (6)', 'Unclear (2)', 'Below 65% (4)', 'All active (20)',
    ])
    expect(fitTabs({ view: 'all', counts, matchCuts: { high: 85, main: 60 } }).map((t) => t.label).slice(1, 5)).toEqual([
      'Match 85%+ (3)', 'Match 60-84% (6)', 'Unclear (2)', 'Below 60% (4)',
    ])
  })

  it('show no band tab before any ad is matched', () => {
    expect(fitTabs({ view: 'recommended', counts: { matching: false, recommended: 1, all: 2 } }).map((t) => t.id)).toEqual(['recommended', 'all'])
  })

  it('the middle band holds exactly the ads between the thresholds, and overlaps Recommended', () => {
    const cuts = { high: 80, main: 50 }
    const rows = [95, 80, 79, 50, 49].map((p, i) => ({ jobId: String(i), jobopsScore: 90 - i, ...matched(p), matchCuts: cuts }))
    expect(fitViewCut(rows, 'main', null).map((r) => matchBandOf(r))).toEqual(['main', 'main'])
    expect(fitViewCut(rows, 'main', null).map((r) => r.matchPercent)).toEqual([79, 50])
    const recommended = fitViewCut(rows, 'recommended', 0, { matching: true, target: 10 }).map((r) => r.matchPercent)
    expect(recommended).toEqual(expect.arrayContaining([79, 50])) // not exclusive: also in the band tab
  })
})

describe('Clear all', () => {
  it('resets user filters only, never the view, the mode, the thresholds or the sort', () => {
    for (const key of ['fitView', 'listMode', 'matchHighPercent', 'matchMainPercent', 'minFitScore', 'sort']) expect(CLEAR_ALL_FILTERS).not.toHaveProperty(key)
  })

  it('is enabled only when a user filter differs', () => {
    expect(userFiltersDiffer({ searchText: [], location: [], site: [], provider: [], company: [], status: '', salaryMode: 'untouched', fitView: 'high' })).toBe(false)
    expect(userFiltersDiffer({ ...CLEAR_ALL_FILTERS })).toBe(false)
    expect(userFiltersDiffer({ searchText: ['pm'] })).toBe(true)
    expect(userFiltersDiffer({ remoteOnly: true })).toBe(true)
    expect(userFiltersDiffer({ salaryMode: 'set', salaryFrom: 2000 })).toBe(true)
    expect(userFiltersDiffer({ salaryIncludeUnknown: false })).toBe(true)
  })
})

describe('multi-select tags', () => {
  it('one value names it, several count, and the full list is the detail', () => {
    const [one] = activeFilterChips({ company: ['Clarivate'] })
    expect(one.label).toBe('Company: Clarivate')
    const [many] = activeFilterChips({ company: ['Clarivate', 'Acme', 'Nebius'] })
    expect(many.label).toBe('Company: 3 selected')
    expect(many.detail).toBe('Clarivate, Acme, Nebius')
    expect(many.patch).toEqual({ company: [] })
    expect(activeFilterChips({ site: ['a', 'b'] })[0].label).toBe('Source: 2 selected')
    expect(activeFilterChips({ provider: ['greenhouse', 'lever'] })[0].label).toBe('Provider: 2 selected')
  })
})

describe('list options defaults', () => {
  it('"Restore defaults" matches the application defaults written in ai_gate.py', () => {
    const source = fs.readFileSync(new URL('../../python/llm/ai_gate.py', import.meta.url), 'utf8')
    const value = (key) => new RegExp(`"${key}":\\s*([^,#\\n]+)`).exec(source)?.[1].trim()
    expect(Number(value('minFitScore'))).toBe(LIST_OPTION_DEFAULTS.minFitScore)
    expect(Number(value('matchHighPercent'))).toBe(LIST_OPTION_DEFAULTS.matchHighPercent)
    expect(Number(value('matchMainPercent'))).toBe(LIST_OPTION_DEFAULTS.matchMainPercent)
    expect(value('recommendedPercentile')).toBe('None')
    expect(value('rankExcludeClosed')).toBe('True')
  })
})
