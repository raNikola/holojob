import { describe, expect, it } from 'vitest'
import { filterJobs, getUniqueProviders } from '../../src/modules/jobs/jobFilters.js'
import { sourceLabel } from '../../src/modules/sources/sourceLabel.js'
import { eventText } from '../../src/modules/jobs/rescrapeRun.js'

// The provider name of LinkedIn ads is shown as LinkedIn; the stored value is the key of the ledger, the filters and the run history and must not change.
describe('source label', () => {
  it('shows LinkedIn for jobspy and leaves every other name, and the stored value, alone', () => {
    expect(sourceLabel('jobspy')).toBe('LinkedIn')
    expect(sourceLabel('greenhouse')).toBe('greenhouse')
    expect(sourceLabel(undefined)).toBeUndefined()
    const jobs = [{ jobId: 'a', title: 'PM', provider: 'jobspy' }, { jobId: 'b', title: 'PM', provider: 'ashby' }]
    expect(getUniqueProviders(jobs)).toContain('jobspy')
    expect(filterJobs(jobs, { provider: ['jobspy'] }).map((j) => j.jobId)).toEqual(['a'])
  })

  it('a run event names the source by its display name', () => {
    expect(eventText({ type: 'source_start', source: 'jobspy' })).toBe('Reading LinkedIn')
    expect(eventText({ type: 'source_end', source: 'jobspy', status: 'ok', kept: 1, read: 2 })).toMatch(/^LinkedIn: /)
  })
})
