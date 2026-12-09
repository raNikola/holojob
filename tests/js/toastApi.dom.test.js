// @vitest-environment jsdom
// The app-wide toast API (owner brief 2026-12-09): one provider and stack, `toast()` from any component, kinds, the persistent run toast, and
// that the run banner is a toast now, not an inline Alert. The Applied label keeps the stored value.
import { createElement, act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Notify, ToastProvider, useStickyToast, useToast } from '../../src/context/ToastContext.jsx'
import Badge from '../../src/components/ui/Badge.jsx'
import { APPLIED_STATUS, jobStatusLabel } from '../../src/modules/jobs/manualJob.js'
import { statusFilterLabel } from '../../src/modules/applications/appliedFilter.js'
import { inventoryFigures } from '../../src/modules/jobs/analyticsView.js'
import { activeFilterChips } from '../../src/modules/jobs/jobFilters.js'
import { mountScreen, routeAnswer, routeRow, settle, storedJob, stubServer, viewport } from './setup/jobsScreenHarness.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 })

let container
let root
const mount = async (element) => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(ToastProvider, null, element)) })
}
const toasts = () => [...container.querySelectorAll('[data-testid="toast-stack"] > [data-toast-kind]')]
const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms) })

let api
function Probe() {
  api = useToast()
  return null
}

beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '' })
afterEach(() => { act(() => root?.unmount()); root = null; vi.useRealTimers(); vi.restoreAllMocks() })

describe('Notify with an undefined condition', () => {
  it('raises nothing when `when` is explicitly undefined or null (Settings opened with no result yet), and raises when omitted or truthy', async () => {
    await mount(createElement('div', null,
      createElement(Notify, { when: undefined, kind: 'failed', title: 'Undefined' }),
      createElement(Notify, { when: null, kind: 'failed', title: 'Null' })))
    expect(toasts()).toHaveLength(0)
    act(() => root.unmount())
    await mount(createElement('div', null,
      createElement(Notify, { kind: 'failed', title: 'Omitted' }),
      createElement(Notify, { when: 'x', kind: 'failed', title: 'Truthy' })))
    expect(toasts()).toHaveLength(2)
  })
})

describe('toast()', () => {
  it('stacks newest at the bottom and each can be dismissed on its own', async () => {
    await mount(createElement(Probe))
    await act(async () => { api.toast({ kind: 'added', title: 'Added job', item: 'First' }); api.toast({ kind: 'deleted', title: 'Deleted job', item: 'Second' }) })
    expect(toasts().map((t) => t.dataset.toastKind)).toEqual(['added', 'deleted'])
    expect(toasts()[1].textContent).toContain('Second')
    await act(async () => { toasts()[0].querySelector('button[aria-label=Dismiss]').click() })
    expect(toasts().map((t) => t.textContent)).toEqual([expect.stringContaining('Second')])
  })

  it('shows title, bold item and a lighter detail after " | "', async () => {
    await mount(createElement(Probe))
    await act(async () => { api.toast({ kind: 'failed', title: 'Failed to save job', item: 'PM at Acme', detail: 'Server refused' }) })
    const [t] = toasts()
    expect(t.getAttribute('role')).toBe('alert')
    expect(t.querySelector('p').textContent).toBe('Failed to save job')
    expect(t.querySelectorAll('p')[1].textContent).toBe('PM at Acme | Server refused')
    expect(t.querySelector('strong, .font-bold, p.font-bold')).toBeTruthy()
  })

  it('maps the older kinds onto the new set and leaves warn as it is', async () => {
    await mount(createElement(Probe))
    await act(async () => { for (const kind of ['info', 'success', 'error', 'warn']) api.toast({ kind, detail: kind }) })
    expect(toasts().map((t) => t.dataset.toastKind)).toEqual(['edited', 'activated', 'failed', 'warn'])
  })

  it('auto-hides after 15 s, but an error or warning stays until closed', async () => {
    await mount(createElement(Probe))
    await act(async () => { api.toast({ kind: 'added', detail: 'a' }); api.toast({ kind: 'failed', detail: 'f' }); api.toast({ kind: 'warn', detail: 'w' }) })
    await advance(15000)
    expect(toasts().map((t) => t.dataset.toastKind)).toEqual(['failed', 'warn'])
  })

  it('the same key replaces the toast instead of adding one', async () => {
    await mount(createElement(Probe))
    await act(async () => { api.toast({ key: 'k', kind: 'added', detail: 'one' }); api.toast({ key: 'k', kind: 'edited', detail: 'two' }) })
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].textContent).toContain('two')
  })

  it('a toast raised from one component is shown by the single stack, whichever screen raised it', async () => {
    function Screen({ name }) { const { toast } = useToast(); return createElement('button', { onClick: () => toast({ kind: 'edited', detail: name }) }, name) }
    await mount(createElement('div', null, createElement(Screen, { name: 'A' }), createElement(Screen, { name: 'B' })))
    for (const b of container.querySelectorAll('button:not([aria-label])')) await act(async () => { b.click() })
    expect(container.querySelectorAll('[data-testid="toast-stack"]')).toHaveLength(1)
    expect(toasts()).toHaveLength(2)
  })
})

