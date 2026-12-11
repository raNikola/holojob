// Active and History each remember their own filters (owner brief 2026-12-11): a switch restores the other tab's set, and Clear all touches the current tab's only.
import { describe, expect, it } from 'vitest'
import { MEMORY_KEY, readMemory, recall, remember, userFiltersOf, writeMemory } from '../../src/modules/jobs/filterMemory.js'
import { CLEAR_ALL_FILTERS } from '../../src/modules/jobs/jobFilters.js'
import { DEFAULT_FILTERS } from '../../src/modules/jobs/jobStorage.js'

const fakeStorage = () => {
  const data = new Map()
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) }
}

describe('filter memory', () => {
  it('a switch gives each tab back its own filters, and a tab never visited starts clean', () => {
    let memory = {}
    memory = remember(memory, 'active', { ...DEFAULT_FILTERS, searchText: ['product'], remoteOnly: true, fitView: 'all' })
    memory = remember(memory, 'all', { ...DEFAULT_FILTERS, company: ['Acme'] }, true)
    expect(recall(memory, 'active').filters).toMatchObject({ searchText: ['product'], remoteOnly: true, company: [] })
    expect(recall(memory, 'all')).toMatchObject({ filters: { company: ['Acme'], searchText: [] }, recent: true })
    expect(recall({}, 'all')).toEqual({ filters: userFiltersOf(DEFAULT_FILTERS), recent: false })
  })

  it('remembers user filters only: not the view (fitView), the list options or the sort', () => {
    const kept = remember({}, 'active', { ...DEFAULT_FILTERS, fitView: 'recommended', searchText: ['x'], sortBy: 'date' }).active.filters
    expect(Object.keys(kept).every((key) => key in CLEAR_ALL_FILTERS)).toBe(true)
    expect('fitView' in kept).toBe(false)
  })

  it('"seen recently" is History\'s alone', () => {
    expect(remember({}, 'active', DEFAULT_FILTERS, true).active.recent).toBe(false)
    expect(remember({}, 'all', DEFAULT_FILTERS, true).all.recent).toBe(true)
  })

  it('Clear all on one tab leaves the other tab\'s memory as it was', () => {
    let memory = remember(remember({}, 'active', { ...DEFAULT_FILTERS, searchText: ['a'] }), 'all', { ...DEFAULT_FILTERS, searchText: ['b'] })
    memory = remember(memory, 'active', { ...DEFAULT_FILTERS, ...CLEAR_ALL_FILTERS })
    expect(recall(memory, 'active').filters.searchText).toEqual([])
    expect(recall(memory, 'all').filters.searchText).toEqual(['b'])
  })

  it('survives a reload, and a damaged or blocked storage costs the memory only', () => {
    const storage = fakeStorage()
    writeMemory(remember({}, 'all', { ...DEFAULT_FILTERS, location: ['Nis'] }, true), storage)
    expect(readMemory(storage).all.filters.location).toEqual(['Nis'])
    storage.setItem(MEMORY_KEY, '{not json')
    expect(readMemory(storage)).toEqual({})
    expect(() => writeMemory({}, { setItem() { throw new Error('full') } })).not.toThrow()
  })
})
