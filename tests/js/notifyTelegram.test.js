// The Telegram token and chat id: stored privately, never told back, and no failure of a send carries them. A fake fetch only: nothing leaves the machine.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeSecrets, getTelegramCredential, redactSecrets, setSecretsRoot, setTelegramSecret, clearTelegramSecret } from '../../scripts/secret-store.js'
import { sendTelegram } from '../../scripts/notify-telegram.js'

const TOKEN = '123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOpp'
const CHAT = '-1001234567890'
let dir
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-telegram-'))
  setSecretsRoot(dir)
})
afterEach(() => {
  setSecretsRoot()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the Telegram secret', () => {
  it('is stored mode 600, described by last 4 only, masked everywhere and removable', () => {
    setTelegramSecret({ botToken: TOKEN, chatId: CHAT })
    expect(fs.statSync(path.join(dir, 'telegram.json')).mode & 0o777).toBe(0o600)
    const told = JSON.stringify(describeSecrets())
    expect(told).not.toContain(TOKEN)
    expect(told).not.toContain(CHAT)
    expect(redactSecrets(`x ${TOKEN} y ${CHAT}`)).toBe('x [secret] y [secret]')
    clearTelegramSecret()
    expect(getTelegramCredential()).toBeNull()
  })

  it('refuses a value that would change the request address, without quoting it', () => {
    for (const bad of [{ botToken: '1/../x', chatId: CHAT }, { botToken: TOKEN, chatId: 'a b' }]) {
      expect(() => setTelegramSecret(bad)).toThrow(/must/)
      expect(getTelegramCredential()).toBeNull()
    }
  })
})

describe('sending', () => {
  const credential = () => ({ botToken: TOKEN, chatId: CHAT })

  it('posts the text to the Bot API and nothing else', async () => {
    const calls = []
    expect(await sendTelegram('New matches: 2', { credential, fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 } } })).toEqual({ ok: true })
    expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`)
    expect(JSON.parse(calls[0].init.body)).toEqual({ chat_id: CHAT, text: 'New matches: 2', disable_web_page_preview: true })
  })

  it('answers a fixed reason for every failure and never throws or quotes the reply', async () => {
    const cases = [
      [async () => ({ ok: false, status: 401 }), 'token'],
      [async () => ({ ok: false, status: 403 }), 'chat'],
      [async () => ({ ok: false, status: 502 }), 'telegram'],
      [async (url) => { throw new Error(`cannot reach ${url}`) }, 'network'],
      [(_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), 'timeout'],
    ]
    for (const [fetchImpl, reason] of cases) expect(await sendTelegram('x', { credential, fetchImpl, timeoutMs: 20 })).toEqual({ ok: false, reason })
    expect(await sendTelegram('x', { credential: () => null, fetchImpl: () => { throw new Error('no call') } })).toEqual({ ok: false, reason: 'not_set_up' })
  })
})
