// @vitest-environment jsdom
// The Pipeline tab's run buttons (owner brief 2026-12-09): four buttons that never change their label or leave, a status line beside them while a run is going,
// Cancel enabled only then, and no source choice (a run uses the Settings switches).
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PipelineActions from '../../src/components/jobs/PipelineActions.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
const LABELS = ['Run full pipeline', 'Process pending jobs', 'Recalculate scores', 'Cancel run']

function stubFetch() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    const body = String(url).includes('cancel') ? { ok: true, result: 'cancel_requested' } : { settings: { runLimitUsd: 2, runLimitAds: 300 } }
    return { ok: true, status: String(url).includes('cancel') ? 202 : 200, json: async () => body }
  }))
  return calls
}

async function mount(props = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  const base = { busy: false, running: '', runningSource: '', cancel: { runId: 'r1', enabled: false, requested: false }, onRunFull: vi.fn(), onProcessPending: vi.fn(), onRecalculate: vi.fn() }
  const render = async (next) => { await act(async () => { root.render(createElement(PipelineActions, { ...base, ...props, ...next })) }) }
  await render({})
  await act(async () => { await Promise.resolve() })
  const buttons = () => [...container.querySelectorAll('button')].map((b) => b.textContent.trim())
  const button = (pattern) => [...container.querySelectorAll('button')].find((b) => pattern.test(b.textContent))
  const click = async (el) => { await act(async () => { el.click() }) }
  return { render, button, buttons, click, text: () => container.textContent, spinning: () => container.querySelector('svg.animate-spin') !== null, base: { ...base, ...props } }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})

describe('the run buttons', () => {
  it('start the runs with no source choice, and show no checkbox at all', async () => {
    stubFetch()
    const screen = await mount()
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(0)
    expect(container.textContent).not.toMatch(/Sources for this run/)
    await screen.click(screen.button(/Run full pipeline/))
    await screen.click(screen.button(/Process pending jobs/))
    await screen.click(screen.button(/Recalculate scores/))
    expect(screen.base.onRunFull).toHaveBeenCalledTimes(1)
    expect(screen.base.onRunFull.mock.calls[0]).toEqual([])
    expect(screen.base.onProcessPending).toHaveBeenCalledWith()
    expect(screen.base.onRecalculate).toHaveBeenCalledTimes(1)
  })

  it('show the limits Settings holds, read only, with a way to Settings', async () => {
    stubFetch()
    const screen = await mount()
    expect(screen.text()).toContain('300 ads')
    expect(screen.text()).toContain('$2')
    expect(screen.button(/Settings, AI budget/)).toBeTruthy()
    expect(container.querySelectorAll('input[type="number"]').length).toBe(0)
  })

  it('keep the same four buttons with the same labels in every state, and none is replaced by "Running…"', async () => {
    stubFetch()
    const screen = await mount()
    const idle = screen.buttons().filter((label) => LABELS.includes(label))
    expect(idle).toEqual(LABELS)
    for (const running of ['full', 'pending', 'score']) {
      await screen.render({ running, runningSource: 'LinkedIn', cancel: { runId: 'r1', enabled: running !== 'score', requested: false } })
      expect(screen.buttons().filter((label) => LABELS.includes(label))).toEqual(LABELS)
      expect(screen.text()).not.toMatch(/Running…/)
    }
  })

  it('with no run: no spinner, the three run buttons enabled, Cancel disabled', async () => {
    stubFetch()
    const screen = await mount()
    expect(screen.spinning()).toBe(false)
    for (const pattern of [/Run full pipeline/, /Process pending jobs/, /Recalculate scores/]) expect(screen.button(pattern).disabled).toBe(false)
    expect(screen.button(/Cancel run/).disabled).toBe(true)
  })

  it('while a run is going: spinner and a status line with the run type and source, run buttons disabled, Cancel enabled', async () => {
    stubFetch()
    const screen = await mount({ running: 'full', runningSource: 'LinkedIn', cancel: { runId: 'r1', enabled: true, requested: false } })
    expect(screen.spinning()).toBe(true)
    expect(screen.text()).toContain('Run full pipeline is running: reading LinkedIn')
    for (const pattern of [/Run full pipeline/, /Process pending jobs/, /Recalculate scores/]) expect(screen.button(pattern).disabled).toBe(true)
    expect(screen.button(/Cancel run/).disabled).toBe(false)
    await screen.render({ running: 'pending', runningSource: '' })
    expect(screen.text()).toContain('Process pending jobs is running')
  })

  it('Recalculate scores runs locally and cannot be cancelled: Cancel stays disabled', async () => {
    stubFetch()
    const screen = await mount({ running: 'score', cancel: { runId: undefined, enabled: false, requested: false } })
    expect(screen.text()).toContain('Recalculate scores is running')
    expect(screen.button(/Cancel run/).disabled).toBe(true)
  })

  it('Cancel asks first and sends the cancel once', async () => {
    const calls = stubFetch()
    const screen = await mount({ running: 'full', cancel: { runId: 'r1', enabled: true, requested: false } })
    await screen.click(screen.button(/Cancel run/))
    expect(calls.some((c) => /cancel/.test(c.url))).toBe(false) // nothing sent before the confirm
    await screen.click(screen.button(/Yes, cancel the run/))
    expect(calls.filter((c) => /cancel/.test(c.url))).toHaveLength(1)
    expect(screen.text()).toContain('Cancel requested. The run stops at its next safe point.') // only that: nothing says it has stopped
    expect(screen.text()).not.toMatch(/has stopped/)
    expect(screen.button(/Cancel run/).disabled).toBe(true) // not offered again once a cancel is on file
  })

  it('a double click on the confirm sends one request', async () => {
    const calls = stubFetch()
    const screen = await mount({ running: 'full', cancel: { runId: 'r1', enabled: true, requested: false } })
    await screen.click(screen.button(/Cancel run/))
    const yes = screen.button(/Yes, cancel the run/)
    await act(async () => { yes.click(); yes.click() })
    expect(calls.filter((c) => /cancel/.test(c.url))).toHaveLength(1)
  })

  it('says what the server said when nothing was requested, and a refusal in red words, writing nothing to the browser', async () => {
    const write = vi.spyOn(Storage.prototype, 'setItem')
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).includes('cancel')
      ? { ok: false, status: 409, json: async () => ({ ok: false, result: 'not_cancellable', message: 'Only a Re-scrape can be cancelled. Nothing changed.' }) }
      : { ok: true, status: 200, json: async () => ({ settings: {} }) })))
    const screen = await mount({ running: 'full', cancel: { runId: 'r1', enabled: true, requested: false } })
    await screen.click(screen.button(/Cancel run/))
    await screen.click(screen.button(/Yes, cancel the run/))
    expect(screen.text()).toContain('Only a Re-scrape can be cancelled. Nothing changed.')
    expect(write).not.toHaveBeenCalled()
  })
})
