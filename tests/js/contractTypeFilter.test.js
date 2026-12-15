// The Contract type filter and its Job Details line (owner brief 2026-12-15): wording detected in the ad, never a finding that an ad accepts one form only.
import { describe, expect, it } from 'vitest'
import { CLEAR_ALL_FILTERS, activeFilterChips, filterJobs, moreFiltersCount, userFiltersDiffer } from '../../src/modules/jobs/jobFilters.js'
import { contractLine } from '../../src/modules/jobs/contractWording.js'
import { FILTER_TYPES, pickFilters } from '../../src/modules/jobs/listFilters.js'

const rows = ['contractor', 'employment', 'both', 'none', 'notext', undefined].map((contractWording, i) => ({ jobId: `r${i}`, contractWording }))
const ids = (contractType) => filterJobs(rows, { contractType }).map((r) => r.jobId)

describe('Contract type filter', () => {
  it('keeps the rows whose detected wording is the picked one; Not stated also holds an ad too short to read; an unscored row matches none', () => {
    expect(ids('')).toHaveLength(6)
    expect(ids('contractor')).toEqual(['r0'])
    expect(ids('employment')).toEqual(['r1'])
    expect(ids('both')).toEqual(['r2'])
    expect(ids('none')).toEqual(['r3', 'r4'])
  })

  it('is a known list filter, a tag that clears it, a Clear-all member and counted in More filters', () => {
    expect(FILTER_TYPES.contractType).toBe('string')
    expect(pickFilters({ contractType: 'both' })).toEqual({ contractType: 'both' })
    const chips = activeFilterChips({ contractType: 'contractor' })
    expect(chips).toHaveLength(1)
    expect(chips[0].label).toMatch(/wording detected/)
    expect(chips[0].patch).toEqual({ contractType: '' })
    expect(moreFiltersCount(chips)).toBe(1)
    expect(userFiltersDiffer({ contractType: 'both' })).toBe(true)
    expect(CLEAR_ALL_FILTERS.contractType).toBe('')
  })

  it('words the Job Details line as wording, never as exclusivity', () => {
    expect(contractLine({ contractWording: 'contractor' })).toMatch(/wording detected/)
    expect(contractLine({})).toBeNull()
    for (const state of ['contractor', 'employment', 'both', 'none', 'notext']) expect(contractLine({ contractWording: state })).not.toMatch(/\bonly\b/i)
  })
})
