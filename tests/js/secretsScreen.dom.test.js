// @vitest-environment jsdom
// Secrets screen (owner brief 2026-12-19): every row has its instructions, one open at a time, and a chat is connected without typing a chat id,
// only through Confirm. A flow left unfinished cancels its pairing.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import SecretsPanel from '../../src/components/settings/SecretsPanel.jsx'

vi.mock('../../src/context/ToastContext', () => ({ Notify: ({ children, when }) => (when ? children : null) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const unset = { set: false, source: null, last4: null }
const calls = []
const json = (data) => Promise.resolve({ ok: true, status: 200, json: async () => data })
let pairingState

function fakeFetch(url, init = {}) {
  calls.push(`${init.method ?? 'GET'} ${url}`)
  if (url === '/api/secrets') return json({ ai: { openai: unset, openrouter: unset, claude: unset, gemini: unset }, linkedin: unset, telegram: { set: false } })
  if (url === '/api/telegram/pairing') return json({ ok: true, sessionId: 'a'.repeat(32), bot: 'holo_test_bot', link: 'https://t.me/holo_test_bot?start=abc', command: '/start abc', remainingSeconds: 300 })
  if (url.startsWith('/api/telegram/pairing/')) return json(pairingState)
  return json({ ok: true })
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('walks the instructions and the connection flow', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(createElement(SecretsPanel)))

  const click = async (element) => act(async () => element.click())
  const button = (label, within = container) => [...within.querySelectorAll('button')].find((b) => b.textContent === label)
  const rows = [...container.querySelectorAll('[data-secret]')]
  expect(rows.map((r) => r.dataset.secret)).toEqual(['openai', 'openrouter', 'claude', 'gemini', 'telegram', 'linkedin'])
  expect(container.querySelector('[data-help]')).toBeNull()
  for (const row of rows) {
    await click(row.querySelector('button[aria-expanded]'))
    expect([...container.querySelectorAll('[data-help]')].map((p) => p.dataset.help)).toEqual([row.dataset.secret])
    expect(row.querySelector('[data-help] a').href).toMatch(/^https:\/\//)
  }

  const telegram = rows[4]
  await click(button('Set up', telegram))
  expect(telegram.querySelectorAll('input')).toHaveLength(1) // the token only, never a chat id
  const input = telegram.querySelector('input')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '123456789:typed')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  pairingState = { ok: true, state: 'found', remainingSeconds: 200, destination: { username: 'owner_name', chat: '••••3456' } }
  await click(button('Continue', telegram))
  expect(telegram.querySelector('a[href^="https://t.me/holo_test_bot"]')).not.toBeNull()
  await act(async () => vi.advanceTimersByTimeAsync(2000))
  expect(telegram.textContent).toContain('Telegram chat found')
  expect(calls.filter((c) => c.endsWith('/confirm'))).toHaveLength(0)

  await act(async () => root.unmount()) // left without confirming
  expect(calls.at(-1)).toBe(`DELETE /api/telegram/pairing/${'a'.repeat(32)}`)
  container.remove()
})
