// What the browser sends when a run starts (owner brief 2026-12-09): Process pending jobs says its mode and sends no search or source choice; Run full pipeline sends
// the one-off choice of sources (the unticked ones) and nothing else about them.
import { describe, expect, it, vi } from 'vitest'
import { startRescrapeRun } from '../../src/modules/jobs/rescrapeRun.js'

function post(request) {
  const fetchFn = vi.fn(async () => ({ ok: true, status: 202, json: async () => ({ runId: 'r1' }) }))
  return startRescrapeRun(request, { fetchFn, sync: async () => {} }).then(() => ({ url: fetchFn.mock.calls[0][0], body: JSON.parse(fetchFn.mock.calls[0][1].body) }))
}

describe('starting a run from the browser', () => {
  it('Process pending jobs posts its mode and no providers, country or source choice', async () => {
    const { url, body } = await post({ mode: 'pending', intelligence: { a: 1 }, profile: { b: 2 }, providers: 'serbia', country: 'RS', excludeProviders: ['jobspy'] })
    expect(url).toBe('/api/rescrape')
    expect(body).toEqual({ mode: 'pending', intelligence: { a: 1 }, profile: { b: 2 } })
  })

  it('Run full pipeline posts the providers and country, and the unticked sources only when there are some', async () => {
    const full = { mode: 'full', providers: 'serbia', country: 'RS', intelligence: {}, profile: {} }
    expect((await post({ ...full, excludeProviders: ['jobspy', 'infostud'] })).body).toMatchObject({ providers: 'serbia', country: 'RS', excludeProviders: ['jobspy', 'infostud'] })
    const none = (await post({ ...full, excludeProviders: [] })).body
    expect(none).not.toHaveProperty('excludeProviders')
    expect(none).not.toHaveProperty('mode') // the server's default is the full run
  })

  it('reports the server\'s reason when a run does not start', async () => {
    const fetchFn = async () => ({ ok: false, status: 409, json: async () => ({ message: 'A run is already going.' }) })
    await expect(startRescrapeRun({ mode: 'pending' }, { fetchFn, sync: async () => {} })).rejects.toThrow('A run is already going.')
  })
})
