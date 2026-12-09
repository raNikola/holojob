// @vitest-environment jsdom
// The waits (owner brief 2026-12-09): a neutral loading text outside demo mode, and a loader that appears only when a wait is real.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDelayedFlag } from '../../src/hooks/useDelayedFlag.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.useRealTimers()
  vi.resetModules()
  vi.doUnmock('../../src/hooks/useAppConfig')
})

async function render(element) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(element) })
}

describe('the start-up text', () => {
  async function gateText(demoMode) {
    vi.resetModules()
    vi.doMock('../../src/hooks/useAppConfig', () => ({ useAppConfig: () => ({ demoMode, loading: true }) }))
    const { default: Gate } = await import('../../src/components/demo/DemoBootstrapGate.jsx')
    const { ProfileProvider } = await import('../../src/context/ProfileContext.jsx')
    await render(createElement(ProfileProvider, null, createElement(Gate, null, createElement('p', null, 'app'))))
    return container.textContent
  }

  it('is a neutral "Loading…" outside demo mode', async () => {
    const text = await gateText(false)
    expect(text).toContain('Loading…')
    expect(text).not.toMatch(/Alex Dev|demo/i)
  })

  it('names the demo only when demo mode is on', async () => {
    expect(await gateText(true)).toContain('Loading Alex Dev demo…')
  })
})

describe('useDelayedFlag', () => {
  function Probe({ flag }) {
    return createElement('span', { 'data-shown': String(useDelayedFlag(flag, 150)) })
  }
  const shown = () => container.querySelector('span').dataset.shown

  it('stays false for a wait shorter than the delay (no flicker) and turns true for a longer one', async () => {
    vi.useFakeTimers()
    await render(createElement(Probe, { flag: false }))
    await act(async () => { root.render(createElement(Probe, { flag: true })) })
    await act(async () => { vi.advanceTimersByTime(100) })
    expect(shown()).toBe('false')
    await act(async () => { root.render(createElement(Probe, { flag: false })) }) // answered after 100 ms
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(shown()).toBe('false')
    await act(async () => { root.render(createElement(Probe, { flag: true })) })
    await act(async () => { vi.advanceTimersByTime(160) })
    expect(shown()).toBe('true')
    await act(async () => { root.render(createElement(Probe, { flag: false })) })
    expect(shown()).toBe('false') // gone at once when the wait ends
  })
})
