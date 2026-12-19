// @vitest-environment jsdom
// A render error outside Settings must not blank the app (owner brief 2026-12-19).
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import AppErrorBoundary from '../../src/components/ui/AppErrorBoundary.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const Broken = () => { throw new RangeError('salary 12345 of a private record') }
const Fine = () => createElement('p', null, 'another screen')

it('shows a fixed message with a reload button, and starts clean under another key', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const reload = vi.fn()
  const root = createRoot(container, { onCaughtError: () => {} })
  const show = (key, child) => act(async () => root.render(createElement(AppErrorBoundary, { key, onReload: reload }, createElement(child))))

  await show('jobs', Broken)
  expect(container.textContent).toContain('This screen could not be shown')
  expect(container.textContent).not.toContain('salary')
  await act(async () => container.querySelector('button').click())
  expect(reload).toHaveBeenCalledOnce()

  await show('cvs', Fine)
  expect(container.textContent).toBe('another screen')
  await act(async () => root.unmount())
  container.remove()
})
