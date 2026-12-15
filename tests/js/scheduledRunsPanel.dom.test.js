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
// The page's own buttons (Save is the page Save) and the dialog's (Add or Save, Cancel); the dialog is portalled to the body.
const dialog = () => document.body.querySelector('[role="dialog"]')
const button = (text) => [...container.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === text)
const dialogButton = (text) => [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === text)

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
    const row = document.body.querySelector('[data-testid="schedule-row"]')
    expect(row.textContent).toContain('Morning')
    expect(row.querySelector('[data-testid="summary"]').textContent).toBe('Daily at 07:00')
    expect(row.querySelector('[role="tooltip"]').textContent).toBe('Morning: Daily at 07:00 (Europe/Belgrade)') // the tooltip: the full form
    expect(row.textContent).toContain('Partial')
    expect(row.querySelector('[role="switch"]').getAttribute('aria-label')).toBe('Enabled')
    expect(row.querySelector('[data-testid="summary"]').className).toMatch(/truncate/)
    expect(button('Edit schedule')).toBeTruthy()
    expect(button('Remove schedule')).toBeTruthy()
    expect(row.querySelector('[data-testid="next-cell"]').textContent).toBe('Wed 16 Dec, 07:00') // the compact next run, in the schedule's own zone
  })
  it('names a skipped occurrence and points to Activity for the reason, and shows Paused', async () => {
    stubServer({ schedules: [cfg({ enabled: false })], state: { a: { evaluated: 1, lastAt: '2026-12-15T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'skipped', reason: 'manual_active', runId: 'sk', status: 'skipped' } } } })
    await mount()
    const row = document.body.querySelector('[data-testid="schedule-row"]')
    expect(row.textContent).toContain('Skipped')
    expect(row.querySelector('button[aria-label="Last run details: open it in Activity"]')).not.toBeNull() // the reason is one step away: the (i) opens it in Activity
    expect(row.querySelector('[role="switch"]').getAttribute('aria-label')).toBe('Paused')
  })
  it('says so when there are none', async () => {
    stubServer({ schedules: [] })
    await mount()
    expect(document.body.textContent).toContain('No scheduled runs yet.')
    expect(button('Save').disabled).toBe(true)
  })
})

describe('the table: fixed columns, a switch, icon actions', () => {
  const widths = () => [...container.querySelectorAll('[data-testid="schedule-table"] colgroup col')].map((c) => c.className)
  it('has fixed column widths that do not depend on the content, the same with an Enabled and a Paused row', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', name: 'A much longer name for the second schedule than the first one', enabled: false, time: '19:00' })] })
    await mount()
    const table = container.querySelector('[data-testid="schedule-table"]')
    expect(table.className).toContain('table-fixed')
    expect(widths()).toEqual(['', 'w-36', 'w-40', 'w-16', 'w-24'])
    const rows = [...container.querySelectorAll('[data-testid="schedule-row"]')]
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['enabled', 'paused'])
    expect(rows.map((r) => r.querySelectorAll('td').length)).toEqual([5, 5])
    await click(rows[0].querySelector('[role="switch"]'))
    expect(widths()).toEqual(['', 'w-36', 'w-40', 'w-16', 'w-24']) // toggling changes no width
  })
  it('the table always fits the panel: no horizontal scroll classes, no minimum width, one line and one height per row', async () => {
    stubServer({ schedules: [cfg({ id: 'a', name: 'A very long name that cannot possibly fit in the one flexible column', repeat: { type: 'repeat', every: 2, unit: 'week', weekdays: [1, 2, 3, 4, 5, 6, 0] } }), cfg({ id: 'b', enabled: false })] })
    await mount()
    const table = container.querySelector('[data-testid="schedule-table"]')
    expect(table.className).toContain('w-full')
    expect(table.className).not.toMatch(/min-w|overflow-x/)
    expect(table.parentElement.className).not.toMatch(/overflow/)
    const rows = [...container.querySelectorAll('[data-testid="schedule-row"]')]
    for (const row of rows) {
      const cells = [...row.querySelectorAll('td')]
      expect(cells.every((c) => c.className.includes('whitespace-nowrap') && c.className.includes('h-14'))).toBe(true) // nowrap and one fixed height
    }
    const name = rows[0].querySelector('[data-testid="schedule-name"]')
    expect(name.className).toMatch(/truncate/) // cut by CSS, never wrapped
    expect(rows[0].querySelector('[data-testid="summary"]').textContent).toHaveLength(40) // cut by the 40-character rule
    expect(rows[0].querySelector('[data-testid="summary"]').textContent.endsWith('...')).toBe(true)
    const tip = rows[0].querySelector('[role="tooltip"]').textContent
    expect(tip).toContain('A very long name that cannot possibly fit')
    expect(tip).toContain('Every 2 weeks on Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday at 07:00 (Europe/Belgrade)')
  })
  it('the Schedule cell is two single lines, the name above a smaller summary, each cut at 40 characters, in a row of fixed height', async () => {
    const at = (n) => 'N'.repeat(n)
    stubServer({ schedules: [cfg({ id: 'a', name: at(40) }), cfg({ id: 'b', name: at(41), repeat: { type: 'repeat', every: 1, unit: 'week', weekdays: [1, 2, 3, 4, 5] } }), cfg({ id: 'c', name: at(39) })] })
    await mount()
    const rows = [...container.querySelectorAll('[data-testid="schedule-row"]')]
    const [one, two, three] = rows.map((r) => r.querySelector('[data-testid="schedule-name"]').textContent)
    expect(three).toBe(at(39)) // 39 and 40 whole
    expect(one).toBe(at(40))
    expect(two).toBe(`${at(37)}...`) // 41: the first 37 and "..."
    expect(two).toHaveLength(40)
    const cell = rows[1].querySelector('td')
    const [first, second] = [...cell.querySelectorAll('[data-testid="schedule-name"], [data-testid="summary"]')]
    expect(first.getAttribute('data-testid')).toBe('schedule-name')
    expect(first.className).toMatch(/font-medium/)
    expect(second.className).toMatch(/text-xs/) // the smaller second line
    expect([first, second].every((l) => /block/.test(l.className) && /truncate/.test(l.className))).toBe(true) // one under the other, nowrap
    expect(second.textContent).toBe('Every weekday at 07:00')
    expect(cell.className).toContain('h-14')
    expect(cell.querySelector('[role="tooltip"]').textContent).toBe(`${at(41)}: Every weekday (Monday to Friday) at 07:00 (Europe/Belgrade)`)
  })
  it('the Last run cell is the status badge and an (i) with a label; with no run yet there is no (i)', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b' })], state: { a: { evaluated: 1, lastAt: '2026-12-15T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'started', runId: 'r1', status: 'failed' } } } })
    await mount()
    const [withRun, never] = [...container.querySelectorAll('[data-testid="schedule-row"]')].map((r) => r.querySelectorAll('td')[1])
    expect(withRun.textContent).toContain('Failed')
    expect(withRun.querySelector('button').getAttribute('aria-label')).toBe('Last run details: open it in Activity')
    expect(never.textContent).toContain('Not run yet')
    expect(never.querySelector('button')).toBeNull()
  })
  it('the State is a switch with no text, the same size in both states; its label and tooltip say Enabled or Paused', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', enabled: false })] })
    await mount()
    const switches = [...container.querySelectorAll('[role="switch"]')]
    expect(switches.map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-checked'), b.textContent])).toEqual([['Enabled', 'true', ''], ['Paused', 'false', '']])
    expect(switches[0].className).toBe(switches[1].className) // the button is the same size; the track is too
    expect(switches[0].firstElementChild.className).toMatch(/h-6 w-11/)
    expect(switches[1].firstElementChild.className).toMatch(/h-6 w-11/)
    expect(switches.map((b) => b.parentElement.querySelector('[role="tooltip"]').textContent)).toEqual(['Enabled', 'Paused'])
  })
  it('a switch toggle changes the draft only: Save goes live, and nothing is sent before it', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    expect(button('Save').disabled).toBe(true)
    await click(container.querySelector('[role="switch"]'))
    expect(container.querySelector('[role="switch"]').getAttribute('aria-label')).toBe('Paused')
    expect(puts).toEqual([])
    expect(button('Save').disabled).toBe(false)
    await click(container.querySelector('[role="switch"]'))
    expect(button('Save').disabled).toBe(true) // back to the saved one: nothing to save
  })
  it('a paused row is dimmed and its Next run is a dash; an enabled row shows the date', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', enabled: false })] })
    await mount()
    const [on, off] = [...container.querySelectorAll('[data-testid="schedule-row"]')]
    expect(on.querySelector('[data-testid="next-cell"]').textContent).toMatch(/^\w{3} \d{1,2} \w{3}, \d\d:\d\d$/)
    expect(off.querySelector('[data-testid="next-cell"]').textContent).toBe('\u2014')
    expect(on.querySelector('td').className).not.toContain('opacity-60')
    expect(off.querySelector('td').className).toContain('opacity-60')
    expect(off.querySelector('[role="switch"]').closest('td').className).not.toContain('opacity') // the switch stays at full strength
  })
  it('the actions are two icons in one row, labelled Edit schedule and Remove schedule, with no text and no confirmation', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    const actions = [...container.querySelector('[data-testid="schedule-row"]').querySelectorAll('td:last-child button')]
    expect(actions.map((b) => b.getAttribute('aria-label'))).toEqual(['Edit schedule', 'Remove schedule'])
    expect(actions.map((b) => b.textContent)).toEqual(['', ''])
    expect(actions.every((b) => b.querySelector('svg'))).toBe(true)
    expect(actions[0].parentElement.parentElement).toBe(actions[1].parentElement.parentElement) // one row
    await click(actions[1])
    expect(dialog()).toBeNull() // no confirmation
    expect(container.textContent).toContain('No scheduled runs yet.')
    expect(puts).toEqual([]) // the removal applies on the page Save
    await click(button('Save'))
    expect(puts[0]).toEqual({ schedules: [] })
  })
  it('keeps the "nothing runs while Holojob is down" sentence on the page and the limits out of the footer', async () => {
    stubServer()
    await mount()
    expect(container.textContent).toContain('Nothing runs while Holojob is down')
    expect(container.textContent).not.toContain('Longest repeat')
  })
})

