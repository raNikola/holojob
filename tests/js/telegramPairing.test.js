// Telegram Connect (owner brief 2026-12-19): a chat is connected only by the one-time code and the owner's confirmation. Telegram is a fake fetch.
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPairingService } from '../../scripts/telegram/pairing.js'
import { handleTelegramRequest } from '../../scripts/telegram/handler.js'
import { handleSecretsRequest } from '../../scripts/secrets-handler.js'
import { exactSecretValues, getTelegramCredential, setTelegramSecret } from '../../scripts/secret-store.js'
import { useTempSecretStore } from './helpers/secretTestStore.js'

const store = useTempSecretStore()
const OLD = { botToken: '111111111:OLDoldOLDoldOLDoldOLDoldOLDold_-', chatId: '900001' }
const NEW = '222222222:NEWnewNEWnewNEWnewNEWnewNEWnew_-'
const CHAT = 700123456

let telegram // { webhook, status: { <method>: code }, updates: [...batches] }
let calls
let clock

const reply = (status, result) => ({ ok: status === 200, status, json: async () => ({ ok: status === 200, result }) })

async function fetchImpl(url, init) {
  const method = url.split('/').at(-1)
  calls.push({ method, body: JSON.parse(init.body), url })
  const status = telegram.status[method] ?? 200
  if (status !== 200) return reply(status)
  if (method === 'getMe') return reply(200, { username: 'holo_test_bot' })
  if (method === 'getWebhookInfo') return reply(200, { url: telegram.webhook })
  if (method === 'getUpdates') {
    await new Promise((r) => setTimeout(r, 1)) // the answer comes after start() has returned the code
    if (init.signal.aborted) throw new Error('aborted') // as fetch does
    if (telegram.updates.length) return reply(200, telegram.updates.shift()())
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  }
  return reply(200, {})
}

const service = (extra = {}) => createPairingService({ fetchImpl, now: () => clock, retryMs: 1, ...extra })
/** The next getUpdates answers with these messages; the code is read when it is asked, after start() has made it. */
const arrives = (...messages) => telegram.updates.push(() => messages.map((m, i) => ({ update_id: 10 + i, message: m() })))
const message = (text, chat = { id: CHAT, type: 'private', username: 'owner_name' }) => () => ({ text: typeof text === 'function' ? text() : text, chat })
const until = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 2)); expect(check()).toBeTruthy() }

beforeEach(() => {
  telegram = { webhook: '', status: {}, updates: [] }
  calls = []
  clock = 1_000_000
  fs.rmSync(path.join(store.dir, 'telegram.json'), { force: true })
  setTelegramSecret(OLD)
})
afterEach(() => vi.useRealTimers())

