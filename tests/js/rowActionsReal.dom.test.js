// @vitest-environment jsdom
// The row icons (Save, Keep, Dismiss) on the REAL path (owner report 2026-12-11: they did not react). The real Jobs screen in jsdom, its fetches answered by the real list
// route and the real job-state store over a temp data dir: no stub list and no patched harness. The earlier tests passed because their stub list answered at once and
// re-read itself on every write, so a screen that waits for the whole round trip looked fine; here the server's answer is held, and the icon must already have switched.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startListServer, scoredRow, routeRow as listRouteRow } from './setup/jobsListServer.js'
import { mountScreen, settle, stubServer, until, viewport } from './setup/jobsScreenHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 })

const TARGET = 3
const IDS = ['a', 'b', 'c', 'd', 'e', 'f']
// job-ops scores 90 down to 65: the window of Recommended is a, b, c; d, e, f are open and outside it.
const ROWS = IDS.map((id, i) => scoredRow(i, { jobId: id, title: `Product Manager ${id}`, jobopsScore: 90 - i * 5, jobUrl: `https://x.example/${id}`, matchScore: 70, isRemote: true, location: 'Remote' }))
const ledger = (jobId) => ({ jobId, job: { ...ROWS.find((r) => r.jobId === jobId), status: 'new' }, firstSeen: '2026-11-01T00:00:00Z', lastSeen: '2026-11-19T00:00:00Z', closedAt: null, absentSince: null, absentRuns: 0 })

let server
let screen
let gate // while set, the write of a job state waits for it
let failWrites // true: the server refuses a job-state write
let listHeld = null // while set, every read of the list waits until the test lets it go, one at a time (the list route is slow after a write on the real data)
beforeEach(async () => {
  viewport(true)
  gate = null
  listHeld = null
  failWrites = false
  server = await startListServer({ scored: ROWS, routeRows: ROWS.map((r) => listRouteRow(r)), pageSize: 50, withApplications: true, withJobState: true, settings: { minFitScore: 50, matchTarget: TARGET } })
  const realFetch = globalThis.fetch
  // Node 26's fetch refuses the jsdom AbortSignal the screen passes ("Expected signal to be an instance of AbortSignal"; Node 22 accepted it).
  // The request goes without it, and an abort of the jsdom signal still rejects the call with an AbortError, as the screen expects.
  const nodeFetch = (target, { signal, ...rest } = {}) => {
    const call = realFetch(target, rest)
    if (!signal) return call
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'))
      if (signal.aborted) return abort()
      signal.addEventListener('abort', abort, { once: true })
      call.then(resolve, reject)
    })
  }
  stubServer({ ledger }) // health, the Active period and the ledger; every other /api/jobs and /api/applications call goes to the real server
  const stub = globalThis.fetch
  vi.stubGlobal('fetch', async (url, options = {}) => {
    const target = String(url)
    if (/^\/api\/jobs\/history\//.test(target)) return stub(url, options)
    if (/^\/api\/(jobs|applications)/.test(target)) {
      if (target === '/api/jobs/state' && options.method === 'POST') {
        if (gate) await gate
        if (failWrites) return { ok: false, status: 500, json: async () => ({ error: 'disk full' }) }
      }
      if (target === '/api/jobs/list' && options.method === 'POST' && listHeld) await new Promise((resolve) => listHeld.push(resolve))
      return nodeFetch(`${server.base}${url}`, options)
    }
    return stub(url, options)
  })
})
afterEach(async () => {
  await screen?.unmount()
  screen = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await server.close()
})

const rowOf = (id) => screen.row(`Product Manager ${id}`)
const has = (id, label) => Boolean(rowOf(id)?.querySelector(`button[aria-label="${label}"]`))
const click = async (id, label) => { await until(() => has(id, label), { what: () => `the ${label} button of ${id}; the screen shows ${shown()}, pressed: ${[...screen.container.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent).join('|')}, and: ${screen.text().replace(/Type a word and press Enter.*?(?=Product Manager)/s, "").slice(0, 900)}` }); return screen.click(rowOf(id).querySelector(`button[aria-label="${label}"]`)) }
const shown = () => IDS.filter((id) => rowOf(id))
const showing = () => Number(/Showing (\d+)/.exec(screen.text())?.[1])
const stateOnDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(server.root, 'data/jobs/job-state.json'), 'utf-8')).jobs } catch { return {} } }
const entryOf = (id) => stateOnDisk()[`url:https://x.example/${id}`]
const hold = () => { let release; gate = new Promise((resolve) => { release = resolve }); return () => { gate = null; release() } }
const holdLists = () => { listHeld = []; return { reads: () => listHeld.length, letGo: (index) => listHeld[index]?.(), stop: () => { const rest = listHeld; listHeld = null; rest.forEach((go) => go()) } } }
// A tab is open when it says so (aria-pressed). A click that comes before the screen has taken its first answer can be lost to it, so the click is made until
// the tab says it is open (a click on an open tab changes nothing). `whileOut`: a test that holds the list's read; the tabs then take the click but cannot say they
// are open, so one click is all there is to do.
const open = async (tab, { whileOut = false } = {}) => {
  const button = () => screen.button(tab)
  const pressed = () => button()?.getAttribute('aria-pressed') === 'true'
  if (whileOut) await screen.click(button())
  else await until(async () => { if (pressed()) return true; if (button()) await screen.click(button()); return pressed() }, { what: () => `the ${tab} tab to open; the screen shows: ${screen.text().slice(0, 300)}` })
  await settle()
}
/** The same screen again, as after a page reload: the browser's store is kept, every module is new; it opens on Recommended. */
const reload = async () => { await screen.unmount(); screen = await mountScreen({ keepStorage: true }); await settle(); await open(/^Recommended/) }
const toastCount = (text) => (screen.text().split(text).length - 1)