describe('one draft, one Save, configuration only', () => {
  it('a change enables Save; Save sends the configuration and none of the runtime fields', async () => {
    stubServer({ state: { a: { evaluated: 2, seriesKey: 'x', lastAt: '2026-12-15T06:00:00.000Z', next: 'n', last: { outcome: 'started', runId: 'r1', status: 'ok' } } } })
    await mount()
    expect(button('Save').disabled).toBe(true)
    await click(document.body.querySelector('[role="switch"]')) // Enabled -> Paused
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
    expect(document.body.textContent).toContain('No scheduled runs yet.')
    expect(puts).toEqual([])
    await click(button('Save'))
    expect(puts[0]).toEqual({ schedules: [] })
  })
  it('Add schedule opens a valid form with the defaults', async () => {
    stubServer({ schedules: [] })
    await mount()
    await click(button('Add schedule'))
    const form = document.body.querySelector('[data-testid="schedule-form"]')
    expect(form.querySelector('#sched-time').value).toBe('07:00')
    expect(form.querySelector('#sched-zone').value).toBe('Europe/Belgrade')
    expect(form.querySelector('[aria-label="Repeat"]').value).toBe('daily')
    expect(form.textContent).toContain('Next run:')
    expect(dialogButton('Add').disabled).toBe(false)
    expect(button('Save').disabled).toBe(true) // nothing is on the page draft yet
  })
})

