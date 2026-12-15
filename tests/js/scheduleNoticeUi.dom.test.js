// @vitest-environment jsdom
// The in-app notice for problem scheduled runs: one line at the top, a badge on the Jobs entry and on the Activity tab, cleared by opening Activity; nothing kept in the browser.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ActivityScreen from '../../src/components/activity/ActivityScreen.jsx'
import ScheduleNotice from '../../src/components/layout/ScheduleNotice.jsx'
import Sidebar from '../../src/components/layout/Sidebar.jsx'
import Tabs from '../../src/components/ui/Tabs.jsx'
import { OPEN_ACTIVITY_EVENT } from '../../src/modules/appNavigation.js'
import { getNotice, markNoticeSeen, noticeText, refreshNotice, resetNoticeForTests } from '../../src/modules/schedule/noticeClient.js'
import { api, fakeFetch, record } from './setup/activityFixtures.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
let server // what the stub server says, and what it was asked
const answer = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })
function stubServer(counts = { count: 3, failed: 1, partial: 1, skipped: 1 }) {
  server = { counts, asked: [] }
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    server.asked.push(`${init?.method ?? 'GET'} ${url}`)
    if (url === '/api/schedules/notice/seen') { server.counts = { count: 0, failed: 0, partial: 0, skipped: 0 }; return answer({ ok: true }) }
    if (url === '/api/schedules/notice') return answer({ ok: true, ...server.counts })
    return answer({}, 404)
  }))
}
const mount = async (element) => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(element) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
}
beforeEach(() => { resetNoticeForTests(); localStorage.clear(); sessionStorage.clear() })
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the notice text', () => {
  it('says how many scheduled runs need a look, by status, and nothing else', () => {
    expect(noticeText({ count: 0, failed: 0, partial: 0, skipped: 0 })).toBe('')
    expect(noticeText({ count: 1, failed: 0, partial: 0, skipped: 1 })).toBe('1 scheduled run needs a look (1 skipped)')
    expect(noticeText({ count: 3, failed: 1, partial: 1, skipped: 1 })).toBe('3 scheduled runs need a look (1 failed, 1 partial, 1 skipped)')
  })
})

describe('the line at the top of the app', () => {
  it('shows nothing with no problem run; with some it shows the count and a link that opens Activity', async () => {
    stubServer({ count: 0, failed: 0, partial: 0, skipped: 0 })
    await mount(createElement(ScheduleNotice))
    expect(container.querySelector('[data-testid="schedule-notice"]')).toBeNull()
    await act(async () => root.unmount())
    container.remove()
    resetNoticeForTests()
    stubServer()
    const heard = vi.fn()
    window.addEventListener(OPEN_ACTIVITY_EVENT, heard)
    await mount(createElement(ScheduleNotice))
    const line = container.querySelector('[data-testid="schedule-notice"]')
    expect(line.textContent).toContain('3 scheduled runs need a look (1 failed, 1 partial, 1 skipped).')
    expect(line.getAttribute('role')).toBe('status')
    await act(async () => { [...line.querySelectorAll('button')].find((b) => b.textContent === 'Open Activity').click() })
    expect(heard).toHaveBeenCalledTimes(1)
    window.removeEventListener(OPEN_ACTIVITY_EVENT, heard)
  })
  it('asks the server when the app opens and when the tab comes back to the front, and keeps nothing in the browser', async () => {
    stubServer({ count: 1, failed: 1, partial: 0, skipped: 0 })
    await mount(createElement(ScheduleNotice))
    expect(server.asked).toEqual(['GET /api/schedules/notice'])
    server.counts = { count: 2, failed: 1, partial: 0, skipped: 1 }
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(server.asked).toHaveLength(2)
    expect(container.textContent).toContain('2 scheduled runs')
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
  it('a server that cannot be reached leaves the notice as it was', async () => {
    stubServer()
    await refreshNotice()
    expect(getNotice().count).toBe(3)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await refreshNotice()
    expect(getNotice().count).toBe(3)
  })
})

describe('the badges', () => {
  it('the Jobs entry and the Activity tab carry the count, nothing else does', async () => {
    stubServer()
    await refreshNotice()
    await mount(createElement('div', null, createElement(Sidebar, { activeView: 'dashboard', onNavigate: () => {}, onOpenMore: () => {} }), createElement(Tabs, { tabs: [{ id: 'jobs', label: 'Jobs' }, { id: 'activity', label: 'Activity', badge: getNotice().count }], active: 'jobs', onChange: () => {} })))
    const badges = [...container.querySelectorAll('[data-testid="nav-badge"]')]
    expect(badges.length).toBeGreaterThan(0) // the sidebar and the phone bar both list Jobs
    expect(badges.every((b) => b.textContent === '3' && b.closest('button').getAttribute('aria-label') === 'Jobs, 3 scheduled runs need a look')).toBe(true)
    expect(container.querySelectorAll('button[aria-label$="need a look"]')).toHaveLength(badges.length) // only the Jobs entry
    const tab = container.querySelector('[data-testid="tab-badge"]')
    expect(tab.textContent).toBe('3')
    expect(tab.closest('button').textContent).toContain('Activity')
    expect(container.querySelectorAll('[data-testid="tab-badge"]')).toHaveLength(1)
  })
  it('no badge at zero', async () => {
    stubServer({ count: 0, failed: 0, partial: 0, skipped: 0 })
    await mount(createElement('div', null, createElement(Sidebar, { activeView: 'dashboard', onNavigate: () => {}, onOpenMore: () => {} }), createElement(Tabs, { tabs: [{ id: 'activity', label: 'Activity', badge: 0 }], active: 'activity', onChange: () => {} })))
    expect(container.querySelector('[data-testid="nav-badge"]')).toBeNull()
    expect(container.querySelector('[data-testid="tab-badge"]')).toBeNull()
  })
})

describe('opening Activity clears it', () => {
  it('the screen tells the server (a POST), the badge goes at once, and the next look finds zero', async () => {
    stubServer()
    await refreshNotice()
    expect(getNotice().count).toBe(3)
    await mount(createElement(ActivityScreen, { fetchFn: fakeFetch(api([record(5)])) }))
    expect(server.asked).toContain('POST /api/schedules/notice/seen')
    expect(getNotice().count).toBe(0)
    await refreshNotice()
    expect(getNotice().count).toBe(0) // the server's marker moved, not a browser flag
  })
  it('markNoticeSeen clears first and still works when the server cannot be reached', async () => {
    stubServer()
    await refreshNotice()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await markNoticeSeen()
    expect(getNotice().count).toBe(0)
  })
})
