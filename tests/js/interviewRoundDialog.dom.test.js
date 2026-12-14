// @vitest-environment jsdom
// The round dialog (owner decision 2026-12-14): the name is a dropdown, Custom shows a text box; name and date and time are both required.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InterviewRoundDialog from '../../src/components/applications/InterviewRoundDialog.jsx'
import { MAX_ROUND_NAME, ROUND_NAMES } from '../../src/modules/applications/interviewRounds.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let container
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const q = (sel) => document.body.querySelector(sel)
const change = (el, value) => act(async () => {
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const submit = () => document.body.querySelector('button[type="submit"]')

describe('the round dialog', () => {
  const open = (onConfirm = vi.fn()) => {
    act(() => root.render(createElement(InterviewRoundDialog, { title: 'First interview round', confirmLabel: 'Move', onConfirm, onCancel: vi.fn() })))
    return onConfirm
  }

  it('offers the five names and Custom; Custom (and only Custom) shows a text box limited to the name length', async () => {
    open()
    const options = [...document.body.querySelectorAll('select option')].map((o) => o.textContent)
    expect(options).toEqual(['Choose a round…', ...ROUND_NAMES, 'Custom'])
    expect(q('#interview-round-custom')).toBeNull()
    await change(q('#interview-round-name'), 'Technical')
    expect(q('#interview-round-custom')).toBeNull()
    await change(q('#interview-round-name'), 'Custom')
    expect(q('#interview-round-custom').getAttribute('maxlength')).toBe(String(MAX_ROUND_NAME))
  })

  it('stays disabled until both the name and the date and time are given, then confirms with the trimmed name', async () => {
    const onConfirm = open()
    expect(submit().disabled).toBe(true)
    await change(q('#interview-round-at'), '2026-10-20T14:30') // a past time is fine; the name is still missing
    expect(submit().disabled).toBe(true)
    await change(q('#interview-round-name'), 'Custom')
    await change(q('#interview-round-custom'), '   ')
    expect(submit().disabled).toBe(true)
    await change(q('#interview-round-custom'), '  Panel with the CEO  ')
    expect(submit().disabled).toBe(false)
    await act(async () => { submit().click() })
    expect(onConfirm).toHaveBeenCalledWith({ name: 'Panel with the CEO', at: '2026-10-20T14:30' })
  })

  it('a dropdown name confirms as it is', async () => {
    const onConfirm = open()
    await change(q('#interview-round-name'), 'CTO/CEO')
    await change(q('#interview-round-at'), '2026-12-01T09:00')
    await act(async () => { submit().click() })
    expect(onConfirm).toHaveBeenCalledWith({ name: 'CTO/CEO', at: '2026-12-01T09:00' })
  })
})
