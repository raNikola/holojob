// @vitest-environment jsdom
// The page box (owner decision 2026-12-09): every screen sits in one centered box set at the shell, and the screens that need the whole width opt out through ONE flag.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AppShell from '../../src/components/layout/AppShell.jsx'
import { SHELL_BOX_CLASS, useFullWidth } from '../../src/components/layout/ShellWidth.jsx'
import { VIEWS } from '../../src/modules/appNavigation.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
function Wide() {
  useFullWidth()
  return createElement('p', null, 'wide screen')
}
const mount = async (child) => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(AppShell, { activeView: VIEWS.PROFILE, onNavigate: () => {} }, child)) })
}
const box = () => container.querySelector('[data-shell-box]')

afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks() })

describe('the shell box', () => {
  it('holds a screen in a centered box of max-w-6xl (1152 px) by default', async () => {
    await mount(createElement('p', null, 'a screen'))
    expect(box().getAttribute('data-shell-box')).toBe('boxed')
    for (const word of SHELL_BOX_CLASS.split(' ')) expect(box().classList.contains(word)).toBe(true)
    expect(box().classList.contains('max-w-6xl')).toBe(true)
    expect(box().classList.contains('mx-auto')).toBe(true)
  })

  it('a screen that calls useFullWidth() gets the whole width, and the box is back when it leaves', async () => {
    await mount(createElement(Wide))
    expect(box().getAttribute('data-shell-box')).toBe('full')
    expect(box().classList.contains('max-w-6xl')).toBe(false)
    await act(async () => { root.render(createElement(AppShell, { activeView: VIEWS.PROFILE, onNavigate: () => {} }, createElement('p', null, 'other'))) })
    expect(box().getAttribute('data-shell-box')).toBe('boxed')
  })

  it('only the Jobs list and Applications opt out: no other screen file calls useFullWidth', async () => {
    const { execSync } = await import('node:child_process')
    const files = execSync("grep -rl 'useFullWidth()' src/components", { encoding: 'utf-8' }).split('\n').filter(Boolean).filter((f) => !f.endsWith('ShellWidth.jsx')).sort()
    expect(files).toEqual(['src/components/applications/ApplicationHome.jsx', 'src/components/jobs/JobsListTab.jsx'])
  })
})