describe('the Add and Edit dialog', () => {
  it('Add schedule opens a dialog with every field and Add (primary) and Cancel; Cancel closes with no change', async () => {
    stubServer({ schedules: [] })
    await mount()
    await click(button('Add schedule'))
    const d = dialog()
    expect(d.getAttribute('aria-modal')).toBe('true')
    expect(d.textContent).toContain('Add schedule')
    for (const id of ['#sched-name', '#sched-start', '#sched-time', '#sched-zone', '[aria-label="Repeat"]', '[aria-label="Run full pipeline"], input[type="checkbox"]']) expect(d.querySelector(id)).not.toBeNull()
    expect(d.textContent).toContain('When the paid budget is used up')
    expect(dialogButton('Cancel')).toBeTruthy()
    await change(d.querySelector('#sched-name'), 'Typed then cancelled')
    await click(dialogButton('Cancel'))
    expect(dialog()).toBeNull()
    expect(document.body.textContent).toContain('No scheduled runs yet.')
    expect(button('Save').disabled).toBe(true)
  })
  it('Escape and the backdrop cancel as well', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    await click(button('Edit schedule'))
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(dialog()).toBeNull()
    await click(button('Edit schedule'))
    await click(document.body.querySelector('[role="dialog"] button[aria-label="Cancel"]'))
    expect(dialog()).toBeNull()
  })
  it('Add puts the schedule on the page draft only: Save on the page is then live and sends it; nothing was saved before', async () => {
    stubServer({ schedules: [] })
    await mount()
    await click(button('Add schedule'))
    await change(dialog().querySelector('#sched-name'), 'Evening')
    await click(dialogButton('Add'))
    expect(dialog()).toBeNull()
    expect(puts).toEqual([])
    expect(container.querySelector('[data-testid="schedule-row"]').textContent).toContain('Evening')
    await click(button('Save'))
    expect(puts).toHaveLength(1)
    expect(puts[0].schedules[0]).toMatchObject({ name: 'Evening', time: '07:00', actions: ['full'] })
  })
  it('Edit opens the same dialog with Save and Cancel; its Save changes the draft only, and a cancelled edit changes nothing', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    await click(button('Edit schedule'))
    expect(dialog().textContent).toContain('Edit schedule')
    expect(dialog().querySelector('#sched-name').value).toBe('Morning')
    await change(dialog().querySelector('#sched-name'), 'Renamed')
    await click(dialogButton('Cancel'))
    expect(container.textContent).toContain('Morning')
    expect(button('Save').disabled).toBe(true)
    await click(button('Edit schedule'))
    await change(dialog().querySelector('#sched-name'), 'Renamed')
    await click(dialogButton('Save'))
    expect(puts).toEqual([])
    expect(container.textContent).toContain('Renamed')
    expect(button('Save').disabled).toBe(false)
    await click(button('Save'))
    expect(puts[0].schedules).toEqual([cfg({ name: 'Renamed' })])
  })
  it('the dialog\'s Add stays disabled while a field is not valid, and says what is wrong', async () => {
    stubServer({ schedules: [] })
    await mount()
    await click(button('Add schedule'))
    await change(dialog().querySelector('#sched-start'), '')
    expect(dialogButton('Add').disabled).toBe(true)
    expect(dialog().textContent).toContain('Choose a start date.')
  })
})

