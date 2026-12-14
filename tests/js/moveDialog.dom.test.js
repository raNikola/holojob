// @vitest-environment jsdom
// The card's Move dialog (owner brief 2026-12-14): Interview asks for the round in the same dialog and cannot be confirmed without it.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MoveDialog from '../../src/components/applications/MoveDialog.jsx'
import { defaultSettings } from '../../src/modules/applications/stageRegistry.js'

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
const pick = (value) => act(async () => { q(`input[name="move-target"][value="${value}"]`).click() })
const submit = () => q('button[type="submit"]')

const settings = defaultSettings()
settings.stages.work.push({ key: 'interview', label: 'Interview', retired: false })

describe('the Move dialog', () => {
  const open = (card = { appId: 'a1', company: 'Acme', column: 'applied' }) => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    act(() => root.render(createElement(MoveDialog, { card, settings, onConfirm, onCancel })))
    return { onConfirm, onCancel }
  }

  it('is titled with the company, starts on the first option and stays off until something is chosen', () => {
    open()
    expect(q('#move-dialog-title').textContent).toBe('Move Acme')
    expect(document.activeElement).toBe(q('input[name="move-target"]'))
    expect(submit().disabled).toBe(true)
  })

  it('a plain stage or an outcome confirms at once, with no round', async () => {
    const { onConfirm } = open()
    expect(q('#move-round-name')).toBeNull()
    await pick('tech')
    expect(submit().disabled).toBe(false)
    await act(async () => { submit().click() })
    expect(onConfirm).toHaveBeenCalledWith('tech', null)
    await pick('outcome:position_closed')
    expect(q('#move-round-name')).toBeNull()
    expect(submit().disabled).toBe(false)
  })

  it('Interview shows the round fields here and stays off until both the name and the date and time are given', async () => {
    const { onConfirm } = open()
    await pick('interview')
    expect(submit().disabled).toBe(true)
    await change(q('#move-round-name'), 'Technical')
    expect(submit().disabled).toBe(true)
    await change(q('#move-round-at'), '2026-12-20T14:30')
    expect(submit().disabled).toBe(false)
    await act(async () => { submit().click() })
    expect(onConfirm).toHaveBeenCalledWith('interview', { name: 'Technical', at: '2026-12-20T14:30' })
  })

  it('Cancel changes nothing', async () => {
    const { onConfirm, onCancel } = open()
    await pick('interview')
    await act(async () => { [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click() })
    expect(onCancel).toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
