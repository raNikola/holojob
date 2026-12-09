// @vitest-environment jsdom
// The Jobs screen's progress line (S7c): the event list moved to the Jobs Activity tab. Cancel moved next to the run buttons (pipelineActions.dom.test.js).
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RescrapeProgress, { RescrapeEventLog } from '../../src/components/jobs/RescrapeProgress.jsx'
import { currentSource, emptyRunView } from '../../src/modules/jobs/rescrapeRun.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
const view = (over = {}, run = {}) => ({ ...emptyRunView(), run: { runId: 'abc123', status: 'running', orchestrator: 'rescrape', ...run }, active: true, ...over })
async function mount(v) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(RescrapeProgress, { view: v })) })
  const button = (pattern) => [...container.querySelectorAll('button')].find((b) => pattern.test(b.textContent))
  return { text: () => container.textContent, button, click: async (el) => { await act(async () => { el.click() }); await act(async () => { await Promise.resolve() }) } }
}
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Details moved to the Activity tab', () => {
  it('shows nothing before any run', async () => {
    const screen = await mount(emptyRunView())
    expect(screen.text()).toBe('')
  })

  it('the event log lists the latest run for the Activity tab', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const v = view({ active: false, events: [{ type: 'run_start' }, { type: 'source_start', source: 'jobspy' }, { type: 'run_end', status: 'ok' }] }, { status: 'ok' })
    await act(async () => { root.render(createElement(RescrapeEventLog, { view: v })) })
    expect(container.textContent).toContain('Run finished: ok')
    expect(container.textContent).toContain('3 events')
    expect(container.textContent).toContain('Reading LinkedIn')
  })

  it('currentSource names the source that has started and not ended', () => {
    expect(currentSource([{ type: 'source_start', source: 'a' }, { type: 'source_end', source: 'a' }, { type: 'source_start', source: 'b' }])).toBe('b')
    expect(currentSource([{ type: 'source_start', source: 'a' }, { type: 'source_end', source: 'a' }])).toBe('')
    expect(currentSource([])).toBe('')
  })
})