describe('the form', () => {
  it('the Repeat dropdown offers the presets with labels from the start date, and a preset fills the same model as Custom', async () => {
    stubServer({ schedules: [cfg({ startDate: '2026-12-16' })] })
    await mount()
    await click(button('Edit schedule'))
    const select = document.body.querySelector('[aria-label="Repeat"]')
    expect([...select.options].map((o) => o.textContent)).toEqual(['Does not repeat', 'Daily', 'Weekly on Wednesday', 'Monthly on day 16', 'Monthly on the third Wednesday', 'Every weekday (Monday to Friday)', 'Custom...'])
    await change(select, 'weekly')
    expect(document.body.querySelector('[data-testid="custom-recurrence"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="next-run"]').textContent).toMatch(/Next run: Wed/)
    await change(document.body.querySelector('#sched-start'), '2026-12-17') // the labels and the preset follow the start date
    expect([...select.options].map((o) => o.textContent)).toContain('Weekly on Thursday')
    expect(select.value).toBe('weekly')
    expect(document.body.querySelector('[data-testid="next-run"]').textContent).toMatch(/Next run: Thu/)
    await change(document.body.querySelector('#sched-start'), '2026-12-30') // a 5th Wednesday: only "last"
    expect([...select.options].map((o) => o.textContent)).not.toContain('Monthly on the fifth Wednesday')
    await change(select, 'monthly-last')
    expect(select.value).toBe('monthly-last')
  })
  it('Custom opens inline in the same dialog: every 1 week on Wednesday, Friday and Sunday, weekday circles Monday first, at least one weekday', async () => {
    stubServer({ schedules: [cfg({ startDate: '2026-12-16' })] })
    await mount()
    await click(button('Edit schedule'))
    await change(document.body.querySelector('[aria-label="Repeat"]'), 'custom')
    expect(document.body.querySelector('[data-testid="custom-recurrence"]')).not.toBeNull()
    expect(document.body.querySelector('[aria-label="Repeat unit"]').value).toBe('week') // Custom opens with every 1 week
    expect(document.body.querySelector('[aria-label="Repeat every (number)"]').value).toBe('1')
    const days = [...document.body.querySelectorAll('[role="group"][aria-label="Repeat on"] button')]
    expect(days.map((d) => d.textContent)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S'])
    expect(days.map((d) => d.getAttribute('aria-label'))).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])
    const pressed = () => days.filter((d) => d.getAttribute('aria-pressed') === 'true').map((d) => d.getAttribute('aria-label'))
    expect(pressed()).toEqual(['Wednesday']) // the weekday of the start date
    await click(days[4])
    await click(days[6])
    expect(pressed()).toEqual(['Wednesday', 'Friday', 'Sunday'])
    expect(document.body.querySelector('[data-testid="next-run"]').textContent).toMatch(/Next run: Wed, 16 Dec/)
    for (const d of [days[2], days[4], days[6]]) await click(d)
    expect(document.body.textContent).toContain('Choose at least one weekday.')
    expect(dialogButton('Save').disabled).toBe(true)
  })
  it('Custom opens with Repeat every 1 week and the start date\'s weekday pressed, from any preset', async () => {
    for (const preset of ['daily', 'none', 'monthly-day']) {
      stubServer({ schedules: [cfg({ startDate: '2026-12-17', repeat: preset === 'none' ? { type: 'none' } : preset === 'daily' ? { type: 'repeat', every: 1, unit: 'day' } : { type: 'repeat', every: 1, unit: 'month' }, ends: { type: 'never' } })] })
      await mount()
      await click(button('Edit schedule'))
      await change(document.body.querySelector('[aria-label="Repeat"]'), 'custom')
      expect(document.body.querySelector('[aria-label="Repeat every (number)"]').value).toBe('1')
      const pressed = [...document.body.querySelectorAll('[role="group"][aria-label="Repeat on"] button')].filter((d) => d.getAttribute('aria-pressed') === 'true')
      expect(pressed.map((d) => d.getAttribute('aria-label'))).toEqual(['Thursday'])
      await act(async () => root.unmount())
      container.remove()
      vi.unstubAllGlobals()
    }
  })
  it('while Custom is chosen the closed dropdown shows the rule in the short form (no time, no zone), cut at 40 characters, with the full form as its tooltip', async () => {
    stubServer({ schedules: [cfg({ startDate: '2026-12-16' })] })
    await mount()
    await click(button('Edit schedule'))
    const select = () => document.body.querySelector('[aria-label="Repeat"]')
    const shown = () => select().selectedOptions[0].textContent
    const tip = () => select().parentElement.querySelector('[role="tooltip"]').textContent
    expect(shown()).toBe('Daily')
    await change(select(), 'custom')
    expect(shown()).toBe('Weekly on Wed') // not the word "Custom..."
    const days = [...document.body.querySelectorAll('[role="group"][aria-label="Repeat on"] button')]
    await click(days[4])
    await click(days[6])
    await click(document.body.querySelectorAll('input[name="sched-ends"]')[2])
    await change(document.body.querySelector('[aria-label="Number of occurrences"]'), '10')
    expect(shown()).toBe('Weekly on Wed, Fri, Sun, 10 times')
    expect(tip()).toBe('Weekly on Wednesday, Friday, Sunday, 10 times')
    expect(select().className).toMatch(/overflow-hidden/)
    await change(document.body.querySelector('[aria-label="Repeat every (number)"]'), '2')
    for (const i of [0, 1, 3, 5]) await click(days[i])
    expect(shown()).toHaveLength(40)
    expect(shown()).toBe('Every 2 weeks on Mon, Tue, Wed, Thu, ...') // the first 37 characters and "...": exactly 40
    expect(shown()).toHaveLength(40)
    expect(tip()).toBe('Every 2 weeks on Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday, 10 times')
  })
  it('reopening a Custom schedule shows Custom with the fields filled with its rule; a preset-like rule shows as the preset', async () => {
    stubServer({ schedules: [cfg({ startDate: '2026-12-16', repeat: { type: 'repeat', every: 2, unit: 'week', weekdays: [1, 4] } })] })
    await mount()
    await click(button('Edit schedule'))
    expect(document.body.querySelector('[aria-label="Repeat"]').selectedOptions[0].textContent).toBe('Every 2 weeks on Mon, Thu')
    expect(document.body.querySelector('[aria-label="Repeat every (number)"]').value).toBe('2')
    expect(document.body.querySelector('[aria-label="Repeat unit"]').value).toBe('week')
    const pressed = [...document.body.querySelectorAll('[role="group"][aria-label="Repeat on"] button')].filter((d) => d.getAttribute('aria-pressed') === 'true')
    expect(pressed.map((d) => d.getAttribute('aria-label'))).toEqual(['Monday', 'Thursday'])
    expect(document.body.querySelector('#sched-zone').value).toBe('Europe/Belgrade') // the zone stays a list in the dialog, only the summary leaves it out
  })
  it('Custom month: on day N, or on the nth or last weekday; limits are hints under the fields; N is validated', async () => {
    stubServer({ schedules: [cfg({ startDate: '2026-12-16' })] })
    await mount()
    await click(button('Edit schedule'))
    await change(document.body.querySelector('[aria-label="Repeat"]'), 'custom')
    await change(document.body.querySelector('[aria-label="Repeat unit"]'), 'month')
    expect(document.body.textContent).toContain('A month without that day is skipped.')
    expect(document.body.textContent).toContain('Every 1 to 99.')
    expect(document.body.textContent).toContain('After 1 to 999 occurrences.')
    const radios = [...document.body.querySelectorAll('input[name="sched-month"]')]
    await click(radios[1])
    expect(document.body.querySelector('[aria-label="Which weekday of the month"]').value).toBe('3')
    await change(document.body.querySelector('[aria-label="Which weekday of the month"]'), 'last')
    await change(document.body.querySelector('[aria-label="Weekday of the month"]'), '5')
    expect(document.body.querySelector('[data-testid="next-run"]').textContent).toMatch(/Next run: Fri, 25 Dec/)
    await change(document.body.querySelector('[aria-label="Repeat every (number)"]'), '100')
    expect(document.body.textContent).toContain('Repeat every 1 to 99.')
    expect(dialogButton('Save').disabled).toBe(true)
    await change(document.body.querySelector('[aria-label="Repeat every (number)"]'), '2')
    await click(document.body.querySelectorAll('input[name="sched-ends"]')[2]) // After N occurrences
    await change(document.body.querySelector('[aria-label="Number of occurrences"]'), '1000')
    expect(document.body.textContent).toContain('Ends after 1 to 999 occurrences.')
    expect(dialogButton('Save').disabled).toBe(true)
  })
  it('Does not repeat hides the Custom form and its end; Full shows the other three included and greyed; no action blocks Save', async () => {
    stubServer({ schedules: [cfg()] })
    await mount()
    await click(button('Edit schedule'))
    const boxes = () => [...document.body.querySelectorAll('[data-testid="schedule-form"] input[type="checkbox"]')]
    expect(boxes().slice(0, 4).map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, true], [true, true], [true, true]])
    await click(boxes()[0]) // untick Full
    expect(boxes().slice(0, 4).map((b) => b.checked)).toEqual([false, false, false, false])
    expect(document.body.textContent).toContain('Choose at least one action.')
    expect(dialogButton('Save').disabled).toBe(true)
    await click(boxes()[2]) // Check expired ads
    expect(dialogButton('Save').disabled).toBe(false)
    await change(document.body.querySelector('[aria-label="Repeat"]'), 'none')
    expect(document.body.querySelector('[data-testid="custom-recurrence"]')).toBeNull()
    expect(document.body.textContent).not.toContain('Ends')
  })
  it('rejects a time that is not a quarter hour by offering quarter hours only', async () => {
    stubServer()
    await mount()
    await click(button('Edit schedule'))
    const times = [...document.body.querySelector('#sched-time').options].map((o) => o.value)
    expect(times).toHaveLength(96)
    expect(times.every((t) => /^\d\d:(00|15|30|45)$/.test(t))).toBe(true)
  })
})

