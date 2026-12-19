// @vitest-environment jsdom
// A section of Settings that crashes while rendering says so in its own place; it never blanks the screen (owner bug 2026-12-19).
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import SettingsHome from '../../src/components/settings/SettingsHome.jsx'

vi.mock('../../src/components/settings/NotificationsPanel.jsx', () => ({ default: () => { throw new RangeError('Invalid time value') } }))
vi.mock('../../src/context/ProfileContext', () => ({ useProfile: () => ({ profile: {}, updateProfile() {} }) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('keeps the other sections and the category list when one section throws', async () => {
  vi.stubGlobal('fetch', () => new Promise(() => {})) // every other panel stays loading
  const container = document.createElement('div')
  const uncaught = []
  const root = createRoot(container, { onUncaughtError: (e) => uncaught.push(e), onCaughtError: () => {} })
  await act(async () => { root.render(createElement(SettingsHome)) })
  expect(uncaught).toEqual([])
  const section = (id) => container.querySelector(`[data-settings-section="${id}"]`)
  expect(section('notifications').textContent).toContain('Notifications could not be shown')
  expect(section('clear-local-data').textContent).toContain('Clear all local data')
  expect(container.querySelector('nav[aria-label="Settings categories"]')).not.toBeNull()
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