describe('pairing', () => {
  it('connects only the private chat that sends the code, and only after confirmation', async () => {
    const pairing = service()
    let command
    arrives(message('/start wrong-code'), message(() => command, { id: -100, type: 'group' }), message(() => `${command} x`), message('hello'))
    arrives(message(() => command))
    const started = await pairing.start({ botToken: NEW })
    command = started.command
    expect(started.link).toBe(`https://t.me/holo_test_bot?start=${command.split(' ')[1]}`)
    expect(command.split(' ')[1]).toMatch(/^[A-Za-z0-9_-]{32,64}$/)
    expect(exactSecretValues()).toContain(NEW)
    await pairing.idle()

    const status = pairing.status(started.sessionId)
    expect(status.state).toBe('found')
    expect(status.destination).toEqual({ username: 'owner_name', chat: '••••3456' })
    expect(getTelegramCredential()).toEqual(OLD) // nothing written yet
    const sent = calls.filter((c) => c.method === 'sendMessage')
    expect(sent.map((c) => c.body.chat_id)).toEqual([String(CHAT)])

    expect(pairing.confirm(started.sessionId).ok).toBe(true)
    expect(getTelegramCredential()).toEqual({ botToken: NEW, chatId: String(CHAT) })
    expect(pairing.confirm(started.sessionId).ok).toBe(false) // the code is spent
    expect(JSON.stringify([started, status, pairing.status(started.sessionId)])).not.toContain('NEWnew')
  })

  it('ignores a code of an earlier pairing, and a new pairing cancels the earlier one', async () => {
    const pairing = service()
    const first = await pairing.start({ botToken: NEW })
    const second = await pairing.start({ botToken: NEW })
    expect(second.command).not.toBe(first.command)
    expect(pairing.status(first.sessionId).state).toBe('expired')
    expect(pairing.confirm(first.sessionId).ok).toBe(false)
    pairing.cancel(second.sessionId)
  })

  it('expires after five minutes, also between finding the chat and confirming it', async () => {
    const pairing = service()
    let command
    arrives(message(() => command))
    const started = await pairing.start({ botToken: NEW })
    command = started.command
    await pairing.idle()
    clock += 5 * 60_000
    expect(pairing.confirm(started.sessionId).ok).toBe(false)
    expect(pairing.status(started.sessionId).state).toBe('expired')
    expect(getTelegramCredential()).toEqual(OLD)
    expect(exactSecretValues()).not.toContain(NEW)
  })

  it('stops polling on cancel, and a restarted server knows nothing of the pairing', async () => {
    const pairing = service()
    const started = await pairing.start({ botToken: NEW })
    await until(() => calls.some((c) => c.method === 'getUpdates'))
    expect(service().status(started.sessionId).state).toBe('expired')
    expect(service().confirm(started.sessionId).ok).toBe(false)
    pairing.cancel(started.sessionId)
    await pairing.idle()
    const after = calls.length
    await new Promise((r) => setTimeout(r, 20))
    expect(calls.length).toBe(after)
    expect(pairing.status(started.sessionId).state).toBe('cancelled')
    expect(getTelegramCredential()).toEqual(OLD)
  })

  it('refuses a webhook without removing it, and reports another reader of the bot', async () => {
    telegram.webhook = 'https://elsewhere.example/hook'
    expect(await service().start({ botToken: NEW })).toEqual({ ok: false, error: expect.stringContaining('webhook') })
    telegram.webhook = ''
    telegram.status.getUpdates = 409
    const pairing = service()
    const started = await pairing.start({ botToken: NEW })
    await pairing.idle()
    expect(pairing.status(started.sessionId)).toMatchObject({ state: 'failed', message: expect.stringContaining('another application') })
    expect(calls.map((c) => c.method)).not.toContain('deleteWebhook')
    expect(getTelegramCredential()).toEqual(OLD)
  })

  it('keeps the old configuration when the token is refused or the test message fails', async () => {
    telegram.status.getMe = 401
    expect((await service().start({ botToken: NEW })).ok).toBe(false)
    telegram.status = { sendMessage: 403 }
    const pairing = service()
    let command
    arrives(message(() => command))
    const started = await pairing.start({ botToken: NEW })
    command = started.command
    await pairing.idle()
    expect(pairing.status(started.sessionId).state).toBe('failed')
    expect(pairing.confirm(started.sessionId).ok).toBe(false)
    expect(getTelegramCredential()).toEqual(OLD)
  })

  it('changes the chat of the connected bot with the stored token', async () => {
    const pairing = service()
    const started = await pairing.start({ reuseToken: true })
    expect(calls[0].url).toContain(OLD.botToken)
    expect(JSON.stringify(started)).not.toContain('OLDold')
    pairing.cancel(started.sessionId)
  })
})

async function http(handler, method, url, body, deps) {
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url, headers: {} })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = text; this.writableEnded = true } }
  await handler(req, res, deps)
  return { status: res.statusCode, text: res.body }
}

describe('routes', () => {
  it('cannot store a chat by hand, and no answer holds a token', async () => {
    const put = await http(handleSecretsRequest, 'PUT', '/api/secrets/telegram', { botToken: NEW, chatId: '1' })
    expect(put.status).toBe(405)
    expect(getTelegramCredential()).toEqual(OLD)

    const pairing = service()
    const started = await http(handleTelegramRequest, 'POST', '/api/telegram/pairing', { botToken: NEW }, { pairing })
    const id = JSON.parse(started.text).sessionId
    const answers = [
      started,
      await http(handleTelegramRequest, 'GET', `/api/telegram/pairing/${id}`, null, { pairing }),
      await http(handleTelegramRequest, 'POST', `/api/telegram/pairing/${id}/confirm`, {}, { pairing }),
      await http(handleTelegramRequest, 'DELETE', `/api/telegram/pairing/${id}`, null, { pairing }),
      await http(handleTelegramRequest, 'GET', '/api/telegram/bot', null, { lookUp: async () => ({ ok: true, result: { username: 'old_bot' } }) }),
    ]
    expect(answers.map((a) => a.status)).toEqual([200, 200, 409, 200, 200])
    for (const a of answers) for (const secret of ['OLDold', 'NEWnew', OLD.chatId]) expect(a.text).not.toContain(secret)
  })
})