describe('row icons through the real route (Recommended view)', () => {
  it('starts as the window of N ads', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await settle() // the first module load of a run is slow
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(showing()).toBe(TARGET)
  })

  it('Save: the icon switches at once, before the server has answered; stays after a reload; the ad is in Recommended outside the window (N + 1)', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/) // an ad outside the window is reached here
    expect(has('e', 'Save')).toBe(true)
    const release = hold()
    await click('e', 'Save')
    expect(has('e', 'Save')).toBe(false) // switched while the write is still in flight
    expect(rowOf('e').textContent).toMatch(/saved/i)
    expect(entryOf('e')).toBeUndefined() // nothing on the server yet: this was the screen alone
    release()
    await settle(); await settle()
    expect(entryOf('e')).toMatchObject({ status: 'saved' })
    expect(has('e', 'Save')).toBe(false)

    await reload()
    expect(shown()).toEqual(['a', 'b', 'c', 'e']) // outside the window, on top of it
    expect(showing()).toBe(TARGET + 1)
    expect(rowOf('e').textContent).toMatch(/saved/i)
  })

  it('Save on an ad in the window takes no place: the window refills, N + 1', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await click('a', 'Save')
    await settle(); await settle()
    expect(shown()).toEqual(['a', 'b', 'c', 'd'])
    expect(showing()).toBe(TARGET + 1)
  })

  // Dismiss (Rejected) takes the ad out of Recommended (owner decision 2026-12-14): it leaves at once, the counters follow, the next ranked ad fills the window when the
  // list is read again, and the ad stays in All active. Real screen, real list route, real job-state store; the server's answer and the list read are held.
  const badge = () => /Recommended \((\d+)\)/.exec(screen.text())?.[1]

  it('Dismiss in the window: the icon switches at once, the row, the counter and the badge go before any server answer; the window refills to N and stays after a reload', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    expect(badge()).toBe(String(TARGET))
    const release = hold()
    const lists = holdLists()
    await click('b', 'Reject')
    expect(shown()).toEqual(['a', 'c']) // gone at once, nothing has come back from the server
    expect(showing()).toBe(TARGET - 1)
    expect(badge()).toBe(String(TARGET - 1))
    expect(entryOf('b')).toBeUndefined()
    release()
    await settle(); await settle()
    expect(entryOf('b')).toMatchObject({ status: 'rejected' })
    expect(shown()).toEqual(['a', 'c']) // the list read that follows is still out: no ad has come back, none is added yet
    lists.stop()
    await settle(); await settle()
    expect(shown()).toEqual(['a', 'c', 'd']) // refilled by the next ranked ad, b did not flicker back
    expect(showing()).toBe(TARGET)
    expect(badge()).toBe(String(TARGET))
    await reload()
    expect(shown()).toEqual(['a', 'c', 'd'])
    expect(showing()).toBe(TARGET)
    await open(/^All active/)
    expect(rowOf('b').textContent).toMatch(/rejected/i) // it stays in All active
  })

  it('Dismiss outside the window changes nothing in Recommended; the ad stays in All active as Rejected', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/)
    await click('e', 'Reject')
    await settle(); await settle()
    expect(entryOf('e')).toMatchObject({ status: 'rejected' })
    expect(rowOf('e').textContent).toMatch(/rejected/i)
    await open(/^Recommended/)
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(showing()).toBe(TARGET)
    expect(badge()).toBe(String(TARGET))
  })

  it('undoing a Dismiss puts the ad back by its rank, and the window is N again', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await click('b', 'Reject')
    await settle(); await settle()
    expect(shown()).toEqual(['a', 'c', 'd'])
    await open(/^All active/)
    await click('b', 'Mark as new')
    await settle(); await settle()
    await open(/^Recommended/)
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(showing()).toBe(TARGET)
    expect(badge()).toBe(String(TARGET))
  })

  it('a Saved ad that is Dismissed leaves Recommended (one status: it is no longer Saved), and the window is N again', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/)
    await click('e', 'Save')
    await settle(); await settle()
    await open(/^Recommended/)
    expect(shown()).toEqual(['a', 'b', 'c', 'e'])
    await click('e', 'Reject')
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(badge()).toBe(String(TARGET))
    await settle(); await settle()
    await reload()
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(showing()).toBe(TARGET)
  })

  it('a kept ad that is Dismissed leaves Recommended too (the Dismiss is the later, explicit action); Keep still stands on the server', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/)
    await click('e', 'Keep this ad')
    await settle(); await settle()
    await open(/^Recommended/)
    expect(shown()).toEqual(['a', 'b', 'c', 'e'])
    await click('e', 'Reject')
    await settle(); await settle()
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(entryOf('e')).toMatchObject({ status: 'rejected', keep: true })
    await reload()
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(badge()).toBe(String(TARGET))
  })

  it('un-saving takes the ad out of Recommended again', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/)
    await click('f', 'Save')
    await settle(); await settle()
    await open(/^Recommended/)
    expect(shown()).toContain('f')
    await click('f', 'Mark as new')
    await settle(); await settle()
    await reload()
    expect(shown()).toEqual(['a', 'b', 'c'])
    expect(showing()).toBe(TARGET)
  })

  it('Keep: the icon switches at once; the server holds the flag; the ad is in Recommended outside the window (N + 1) after a reload', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/)
    expect(has('e', 'Keep this ad')).toBe(true)
    const release = hold()
    await click('e', 'Keep this ad')
    await settle() // the ledger read is done; the server's write is still held
    expect(has('e', 'Keep this ad')).toBe(false)
    expect(entryOf('e')).toBeUndefined()
    release()
    await settle(); await settle()
    expect(entryOf('e')).toMatchObject({ keep: true })
    expect(has('e', 'Keep this ad')).toBe(false) // still switched once the write is done, before any reload
    await reload()
    expect(shown()).toEqual(['a', 'b', 'c', 'e'])
    expect(showing()).toBe(TARGET + 1)
  })

  it('a refused write rolls the Save icon back and shows one toast', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    failWrites = true
    await click('a', 'Save')
    await settle(); await settle()
    expect(has('a', 'Save')).toBe(true) // back as it was
    expect(rowOf('a').textContent).not.toMatch(/saved/i)
    expect(entryOf('a')).toBeUndefined()
    expect(toastCount('The status was not saved: disk full')).toBe(1)
  })

  it('a refused write rolls the Keep icon back, stores nothing in the browser and shows one toast', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    await open(/^All active/)
    failWrites = true
    await click('e', 'Keep this ad')
    await settle(); await settle()
    expect(has('e', 'Keep this ad')).toBe(true)
    expect(screen.storedJobs().filter((job) => job.jobId === 'e')).toEqual([])
    expect(toastCount('The ad was not kept: disk full')).toBe(1)
  })

  it('a Save on a row the browser also stores: the icon switches at once, the server holds it, it stays after a reload', async () => {
    screen = await mountScreen({ stored: [{ ...ROWS[3], jobId: 'd', status: 'new' }] })
    await open(/^All active/)
    const release = hold()
    await click('d', 'Save')
    expect(has('d', 'Save')).toBe(false)
    expect(rowOf('d').textContent).toMatch(/saved/i)
    release()
    await settle(); await settle()
    expect(entryOf('d')).toMatchObject({ status: 'saved' })
    await reload()
    await open(/^All active/)
    expect(rowOf('d').textContent).toMatch(/saved/i)
  })

  it('the change stays on the row while the list is made again, also when the owner changes the view meanwhile and the replaced read ends first', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    const lists = holdLists()
    await click('a', 'Save')
    expect(has('a', 'Save')).toBe(false)
    await open(/^All active/, { whileOut: true }) // a new query while the read after the write is still out: that read is replaced
    expect(lists.reads()).toBeGreaterThanOrEqual(2)
    lists.letGo(1) // the two reads end one after the other: at neither point may the row fall back to the old list
    await settle()
    expect(has('a', 'Save')).toBe(false)
    lists.letGo(0)
    await settle()
    expect(rowOf('a')?.textContent).toMatch(/saved/i)
    expect(has('a', 'Save')).toBe(false)
    lists.stop()
    await settle(); await settle()
    expect(has('a', 'Save')).toBe(false)
    expect(rowOf('a').textContent).toMatch(/saved/i)
  })

  it('a Save, Keep or Dismiss does not make the server read all ads again (that read takes seconds on the real data), and a change of the ad files does', async () => {
    screen = await mountScreen({ stored: [] }); await settle()
    const reads = () => server.spawnCalls.length
    const before = reads()
    await click('a', 'Save')
    await settle(); await settle()
    expect(entryOf('a')).toMatchObject({ status: 'saved' })
    expect(reads()).toBe(before)
    server.writeScored(ROWS.slice(0, 5)) // an ad file changes: now it is read again
    await open(/^All active/)
    expect(reads()).toBeGreaterThan(before)
  })
})