describe('the persistent run toast', () => {
  function Run() {
    const [active, setActive] = useState(true)
    useStickyToast('run-active', active ? { kind: 'edited', title: 'Run in progress' } : null)
    return createElement('button', { id: 'end', onClick: () => setActive(false) }, 'end')
  }
  it('has no X, never times out, and goes when the run ends', async () => {
    await mount(createElement(Run))
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].querySelector('button[aria-label=Dismiss]')).toBeNull()
    await advance(10 * 60000)
    expect(toasts()).toHaveLength(1)
    await act(async () => { container.querySelector('#end').click() })
    expect(toasts()).toHaveLength(0)
  })
  it('goes when its component goes', async () => {
    function Host() { const [on, setOn] = useState(true); return createElement('div', null, createElement('button', { id: 'off', onClick: () => setOn(false) }, 'off'), on && createElement(Run)) }
    await mount(createElement(Host))
    await act(async () => { container.querySelector('#off').click() })
    expect(toasts()).toHaveLength(0)
  })
})

describe('Notify', () => {
  it('raises once for a text, again when the text changes, and not when it is false', async () => {
    function Host() {
      const [msg, setMsg] = useState(null)
      return createElement('div', null,
        createElement('button', { id: 'a', onClick: () => setMsg('first') }, 'a'),
        createElement('button', { id: 'b', onClick: () => setMsg('second') }, 'b'),
        createElement(Notify, { when: msg, kind: 'failed', title: 'Failed to save' }, msg))
    }
    await mount(createElement(Host))
    expect(toasts()).toHaveLength(0)
    await act(async () => { container.querySelector('#a').click() })
    await act(async () => { container.querySelector('#a').click() })
    expect(toasts()).toHaveLength(1)
    await act(async () => { container.querySelector('#b').click() })
    expect(toasts().map((t) => t.textContent)).toEqual([expect.stringContaining('first'), expect.stringContaining('second')])
  })
})

describe('the Applied label', () => {
  it('shows "Applied" and keeps the stored value', () => {
    expect(APPLIED_STATUS).toBe('applied_manually')
    expect(jobStatusLabel('applied_manually')).toBe('Applied')
    expect(statusFilterLabel('applied_manually')).toBe('Applied')
    expect(statusFilterLabel('applied')).toBe('Applied')
    expect(activeFilterChips({ status: 'applied_manually' }).find((c) => c.key === 'status').label).toBe('Status: Applied')
    // Applied ads are not in the Active list (owner decision 2026-12-09), so the Job inventory has no Applied row (Application performance counts them).
    expect(inventoryFigures({ figures: {}, stats: { applied_manually: 3 } }).some((r) => r.label === 'Applied')).toBe(false)
  })
  it('is a teal tag, not the amber warning colour', async () => {
    await mount(createElement(Badge, { variant: 'applied' }, 'Applied'))
    const cls = container.querySelector('span').className
    expect(cls).toContain('teal')
    expect(cls).not.toContain('amber')
    expect(cls).toContain('dark:')
  })
})

describe('the Jobs screen while a run is going', () => {
  afterEach(() => { vi.doUnmock('../../src/modules/jobs/useRescrapeRun') })
  it('shows the run as a persistent toast with a Pipeline link, and no inline banner', async () => {
    vi.useRealTimers()
    viewport(true)
    vi.doMock('../../src/modules/jobs/useRescrapeRun', () => ({
      useRescrapeRun: () => ({ start() {}, refresh() {}, view: { active: true, run: null, events: [], cancelRequested: false, incompleteCommit: null, scoringBehind: false } }),
    }))
    const rows = [storedJob('s1')]
    stubServer({ route: () => routeAnswer([routeRow('s1')]), scored: () => ({ meta: {}, jobs: rows }) })
    const screen = await mountScreen({ stored: rows })
    await settle()
    const stack = screen.container.querySelector('[data-testid="toast-stack"]')
    const run = [...stack.children].find((t) => t.textContent.includes('Run in progress'))
    expect(run).toBeTruthy()
    expect(run.querySelector('button[aria-label=Dismiss]')).toBeNull()
    expect(run.textContent).toContain('Pipeline')
    expect(screen.container.textContent).not.toContain('A run is going.')
    await screen.unmount()
  })
})
