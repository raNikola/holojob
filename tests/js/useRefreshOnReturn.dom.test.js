// @vitest-environment jsdom
// The tab that comes back: one read after a while away, none for a short look away, none while hidden, none when disabled.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRefreshOnReturn } from '../../src/hooks/useRefreshOnReturn.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
let clock
const setVisibility = (state) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}
async function mount(onReturn, options = {}) {
  clock = 1_000_000
  function Probe() {
    useRefreshOnReturn(onReturn, { now: () => clock, ...options })
    return null
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(Probe)) })
}
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = null
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

describe('useRefreshOnReturn', () => {
  it('reads once when the tab returns after a minute or more, and not for a short look away', async () => {
    const onReturn = vi.fn()
    await mount(onReturn)
    setVisibility('hidden')
    clock += 30_000
    setVisibility('visible')
    expect(onReturn).not.toHaveBeenCalled()
    setVisibility('hidden')
    clock += 5 * 60_000
    expect(onReturn).not.toHaveBeenCalled() // still hidden: nothing is read in the background
    setVisibility('visible')
    expect(onReturn).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    expect(onReturn).toHaveBeenCalledTimes(1) // a second "visible" with no hiding between is not a return
  })
  it('does nothing when disabled (no API, demo data)', async () => {
    const onReturn = vi.fn()
    await mount(onReturn, { enabled: false })
    setVisibility('hidden')
    clock += 10 * 60_000
    setVisibility('visible')
    expect(onReturn).not.toHaveBeenCalled()
  })
})
