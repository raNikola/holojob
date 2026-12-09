// @vitest-environment jsdom
// The Pipeline tab's run buttons (owner brief 2026-12-09): the source choice is for one run, is cleared when it starts, and writes nothing to Settings.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PipelineActions from '../../src/components/jobs/PipelineActions.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const BOARDS = [
  { name: 'jobspy', optIn: false, active: true, inStandardRun: true },
  { name: 'infostud', optIn: false, active: true, inStandardRun: true },
  { name: 'lever', optIn: false, active: false, inStandardRun: true },
]
let root
let container

function stubFetch() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    const body = url === '/api/sources' ? { boards: BOARDS } : { settings: { runLimitUsd: 2, runLimitAds: 300 } }
    return { ok: true, status: 200, json: async () => body }
  }))
  return calls
}

async function mount(props) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(PipelineActions, { busy: false, running: '', runningSource: '', ...props })) })
  await act(async () => { await Promise.resolve() })
  const box = (pattern) => [...container.querySelectorAll('label')].find((l) => pattern.test(l.textContent))?.querySelector('input')
  const button = (pattern) => [...container.querySelectorAll('button')].find((b) => pattern.test(b.textContent))
  const click = async (el) => { await act(async () => { el.click() }) }
  return { box, button, click, text: () => container.textContent }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})

describe('the run buttons', () => {
  it('start a full run with the unticked sources left out, clear the choice, and never write the Settings switches', async () => {
    const calls = stubFetch()
    const onRunFull = vi.fn()
    const screen = await mount({ onRunFull, onProcessPending: vi.fn(), onRecalculate: vi.fn() })
    expect(screen.box(/LinkedIn/).checked).toBe(true)
    expect(screen.box(/lever/).disabled).toBe(true) // switched off in Settings: shown, not changeable here
    await screen.click(screen.box(/LinkedIn/))
    await screen.click(screen.button(/Run full pipeline/))
    expect(onRunFull).toHaveBeenCalledWith(['jobspy'])
    expect(screen.box(/LinkedIn/).checked).toBe(true) // "this time" means one run
    await screen.click(screen.button(/Run full pipeline/))
    expect(onRunFull).toHaveBeenLastCalledWith([])
    expect(calls.some((c) => c.method !== 'GET')).toBe(false)
  })

  it('show the limits Settings holds, read only, with a way to Settings', async () => {
    stubFetch()
    const screen = await mount({ onRunFull: vi.fn(), onProcessPending: vi.fn(), onRecalculate: vi.fn() })
    expect(screen.text()).toContain('300 ads')
    expect(screen.text()).toContain('$2')
    expect(screen.button(/Settings, AI budget/)).toBeTruthy()
    expect(container.querySelectorAll('input[type="number"]').length).toBe(0)
  })

  it('start Process pending jobs and Recalculate scores with no source choice', async () => {
    stubFetch()
    const onProcessPending = vi.fn()
    const onRecalculate = vi.fn()
    const screen = await mount({ onRunFull: vi.fn(), onProcessPending, onRecalculate })
    await screen.click(screen.button(/Process pending jobs/))
    await screen.click(screen.button(/Recalculate scores/))
    expect(onProcessPending).toHaveBeenCalledWith()
    expect(onRecalculate).toHaveBeenCalledTimes(1)
  })

  it('are all disabled while a run is going', async () => {
    stubFetch()
    const screen = await mount({ running: 'pending', onRunFull: vi.fn(), onProcessPending: vi.fn(), onRecalculate: vi.fn() })
    for (const pattern of [/Run full pipeline/, /Running/, /Recalculate scores/]) expect(screen.button(pattern).disabled).toBe(true)
  })
})
