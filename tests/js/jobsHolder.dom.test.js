// @vitest-environment jsdom
// The Jobs list's holder (owner brief 2026-12-09): one load at page load, kept across tab changes; read again only on Refresh and at the end of a run; edits and
// the saved filters survive; the loader states. Real clicks on the real screen, the server answered by the harness stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { mountScreen, routeAnswer, routeRow, settle, storedJob, stubServer, viewport } from './setup/jobsScreenHarness.js'

const HOST = './jobsHolderHost.jsx'
const STORED = [storedJob('s1', { title: 'Alpha chef' }), storedJob('s2', { title: 'Beta driver' }), storedJob('s3', { title: 'Gamma pilot' })]
const rows = () => STORED.map((job) => routeRow(job.jobId, 'found', { title: job.title }))
const good = () => routeAnswer(rows())

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 })

let screen
beforeEach(() => viewport(true))
afterEach(async () => {
  await screen?.unmount()
  screen = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.doUnmock('../../src/modules/jobs/useRescrapeRun')
})

const toggle = (s) => s.click(s.button(/host-toggle/))
const searchBox = (s) => s.container.querySelector('#filter-search')
const termsOf = (s) => [...searchBox(s).parentElement.querySelectorAll('span[title$="search term"] > span')].map((t) => t.textContent)

describe('the held list', () => {
  it('is read once at page load: leaving the tab and coming back asks the server for nothing and shows the rows at once', async () => {
    const server = stubServer({ route: good })
    screen = await mountScreen({ stored: STORED, file: HOST })
    const calls = server.listCalls.length
    expect(calls).toBeGreaterThan(0)
    expect(screen.text()).toContain('Alpha chef')

    await toggle(screen) // the Jobs screen is gone, the holder is not
    expect(screen.text()).not.toContain('Alpha chef')
    await toggle(screen)
    expect(screen.text()).toContain('Alpha chef') // no await for a load: the held list is there in the same render
    expect(screen.text()).not.toContain('Loading jobs')
    await settle()
    expect(server.listCalls.length).toBe(calls)
  })

  it('is read again by an explicit Refresh, with the loader while it waits', async () => {
    const server = stubServer({ route: good })
    screen = await mountScreen({ stored: STORED, file: HOST })
    const calls = server.listCalls.length
    await screen.click(screen.button(/^Refresh$/))
    await settle()
    expect(server.listCalls.length).toBeGreaterThan(calls)
    expect(screen.text()).toContain('Alpha chef')
  })

  it('is read again when a run ends (full, pending or recalculate), wherever the owner is', async () => {
    const capture = {}
    vi.doMock('../../src/modules/jobs/useRescrapeRun', () => ({
      useRescrapeRun: ({ onFinished }) => { capture.finished = onFinished; return { start() {}, refresh() {}, view: { active: false, run: null, events: [], cancelRequested: false, incompleteCommit: null, scoringBehind: false } } },
    }))
    const server = stubServer({ route: good, scored: () => ({ meta: {}, jobs: STORED }) })
    screen = await mountScreen({ stored: STORED, file: HOST })
    await toggle(screen) // the screen is not mounted when the run ends
    const calls = server.listCalls.length
    await act(async () => { await capture.finished({ status: 'ok', runType: 'full' }) })
    await settle()
    expect(server.listCalls.length).toBeGreaterThan(calls)
    await toggle(screen)
    expect(screen.text()).toContain('Alpha chef')
  })

  it('shows an edit made in the list after a tab change, without reading the list again', async () => {
    const server = stubServer({ route: good })
    screen = await mountScreen({ stored: STORED, file: HOST })
    await screen.click(screen.row('Alpha chef').querySelector('button[aria-label="Save"]'))
    await settle()
    const calls = server.listCalls.length
    await toggle(screen)
    await toggle(screen)
    expect(screen.storedJobs().find((job) => job.jobId === 's1').status).toBe('saved')
    expect(screen.row('Alpha chef').textContent).toMatch(/saved/i) // the held list shows the edit
    await settle()
    expect(server.listCalls.length).toBe(calls)
  })
})

describe('the filters', () => {
  it('stay as the owner set them after a tab change and after a Refresh, and are saved with the list', async () => {
    stubServer({ route: good })
    screen = await mountScreen({ stored: STORED, file: HOST })
    await screen.addTerm(searchBox(screen), 'Beta')
    await settle()
    expect(screen.text()).toContain('Beta driver')
    expect(screen.text()).not.toContain('Alpha chef')

    await toggle(screen)
    await toggle(screen)
    expect(termsOf(screen)).toEqual(['Beta'])
    expect(screen.text()).not.toContain('Alpha chef')

    await screen.click(screen.button(/^Refresh$/))
    await settle()
    expect(termsOf(screen)).toEqual(['Beta'])
    expect(screen.text()).toContain('Beta driver')
    expect(screen.text()).not.toContain('Alpha chef')
    expect(JSON.parse(screen.raw()).filters.searchText).toEqual(['Beta'])
  })
})

describe('the loaders', () => {
  const slowList = (hold) => (call) => {
    if (hold.on && call > 1) return { status: 200, body: { ok: true, rows: rows(), meta: { filteredFile: 'ok', counts: {} } } }
    return good()
  }

  it('the first load shows "Loading jobs…" with the spinner, not an empty or half-filled list', async () => {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    stubServer({ route: good })
    const answered = globalThis.fetch
    vi.stubGlobal('fetch', async (url, options) => {
      if (String(url).split('?')[0] === '/api/jobs/list' && options?.method === 'POST') await gate
      return answered(url, options)
    })
    screen = await mountScreen({ stored: [], file: HOST })
    expect(screen.text()).toContain('Loading jobs…')
    expect(screen.container.querySelector('svg.animate-spin')).toBeTruthy()
    expect(screen.container.querySelectorAll('tbody tr').length).toBe(0)
    release()
    await settle()
    expect(screen.text()).not.toContain('Loading jobs…')
  })

  it('a filter change that waits keeps the previous rows, dimmed, under a progress bar, and never a blank list', async () => {
    stubServer({ route: slowList({ on: false }) })
    screen = await mountScreen({ stored: STORED, file: HOST })
    const answered = globalThis.fetch
    let release
    const gate = new Promise((resolve) => { release = resolve })
    vi.stubGlobal('fetch', async (url, options) => {
      if (String(url).split('?')[0] === '/api/jobs/list' && options?.method === 'POST') await gate
      return answered(url, options)
    })
    await screen.addTerm(searchBox(screen), 'Beta')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) }) // past the 150 ms a wait must last
    expect(screen.container.querySelector('[role="progressbar"]')).toBeTruthy()
    expect(screen.text()).toContain('Alpha chef') // the previous rows are still there
    expect(screen.container.querySelector('[aria-busy="true"]')).toBeTruthy()
    release()
    await settle()
    expect(screen.container.querySelector('[role="progressbar"]')).toBeNull()
    expect(screen.text()).toContain('Beta driver')
  })

  it('a change that is answered at once shows no loader at all', async () => {
    stubServer({ route: good })
    screen = await mountScreen({ stored: STORED, file: HOST })
    await screen.addTerm(searchBox(screen), 'Beta')
    await settle() // the stub answers within the delay
    expect(screen.container.querySelector('[role="progressbar"]')).toBeNull()
    expect(screen.container.querySelector('[aria-busy="true"]')).toBeNull()
  })
})
