import { describe, expect, it } from 'vitest'
import {
  CLEAR_ALL_FILTERS,
  activeFilterChips,
  isNoLongerListed,
  filterJobs,
  moreFiltersCount,
  normalizeMultiFilter,
  normalizeTerms,
} from '../../src/modules/jobs/jobFilters.js'
import { withProfileSalaryDefaults } from '../../src/modules/jobs/jobSalary.js'
import { FILTER_HELP } from '../../src/modules/jobs/filterHelp.js'

const jobs = [
  { jobId: '1', site: 'linkedin', provider: 'jobspy', priority: 'P1' },
  { jobId: '2', site: 'nebius', provider: 'greenhouse', priority: 'P2' },
  { jobId: '3', site: 'fivetran', provider: 'greenhouse', priority: 'P2' },
  { jobId: '4', site: 'infostud', priority: 'Reject' },
]
const ids = (list) => list.map((j) => j.jobId)

describe('multi-value Source and Provider filters', () => {
  it('a saved single value still works, a list keeps any of them, empty keeps all', () => {
    expect(ids(filterJobs(jobs, { site: 'nebius' }))).toEqual(['2'])
    expect(ids(filterJobs(jobs, { site: ['nebius', 'fivetran'] }))).toEqual(['2', '3'])
    expect(filterJobs(jobs, { site: [] })).toHaveLength(4)
    expect(filterJobs(jobs, { site: '' })).toHaveLength(4)
  })

  it('matches case-insensitively', () => {
    expect(ids(filterJobs(jobs, { site: ['NEBIUS'] }))).toEqual(['2'])
  })

  it('Provider falls back to the site when the job has none', () => {
    expect(ids(filterJobs(jobs, { provider: ['greenhouse', 'infostud'] }))).toEqual(['2', '3', '4'])
    expect(ids(filterJobs(jobs, { provider: 'jobspy' }))).toEqual(['1'])
  })

  it('normalizeMultiFilter reads a string as a list of one', () => {
    expect(normalizeMultiFilter('a')).toEqual(['a'])
    expect(normalizeMultiFilter('')).toEqual([])
    expect(normalizeMultiFilter(null)).toEqual([])
    expect(normalizeMultiFilter(['a', '', 'b'])).toEqual(['a', 'b'])
  })
})

describe('Search and Location terms', () => {
  const ads = [
    { jobId: 'a', title: 'Product Manager', company: 'Acme', location: 'Niš, Serbia' },
    { jobId: 'b', title: 'Delivery Lead', company: 'Beta', location: 'Berlin, Germany' },
    { jobId: 'c', title: 'Designer', company: 'Acme', location: 'Remote' },
  ]

  it('a job matches a field when it holds ANY of its terms; different fields combine with AND', () => {
    expect(ids(filterJobs(ads, { searchText: ['product', 'delivery'] }))).toEqual(['a', 'b'])
    expect(ids(filterJobs(ads, { location: ['serbia', 'remote'] }))).toEqual(['a', 'c'])
    expect(ids(filterJobs(ads, { searchText: ['product', 'delivery'], location: ['berlin'] }))).toEqual(['b'])
    expect(ids(filterJobs(ads, { searchText: ['acme'], location: ['remote', 'berlin'] }))).toEqual(['c'])
  })

  it('a single string saved before the tags still filters', () => {
    expect(ids(filterJobs(ads, { searchText: 'Delivery', location: 'ber' }))).toEqual(['b'])
    expect(normalizeTerms('x')).toEqual(['x'])
    expect(normalizeTerms('  ')).toEqual([])
  })

  it('keeps at most three distinct, trimmed terms', () => {
    expect(normalizeTerms([' a ', 'A', 'b', '', 'c', 'd'])).toEqual(['a', 'b', 'c'])
  })

  it('has one chip per field naming every term, and the patch empties the list', () => {
    const chips = activeFilterChips({ searchText: ['a', 'b'], location: ['c'] })
    expect(chips.map((c) => c.label)).toEqual(['Search: a or b', 'Location: c'])
    expect(chips[0].patch).toEqual({ searchText: [] })
    expect(CLEAR_ALL_FILTERS.searchText).toEqual([])
    expect(CLEAR_ALL_FILTERS.location).toEqual([])
  })
})

