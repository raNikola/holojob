// @vitest-environment jsdom
// Settings > Scheduled runs: the table, the form, the draft with one Save, the warnings and the cost line. The server is a stub; nothing is saved anywhere.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScheduledRunsPanel from '../../src/components/settings/ScheduledRunsPanel.jsx'
import { ToastProvider } from '../../src/context/ToastContext.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NOW = '2026-12-15T10:00:00.000Z'
const cfg = (over = {}) => ({ id: 'a', name: 'Morning', enabled: true, startDate: '2026-12-01', time: '07:00', zone: 'Europe/Belgrade', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true, ...over })
const COSTS = { full: { runs: 5, averageUsd: 0.4 }, pending: { runs: 1, averageUsd: 0.1 } }

let root
let container
let puts
let serverState

function stubServer({ schedules = [cfg()], state = {}, costHistory = COSTS, monthly = 50 } = {}) {
  puts = []
  serverState = { schedules, state, costHistory }
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const body = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })
    if (url === '/api/ai/usage') return body({ settings: { monthlyLimit: monthly } })
    if (init?.method === 'PUT') {
      const sent = JSON.parse(init.body)
      puts.push(sent)
      serverState.schedules = sent.schedules.map((s, i) => ({ ...s, id: s.id || `new${i}` }))
      return body({ ok: true, schedules: serverState.schedules, overlaps: [] })
    }
    return body({ ...serverState, now: NOW })
  }))
}

async function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(ToastProvider, null, createElement(ScheduledRunsPanel))) })
  await act(async () => {}) // the two reads settle
}
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
const change = async (el, value) => {
  await act(async () => {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
const button = (text) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === text)

beforeEach(() => vi.useRealTimers())
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})

