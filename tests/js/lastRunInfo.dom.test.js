// @vitest-environment jsdom
// The Last run (i) of a schedule: a chip on hover and focus, a click that opens Activity with that run, and the Activity screen opening the run it was asked for.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ActivityScreen from '../../src/components/activity/ActivityScreen.jsx'
import LastRunInfo from '../../src/components/settings/LastRunInfo.jsx'
import { project } from '../../scripts/run-history.js'
import skipReasons from '../../src/data/scheduleSkipReasons.json'
import { OPEN_ACTIVITY_EVENT, openActivity, takePendingActivityRun } from '../../src/modules/appNavigation.js'
import { api, fakeFetch, record } from './setup/activityFixtures.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
const mount = async (element) => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(element) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
}
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  takePendingActivityRun()
  vi.restoreAllMocks()
})

const skipped = project({
  runId: 'sk1', trigger: 'scheduled', status: 'skipped', startedAt: '2026-12-16T06:00:00+00:00', finishedAt: '2026-12-16T06:00:01+00:00', sources: [], issues: [], steps: [], runType: 'full',
  schedule: { id: 'sch-1', name: 'Morning', scheduledAt: '2026-12-16T06:00:00+00:00', skipReason: 'manual_active' },
})
const runFetch = (run) => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, run, events: [], next: 0 }) }))
const last = { runId: 'sk1', scheduledAt: '2026-12-16T06:00:00.000Z', outcome: 'skipped', reason: 'manual_active', status: 'skipped' }
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

describe('the Last run (i)', () => {
  it('is a labelled button; the chip is closed until hover or keyboard focus, then shows status, time and the reason in words', async () => {
    const fetchFn = runFetch(skipped)
    await mount(createElement(LastRunInfo, { last, zone: 'Europe/Belgrade', fetchFn }))
    const button = container.querySelector('button')
    const chip = container.querySelector('[role="tooltip"]')
    expect(button.getAttribute('aria-label')).toBe('Last run details: open it in Activity')
    expect(button.getAttribute('aria-describedby')).toBe(chip.id)
    expect(chip.className).toContain('hidden')
    expect(fetchFn).not.toHaveBeenCalled() // nothing is read until the chip opens
    await act(async () => { button.focus() })
    await flush()
    expect(chip.className).toContain('block')
    expect(chip.textContent).toContain('Skipped')
    expect(chip.textContent).toContain('16 Dec 2026')
    expect(chip.textContent).toContain(skipReasons.manual_active)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    await act(async () => { button.blur() })
    expect(chip.className).toContain('hidden')
    await act(async () => { container.firstElementChild.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); container.firstElementChild.dispatchEvent(new MouseEvent('mouseenter')) })
    await act(async () => { button.focus() })
    expect(fetchFn).toHaveBeenCalledTimes(1) // read once, not on every open
  })
  it('a failure to read the run still says where to look', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('offline') })
    await mount(createElement(LastRunInfo, { last, zone: 'Europe/Belgrade', fetchFn }))
    await act(async () => { container.querySelector('button').focus() })
    await flush()
    expect(container.querySelector('[role="tooltip"]').textContent).toContain('Open Activity for it')
  })
  it('a click or tap asks for Activity with that run; there is nothing to show before a first run', async () => {
    const heard = vi.fn()
    window.addEventListener(OPEN_ACTIVITY_EVENT, heard)
    await mount(createElement(LastRunInfo, { last, zone: 'Europe/Belgrade', fetchFn: runFetch(skipped) }))
    await act(async () => { container.querySelector('button').click() })
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard.mock.calls[0][0].detail).toEqual({ runId: 'sk1' })
    expect(takePendingActivityRun()).toBe('sk1')
    expect(takePendingActivityRun()).toBeNull() // once
    window.removeEventListener(OPEN_ACTIVITY_EVENT, heard)
    await act(async () => root.unmount())
    await mount(createElement(LastRunInfo, { last: null, zone: 'Europe/Belgrade' }))
    expect(container.querySelector('button')).toBeNull()
  })
})

describe('Activity opens the run it was asked for', () => {
  it('that run is expanded and filters do not hide it; without a request nothing is expanded', async () => {
    const records = [record(5), record(4), record(3)]
    const wanted = project(records[2]).runId
    openActivity({ runId: wanted })
    await mount(createElement(ActivityScreen, { fetchFn: fakeFetch(api(records)) }))
    const open = [...container.querySelectorAll('[data-testid="run-row"]')].filter((row) => row.querySelector('[aria-expanded="true"]'))
    expect(open.map((row) => row.id)).toEqual([`run-${wanted}`])
    await act(async () => root.unmount())
    container.remove()
    await mount(createElement(ActivityScreen, { fetchFn: fakeFetch(api(records)) }))
    expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0)
  })
  it('a run id the history does not hold is ignored and nothing breaks', async () => {
    openActivity({ runId: 'not-there' })
    await mount(createElement(ActivityScreen, { fetchFn: fakeFetch(api([record(5)])) }))
    expect(container.querySelectorAll('[data-testid="run-row"]')).toHaveLength(1)
    expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0)
  })
})
