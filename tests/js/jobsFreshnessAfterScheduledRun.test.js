// Does the Jobs list show the result of a run that finished while no browser was open? (owner brief 2026-12-15, item 4.) The route is the real one over a temp data dir.
// Finding: opening the app builds a new list loader with nothing held and the server rebuilds its index when the scored file changed, so the list is current without any
// refresh. An already open page that is left alone does not learn of such a run; coming back to it after a while reads it again (`useRefreshOnReturn`).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SCORED, scoredRow, startListServer } from './setup/jobsListServer.js'
import { createServerListLoader } from '../../src/modules/jobs/serverList.js'
import { RETURN_AFTER_MS, shouldRefreshOnReturn } from '../../src/hooks/useRefreshOnReturn.js'

let server
beforeEach(async () => { server = await startListServer({ pageSize: 50 }) })
afterEach(() => server.close())

const request = () => ({ stored: [], mode: 'all', filters: {}, classes: [], recent: false, sort: null, today: Date.parse('2026-11-20T00:00:00Z') })
const open = async () => {
  const loader = createServerListLoader({ fetchFn: server.fetchFn }) // a page that was just opened: nothing held
  await loader.setRequest(request())
  return loader
}
const MORE = [...SCORED, scoredRow(40), scoredRow(41), scoredRow(42)] // what a scheduled run left in the scored file

describe('a run finished while no browser was open', () => {
  it('opening the app afterwards shows the new ads and scores with no refresh', async () => {
    const before = await open()
    const seen = before.getState().total
    server.writeScored(MORE) // the scheduled run ends; nobody is looking
    const reopened = await open() // the owner opens the app later
    expect(reopened.getState().total).toBe(seen + 3)
    expect(reopened.getState().rows.map((r) => r.jobId)).toEqual(expect.arrayContaining(['j40', 'j41', 'j42']))
  })
  it('an already open page keeps what it holds until it reads again, and then has the new list', async () => {
    const page = await open()
    const seen = page.getState().total
    server.writeScored(MORE)
    expect(page.getState().total).toBe(seen) // nothing told this page
    await page.refresh()
    expect(page.getState().total).toBe(seen + 3)
  })
})

describe('coming back to a tab that was in the background', () => {
  it('reads again after a minute or more away, not after a short look away', () => {
    expect(RETURN_AFTER_MS).toBe(60000)
    expect(shouldRefreshOnReturn(59999)).toBe(false)
    expect(shouldRefreshOnReturn(60000)).toBe(true)
    expect(shouldRefreshOnReturn(6 * 3600000)).toBe(true)
    expect(shouldRefreshOnReturn(NaN)).toBe(false) // never hidden while this page watched: nothing to catch up on
  })
})