describe('the table', () => {
  it('lists each schedule with its recurrence, last run and status, next run and state, and Edit and Remove schedule', async () => {
    stubServer({ state: { a: { evaluated: 2, seriesKey: 'x', lastAt: '2026-12-15T06:00:00.000Z', next: '2026-12-16T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'started', runId: 'r1', status: 'partial' } } } })
    await mount()
    const row = container.querySelector('[data-testid="schedule-row"]')
    expect(row.textContent).toContain('Morning')
    expect(row.textContent).toContain('Every day at 07:00 (Europe/Belgrade)')
    expect(row.textContent).toContain('Partial')
    expect(row.textContent).toContain('Enabled')
    expect(button('Edit')).toBeTruthy()
    expect(button('Remove schedule')).toBeTruthy()
    expect(row.textContent).toMatch(/16 Dec 2026/) // the next run, in the schedule's own zone
  })
  it('names a skipped occurrence and points to Activity for the reason, and shows Paused', async () => {
    stubServer({ schedules: [cfg({ enabled: false })], state: { a: { evaluated: 1, lastAt: '2026-12-15T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'skipped', reason: 'manual_active', runId: 'sk', status: 'skipped' } } } })
    await mount()
    const row = container.querySelector('[data-testid="schedule-row"]')
    expect(row.textContent).toContain('Skipped')
    expect(row.textContent).toContain('See Activity for the reason')
    expect(row.textContent).toContain('Paused')
  })
  it('says so when there are none', async () => {
    stubServer({ schedules: [] })
    await mount()
    expect(container.textContent).toContain('No scheduled runs yet.')
    expect(button('Save').disabled).toBe(true)
  })
})

describe('one draft, one Save, configuration only', () => {
  it('a change enables Save; Save sends the configuration and none of the runtime fields', async () => {
    stubServer({ state: { a: { evaluated: 2, seriesKey: 'x', lastAt: '2026-12-15T06:00:00.000Z', next: 'n', last: { outcome: 'started', runId: 'r1', status: 'ok' } } } })
    await mount()
    expect(button('Save').disabled).toBe(true)
    await click(container.querySelector('[role="switch"]')) // Enabled -> Paused
    expect(button('Save').disabled).toBe(false)
    await click(button('Save'))
    expect(puts).toHaveLength(1)
    expect(puts[0].schedules).toEqual([cfg({ enabled: false })])
    expect(JSON.stringify(puts[0])).not.toMatch(/evaluated|lastAt|seriesKey|runId|"last"|"next"|_key/)
  })
  it('Remove schedule drops it from the draft; nothing is deleted until Save', async () => {
    stubServer()
    await mount()
    await click(button('Remove schedule'))
    expect(container.textContent).toContain('No scheduled runs yet.')
    expect(puts).toEqual([])
    await click(button('Save'))
    expect(puts[0]).toEqual({ schedules: [] })
  })
  it('Add schedule opens a valid form with the defaults', async () => {
    stubServer({ schedules: [] })
    await mount()
    await click(button('Add schedule'))
    const form = container.querySelector('[data-testid="schedule-form"]')
    expect(form.querySelector('#sched-time').value).toBe('07:00')
    expect(form.querySelector('#sched-zone').value).toBe('Europe/Belgrade')
    expect(form.querySelector('[aria-label="Repeat unit"]').value).toBe('day')
    expect(form.textContent).toContain('Next run:')
    expect(button('Save').disabled).toBe(false)
  })
})

describe('the form', () => {
  it('weekday buttons appear for a week, a month explains the skipped days, and at least one weekday is required', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    await click(button('Edit'))
    await change(container.querySelector('[aria-label="Repeat unit"]'), 'week')
    const days = [...container.querySelectorAll('[role="group"][aria-label="Repeat on"] button')]
    expect(days.map((d) => d.getAttribute('aria-label'))).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])
    const pressed = days.filter((d) => d.getAttribute('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1) // the weekday of the start date
    await click(pressed[0])
    expect(container.textContent).toContain('Choose at least one weekday.')
    expect(button('Save').disabled).toBe(true)
    await change(container.querySelector('[aria-label="Repeat unit"]'), 'month')
    expect(container.textContent).toContain('A month without that day is skipped.')
    expect(button('Save').disabled).toBe(false)
  })
  it('Does not repeat hides the end; Full shows the other three included and greyed; no action blocks Save', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    await click(button('Edit'))
    const boxes = () => [...container.querySelectorAll('[data-testid="schedule-form"] input[type="checkbox"]')]
    expect(boxes().slice(0, 4).map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, true], [true, true], [true, true]])
    await click(boxes()[0]) // untick Full
    expect(boxes().slice(0, 4).map((b) => b.checked)).toEqual([false, false, false, false])
    expect(container.textContent).toContain('Choose at least one action.')
    expect(button('Save').disabled).toBe(true)
    await click(boxes()[2]) // Check expired ads
    expect(button('Save').disabled).toBe(false)
    await change(container.querySelector('[aria-label="Repeat"]'), 'none')
    expect(container.textContent).not.toContain('Ends')
  })
  it('rejects a time that is not a quarter hour by offering quarter hours only', async () => {
    stubServer()
    await mount()
    await click(button('Edit'))
    const times = [...container.querySelector('#sched-time').options].map((o) => o.value)
    expect(times).toHaveLength(96)
    expect(times.every((t) => /^\d\d:(00|15|30|45)$/.test(t))).toBe(true)
  })
})

describe('warnings that never block saving', () => {
  it('shows an overlap warning when two enabled schedules fall at the same moment, and Save stays available', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', name: 'Same time' })] })
    await mount()
    expect(container.querySelector('[data-testid="overlap-warning"]').textContent).toMatch(/Two schedules fall at the same moment/)
    await click(container.querySelectorAll('[role="switch"]')[1]) // pause one: no clash any more, and a change to save
    expect(container.querySelector('[data-testid="overlap-warning"]')).toBeNull()
    await click(container.querySelectorAll('[role="switch"]')[1]) // enabled again: the warning is back and the draft equals the saved one
    expect(container.querySelector('[data-testid="overlap-warning"]')).not.toBeNull()
    await click(button('Edit'))
    await change(container.querySelector('#sched-name'), 'Renamed') // a real change: Save is available despite the warning
    expect(button('Save').disabled).toBe(false)
  })
  it('estimates the cost per schedule and in total, warns over the monthly limit, and still allows the save', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', time: '19:00' })], monthly: 20 })
    await mount()
    expect(container.querySelector('[data-testid="cost-total"]').textContent).toMatch(/About \$24\.35 a month for all enabled schedules\. This is an estimate/)
    expect(container.querySelector('[data-testid="cost-warning"]').textContent).toMatch(/more than the monthly limit of \$20\.00/)
    await click(button('Edit'))
    expect(container.querySelector('[data-testid="cost-line"]').textContent).toMatch(/^Estimated cost: about \$12\.18 a month/)
    await change(container.querySelector('#sched-name'), 'Over budget')
    expect(button('Save').disabled).toBe(false) // over budget is allowed
  })
  it('says "estimate not available" with too little history, never a number', async () => {
    stubServer({ schedules: [cfg({ actions: ['pending'] })], monthly: 20 }) // pending has 1 finished run
    await mount()
    await click(button('Edit'))
    expect(container.querySelector('[data-testid="cost-line"]').textContent).toMatch(/^Cost estimate not available/)
    expect(container.querySelector('[data-testid="cost-total"]').textContent).toMatch(/some have none yet/)
    expect(container.querySelector('[data-testid="cost-warning"]')).toBeNull()
  })
})