describe('active filter chips', () => {
  it('lists nothing for the defaults', () => {
    expect(activeFilterChips({ searchText: [], location: [], site: [], provider: [], status: '', remoteOnly: false })).toEqual([])
  })

  it('has one removable chip per active filter, and the patch resets that filter only', () => {
    const chips = activeFilterChips({ site: ['nebius', 'fivetran'], remoteOnly: true, hideNeedsVisa: true, provider: 'greenhouse' })
    expect(chips.map((c) => c.label)).toEqual([
      'Source: nebius, fivetran',
      'Remote only',
      'Provider: greenhouse',
      'Hiding jobs that need a visa',
    ])
    expect(chips[0].patch).toEqual({ site: [] })
    expect(chips[1].patch).toEqual({ remoteOnly: false })
  })

  it('counts only the filters inside More filters', () => {
    const chips = activeFilterChips({ site: ['a'], provider: ['x'], hideNeedsVisa: true, salaryFrom: 2500, salaryTo: '' })
    expect(moreFiltersCount(chips)).toBe(3)
  })

  it('Clear all sets salary to empty, so the profile figures do not come back', () => {
    const cleared = { ...CLEAR_ALL_FILTERS }
    const effective = withProfileSalaryDefaults(cleared, { minSalaryEur: 2500, desiredSalaryMinEur: 3000, desiredSalaryMaxEur: 4500 })
    expect(activeFilterChips(effective)).toEqual([])
    expect(filterJobs(jobs, effective)).toHaveLength(4)
  })
})

describe('filter tooltips', () => {
  it('every filter on the panel has a text', () => {
    for (const key of ['searchText', 'location', 'site', 'status', 'remoteOnly', 'provider', 'salary', 'hideNeedsVisa', 'hideNoLongerListed']) {
      expect(FILTER_HELP[key], key).toBeTruthy()
    }
  })
})

describe('Hide jobs no longer listed', () => {
  const list = [{ jobId: 'a' }, { jobId: 'b', isClosed: true }, { jobId: 'c', isClosed: false }]

  it('is off by default and when unset', () => {
    // showNotOnBoard is the newer default-off filter (eligibilityFeasibility.test.js); it is turned on here so this one is read alone.
    expect(filterJobs(list, { showNotOnBoard: true })).toHaveLength(3)
    expect(filterJobs(list, { showNotOnBoard: true, hideNoLongerListed: false })).toHaveLength(3)
  })

  it('drops jobs that disappeared from the source when on', () => {
    expect(ids(filterJobs(list, { hideNoLongerListed: true }))).toEqual(['a', 'c'])
  })

  it('has a chip that is counted in More filters, and Clear all turns it off', () => {
    const chips = activeFilterChips({ hideNoLongerListed: true })
    expect(chips).toEqual([{ key: 'hideNoLongerListed', label: 'Hiding jobs no longer listed', patch: { hideNoLongerListed: false } }])
    expect(moreFiltersCount(chips)).toBe(1)
    expect(CLEAR_ALL_FILTERS.hideNoLongerListed).toBe(false)
  })
})

describe('Hide jobs no longer listed is independent of eligibility gates', () => {
  const list = [
    { jobId: 'open' },
    { jobId: 'unknown', isClosed: undefined },
    { jobId: 'null', isClosed: null },
    { jobId: 'closed', isClosed: true },
    { jobId: 'outside', isClosed: false, workAuthorization: { status: 'outside_allowed' } },
    { jobId: 'visa', eligibility: { state: 'unknown' } },
    { jobId: 'refused', eligibility: { state: 'sponsorship_refused' }, priority: 'Reject', matchScore: 0 },
    { jobId: 'closed-visa', isClosed: true, eligibility: { state: 'sponsorship_refused' } },
  ]

  it('removes only jobs that disappeared from the source', () => {
    expect(ids(filterJobs(list, { hideNoLongerListed: true }))).toEqual(['open', 'unknown', 'null', 'outside', 'visa', 'refused'])
    expect(isNoLongerListed({ isClosed: 'yes' })).toBe(false)
    expect(isNoLongerListed(undefined)).toBe(false)
  })

  it('leaves jobs outside your places or needing a visa to their own filter', () => {
    expect(ids(filterJobs(list, { hideNoLongerListed: true, hideNeedsVisa: true }))).toEqual(['open', 'unknown', 'null', 'outside', 'visa'])
    expect(ids(filterJobs(list, { hideNeedsVisa: true, showNotOnBoard: true }))).toEqual(['open', 'unknown', 'null', 'closed', 'outside', 'visa'])
  })
})
