import { beforeEach, describe, expect, it } from 'vitest'
import { getWatchlist, isWatched, refreshWatchlist, resetWatchlist } from '../../src/modules/watchlist/watchlistStore.js'

beforeEach(() => resetWatchlist())

const answer = (companies) => ({ ok: true, json: async () => ({ ok: true, companies }) })

describe('the watchlist store', () => {
  it('a list that mounts a star on every row asks the server once, not once per row', async () => {
    let calls = 0
    const fetchImpl = async () => { calls += 1; await new Promise((r) => setTimeout(r, 5)); return answer([{ key: 'acme', name: 'Acme' }]) }
    await Promise.all(Array.from({ length: 100 }, () => refreshWatchlist(fetchImpl)))
    expect(calls).toBe(1)
    expect(getWatchlist().status).toBe('ready')
    expect(isWatched('ACME Inc.')).toBe(true)
    await refreshWatchlist(fetchImpl)
    expect(calls).toBe(2) // a later refresh, after the first has finished, asks again
  })

  it('an unreachable server leaves an error state and no company is shown as watched', async () => {
    await refreshWatchlist(async () => { throw new Error('offline') })
    expect(getWatchlist().status).toBe('error')
    expect(isWatched('Acme')).toBe(false)
  })
})
