// "Showing N of M jobs": M is the selected view before the owner's filters. When no filter narrows the list, M is the result itself and is not worked out a second
// time; a filter that narrows it, the profile's salary range included, must still give an M above N (a wrong "M" is a wrong number on the screen).
import { describe, expect, it } from 'vitest'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'
import { withProfileSalaryDefaults } from '../../src/modules/jobs/jobSalary.js'
import { narrowsNothing } from '../../src/modules/jobs/jobFilters.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const seen = new Date(NOW - 86400000).toISOString()
const row = (n, pay) => ({
  jobId: `ad-${n}`, title: `Product Manager ${n}`, company: `Company ${n}`, location: 'Remote', site: 'linkedin', provider: 'linkedin', description: `Ad text ${n}`,
  status: 'new', jobUrl: `https://example.com/jobs/${n}`, firstSeen: seen, lastSeen: seen, salaryMonthlyEur: pay,
})
const STORED = [row(1, { min: 1000, max: 1500 }), row(2, { min: 1200, max: 1800 }), row(3, { min: 4000, max: 5000 }), row(4, { min: 4500, max: 6000 }), row(5, undefined)]
const ask = (filters, mode = 'active') => queryJobList({
  stored: STORED, server: null, applications: null, jobStateDoc: null, reference: NOW, mode, filters, classes: [], recent: false, sort: null,
  offset: 0, limit: 50, activeWindowDays: 14, minFitScore: null, ranking: null,
})

describe('the "of M" shortcut', () => {
  it('is the result itself when nothing narrows the list', () => {
    const answer = ask({})
    expect(narrowsNothing({})).toBe(true)
    expect(answer.counts.viewTotal).toBe(answer.total)
    expect(answer.total).toBe(STORED.length)
  })

  it('a profile salary range narrows the list although the owner set nothing: M stays the whole view', () => {
    const profile = { minSalaryEur: 3000 }
    const effective = withProfileSalaryDefaults({ salaryMode: 'untouched' }, profile)
    expect(narrowsNothing(effective)).toBe(false)
    const answer = ask(effective)
    expect(answer.total).toBeLessThan(STORED.length)
    expect(answer.counts.viewTotal).toBe(STORED.length)
  })

  it('a search term, a box or a typed range narrows it, in Active and in History', () => {
    for (const mode of ['active', 'all']) {
      expect(ask({ searchText: ['Manager 3'] }, mode).counts.viewTotal).toBe(STORED.length)
      expect(ask({ remoteOnly: true }, mode).counts.viewTotal).toBe(STORED.length)
      expect(ask({ salaryMode: 'set', salaryFrom: 3000, salaryTo: '' }, mode).counts.viewTotal).toBe(STORED.length)
    }
  })
})
