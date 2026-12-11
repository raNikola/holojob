// @vitest-environment jsdom
// Active and History each keep their OWN filters, through the real Jobs screen, its real tab switch and the real filter controls (owner report 2026-12-11).
// The harness no longer starts both tabs from equal filters: the first switch is where inheriting shows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountScreen, routeAnswer, routeRow, settle, storedJob, stubServer, viewport } from './setup/jobsScreenHarness.js'

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 })

let screen
beforeEach(() => viewport(true))
afterEach(async () => {
  await screen?.unmount()
  screen = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const ROUTE = [routeRow('r1'), routeRow('r2', 'found', { isRemote: false, location: 'Berlin' }), routeRow('r3', 'closed', { closedAt: '2026-11-01T00:00:00Z' })]
const STORED = [storedJob('r1'), storedJob('r2', { isRemote: false, location: 'Berlin' }), storedJob('r3')]
const tab = (name) => screen.button(new RegExp(`^${name}$`))
const remoteBox = () => screen.box(/Remote only/)
const searchInput = () => screen.container.querySelector('input[aria-label="Search"], input[placeholder*="Search" i]')

async function mount() {
  stubServer({ route: () => routeAnswer(ROUTE) })
  // a plain first visit: nothing remembered, both tabs on the defaults
  screen = await mountScreen({ stored: STORED, filters: { showNotOnBoard: false } })
}

const term = (text) => screen.container.textContent.includes(text)
const addSearch = (text) => screen.addTerm(screen.container.querySelector('#filter-search'), text)

describe('per-tab filters on the real screen', () => {
  it('Remote only and a Search term set in Active are not in History; History keeps its own; Clear all resets only the tab it is pressed in', async () => {
    await mount()
    await screen.click(remoteBox())
    await addSearch('quokka')
    expect(remoteBox().checked).toBe(true)

    await screen.click(tab('History'))
    await settle()
    expect(remoteBox().checked).toBe(false) // History shows its own defaults, not Active's (not even on the first switch)
    expect(term('quokka')).toBe(false)

    await screen.click(screen.box(/Hide jobs that need a visa/))
    await addSearch('wombat')
    expect(screen.box(/Hide jobs that need a visa/).checked).toBe(true)

    await screen.click(tab('Active'))
    await settle()
    expect(remoteBox().checked).toBe(true)
    expect(term('quokka')).toBe(true)
    expect(term('wombat')).toBe(false)
    expect(screen.box(/Hide jobs that need a visa/).checked).toBe(false)

    await screen.click(screen.button(/^Clear all$/)) // Active only
    expect(remoteBox().checked).toBe(false)
    await screen.click(tab('History'))
    await settle()
    expect(screen.box(/Hide jobs that need a visa/).checked).toBe(true)
    expect(term('wombat')).toBe(true)
  })

  it('every filter set in Active (Search, Location, Source, Status, Remote only, More filters, salary) stays out of a History never visited', async () => {
    stubServer({ route: () => routeAnswer(ROUTE) })
    const ACTIVE = { searchText: ['quokka'], location: ['Berlin'], site: ['linkedin'], provider: ['jobspy'], company: ['Acme'], status: 'saved', remoteOnly: true, hideNeedsVisa: true, hideNoLongerListed: true, showNotOnBoard: true, salaryMode: 'set', salaryFrom: '3000', salaryTo: '6000', salaryIncludeUnknown: false }
    screen = await mountScreen({ stored: STORED, filters: ACTIVE })
    await screen.click(tab('History'))
    await settle()
    const raw = JSON.parse(screen.raw()).filters
    for (const [key, value] of Object.entries(ACTIVE)) expect({ key, value: raw[key] }).not.toEqual({ key, value })
    expect(raw.salaryFrom ?? '').toBe('')
    expect(raw.salaryTo ?? '').toBe('')
  })

  it('a Search term typed and not yet added (no Enter) does not follow the owner to the other tab', async () => {
    await mount()
    await screen.type(screen.container.querySelector('#filter-search'), 'draftword')
    await screen.click(tab('History'))
    await settle()
    expect(screen.container.querySelector('#filter-search').value).toBe('')
  })

  it('a new browser session (nothing remembered) opens Active without the filters History last had', async () => {
    await mount()
    await screen.click(tab('History'))
    await settle()
    await screen.click(remoteBox()) // History's own filter, the last live set when the session ends
    await addSearch('wombat')
    await screen.unmount()
    sessionStorage.clear() // the browser was closed: only the saved list (localStorage) is left
    screen = await mountScreen({ keepStorage: true })
    await settle()
    expect(remoteBox().checked).toBe(false)
    expect(term('wombat')).toBe(false)
    await screen.click(tab('History')) // and History still has them
    await settle()
    expect(remoteBox().checked).toBe(true)
    expect(term('wombat')).toBe(true)
  })
})