describe('warnings that never block saving', () => {
  it('shows an overlap warning when two enabled schedules fall at the same moment, and Save stays available', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', name: 'Same time' })] })
    await mount()
    expect(document.body.querySelector('[data-testid="overlap-warning"]').textContent).toMatch(/Two schedules fall at the same moment/)
    await click(document.body.querySelectorAll('[role="switch"]')[1]) // pause one: no clash any more, and a change to save
    expect(document.body.querySelector('[data-testid="overlap-warning"]')).toBeNull()
    await click(document.body.querySelectorAll('[role="switch"]')[1]) // enabled again: the warning is back and the draft equals the saved one
    expect(document.body.querySelector('[data-testid="overlap-warning"]')).not.toBeNull()
    await click(button('Edit schedule'))
    await change(document.body.querySelector('#sched-name'), 'Renamed') // a real change: the dialog's Save is available despite the warning
    expect(dialogButton('Save').disabled).toBe(false)
  })
  it('estimates the cost per schedule and in total, warns over the monthly limit, and still allows the save', async () => {
    stubServer({ schedules: [cfg({ id: 'a' }), cfg({ id: 'b', time: '19:00' })], monthly: 20 })
    await mount()
    expect(document.body.querySelector('[data-testid="cost-total"]').textContent).toMatch(/About \$24\.35 a month for all enabled schedules\. This is an estimate/)
    expect(document.body.querySelector('[data-testid="cost-warning"]').textContent).toMatch(/more than the monthly limit of \$20\.00/)
    await click(button('Edit schedule'))
    expect(document.body.querySelector('[data-testid="cost-line"]').textContent).toMatch(/^Estimated cost: about \$12\.18 a month/)
    await change(document.body.querySelector('#sched-name'), 'Over budget')
    expect(dialogButton('Save').disabled).toBe(false) // over budget is allowed
    await click(dialogButton('Save'))
    expect(button('Save').disabled).toBe(false)
  })
  it('says "estimate not available" with too little history, never a number', async () => {
    stubServer({ schedules: [cfg({ actions: ['pending'] })], monthly: 20 }) // pending has 1 finished run
    await mount()
    await click(button('Edit schedule'))
    expect(document.body.querySelector('[data-testid="cost-line"]').textContent).toMatch(/^Cost estimate not available/)
    expect(document.body.querySelector('[data-testid="cost-total"]').textContent).toMatch(/some have none yet/)
    expect(document.body.querySelector('[data-testid="cost-warning"]')).toBeNull()
  })
})
