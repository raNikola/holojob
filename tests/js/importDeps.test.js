import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// importDeps imports the real API clients; none of them runs at import time.
const { clearIntelligenceStale, isIntelligenceStale, isSyncPending, realImportDeps, snapshotStore } = await import('../../src/modules/profile/importDeps.js')

const items = new Map()
let setItem
beforeEach(() => {
  items.clear()
  setItem = vi.fn((k, v) => { items.set(k, v) })
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem, removeItem: (k) => { items.delete(k) } })
})
afterEach(() => vi.unstubAllGlobals())

describe('browser storage holds flags only', () => {
  it('the Undo snapshot never touches browser storage and is a deep copy', () => {
    const profile = { basicProfile: { fullName: 'A' }, list: [1] }
    snapshotStore.saveBefore(profile)
    profile.list.push(2)
    snapshotStore.saveAfter({ x: 1 })
    expect(setItem).not.toHaveBeenCalled()
    expect(snapshotStore.load()).toEqual({ before: { basicProfile: { fullName: 'A' }, list: [1] }, after: { x: 1 } })
    snapshotStore.clear()
    expect(snapshotStore.load()).toBeNull()
  })

  it('the two flags are the server\'s: nothing about them is written to browser storage', () => {
    const deps = realImportDeps()
    deps.setSyncPending(true)
    deps.markIntelligenceStale()
    clearIntelligenceStale()
    expect(isSyncPending()).toBe(false)
    expect(isIntelligenceStale()).toBe(false) // with no server document there is nothing to be stale
    expect(setItem).not.toHaveBeenCalled()
    expect(items.size).toBe(0)
  })

  it('a storage that throws never breaks the import', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } })
    const deps = realImportDeps()
    expect(() => { deps.setSyncPending(true); deps.markIntelligenceStale(); clearIntelligenceStale() }).not.toThrow()
  })
})
