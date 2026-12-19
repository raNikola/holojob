/**
 * Connecting a Telegram chat (docs/plans/secrets-screen.md): a one-time code, a poll that runs only while it waits, and the owner's confirmation.
 * One pairing at a time, held in memory only, so a restart cancels it. Nothing here logs.
 *
 * States: waiting -> found -> connected, or -> cancelled / expired / failed. The candidate token and the code are dropped on leaving waiting / found.
 */

import crypto from 'node:crypto'
import * as telegramApi from './api.js'
import { sendTelegram } from '../notify-telegram.js'
import { BOT_TOKEN, getTelegramCredential, setPendingSecretSource, setTelegramSecret } from '../secret-store.js'
import { PAIRED_MESSAGE, TELEGRAM_TEXTS } from '../../src/modules/telegram/texts.js'

export const CODE_LIFETIME_MS = 5 * 60_000
export const POLL_SECONDS = 20
export const RETRY_MS = 2_000

/** A chat id or token tail as the screen shows it. */
const masked = (value) => `••••${String(value).slice(-4)}`

const sameText = (a, b) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

/** The chat of the message that answers this code, or null. Only a private chat, only exactly `/start <code>`. */
function pairedChat(update, code) {
  const message = update?.message
  if (message?.chat?.type !== 'private' || typeof message.text !== 'string' || !Number.isSafeInteger(message.chat.id)) return null
  return sameText(message.text, `/start ${code}`) ? message.chat : null
}

export function createPairingService({
  api = telegramApi, send = sendTelegram, credential = getTelegramCredential, save = setTelegramSecret, fetchImpl, now = Date.now,
  lifetimeMs = CODE_LIFETIME_MS, pollSeconds = POLL_SECONDS, retryMs = RETRY_MS,
} = {}) {
  let current = null // the one pairing
  const options = (signal) => ({ fetchImpl, signal })
  const live = (session) => current === session && (session.state === 'waiting' || session.state === 'found')

  function end(session, state, message) {
    clearTimeout(session.expiry)
    session.controller.abort()
    Object.assign(session, { state, message, token: null, code: null, chat: null, unreachable: false })
  }

  function expireIfDue(session) {
    if (live(session) && now() >= session.expiresAt) end(session, 'expired', TELEGRAM_TEXTS.expired)
  }

  const pause = (signal) => new Promise((resolve) => {
    const timer = setTimeout(resolve, retryMs)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })

  async function found(session, chat) {
    const chatId = String(chat.id)
    const sent = await send(PAIRED_MESSAGE, { credential: () => ({ botToken: session.token, chatId }), ...(fetchImpl ? { fetchImpl } : {}) })
    if (!live(session)) return
    if (!sent.ok) return end(session, 'failed', TELEGRAM_TEXTS.test)
    Object.assign(session, { state: 'found', chat: { id: chatId, username: chat.username || null }, code: null, unreachable: false })
  }

  async function poll(session) {
    let offset
    while (live(session) && session.state === 'waiting') {
      const answer = await api.getUpdates(session.token, { offset, seconds: pollSeconds }, options(session.controller.signal))
      expireIfDue(session)
      if (!live(session)) return
      if (!answer.ok) {
        if (answer.reason === 'token') return end(session, 'failed', TELEGRAM_TEXTS.token)
        if (answer.reason === 'conflict') {
          // Telegram says 409 both for a second reader and for a webhook set meanwhile.
          const hook = await api.getWebhookInfo(session.token, options(session.controller.signal))
          if (!live(session)) return
          return end(session, 'failed', hook.ok && hook.result?.url ? TELEGRAM_TEXTS.webhook : TELEGRAM_TEXTS.conflict)
        }
        session.unreachable = true
        await pause(session.controller.signal)
        continue
      }
      session.unreachable = false
      for (const update of Array.isArray(answer.result) ? answer.result : []) {
        if (Number.isSafeInteger(update?.update_id)) offset = update.update_id + 1
        const chat = pairedChat(update, session.code)
        if (chat) return found(session, chat)
      }
    }
  }

  setPendingSecretSource(() => (current?.token ? [current.token, current.token.split(':')[1]] : []))

  return {
    /** Checks the token with Telegram and starts waiting. `reuseToken` takes the connected bot's token (Change chat). */
    async start({ botToken, reuseToken } = {}) {
      const token = reuseToken === true ? credential()?.botToken : String(botToken ?? '').trim()
      if (!token || !BOT_TOKEN.test(token)) return { ok: false, error: TELEGRAM_TEXTS.token }
      const me = await api.getMe(token, options())
      if (!me.ok) return { ok: false, error: TELEGRAM_TEXTS[me.reason === 'token' ? 'token' : 'network'] }
      const username = me.result?.username
      if (typeof username !== 'string' || !/^\w{3,64}$/.test(username)) return { ok: false, error: TELEGRAM_TEXTS.network }
      const hook = await api.getWebhookInfo(token, options())
      if (!hook.ok) return { ok: false, error: TELEGRAM_TEXTS.network }
      if (hook.result?.url) return { ok: false, error: TELEGRAM_TEXTS.webhook }

      if (current && live(current)) end(current, 'cancelled', TELEGRAM_TEXTS.cancelled)
      const session = {
        id: crypto.randomBytes(16).toString('hex'),
        code: crypto.randomBytes(32).toString('base64url'),
        token, username, state: 'waiting', message: null, chat: null, unreachable: false,
        expiresAt: now() + lifetimeMs,
        controller: new AbortController(),
      }
      session.expiry = setTimeout(() => { if (live(session)) end(session, 'expired', TELEGRAM_TEXTS.expired) }, lifetimeMs)
      session.expiry.unref?.()
      current = session
      session.done = poll(session).catch(() => { if (live(session)) end(session, 'failed', TELEGRAM_TEXTS.network) })
      return {
        ok: true,
        sessionId: session.id,
        bot: username,
        link: `https://t.me/${username}?start=${session.code}`,
        command: `/start ${session.code}`,
        remainingSeconds: Math.round(lifetimeMs / 1000),
      }
    },

    status(sessionId) {
      const session = current?.id === sessionId ? current : null
      if (!session) return { state: 'expired', message: TELEGRAM_TEXTS.expired } // unknown: a restart, or a newer pairing
      expireIfDue(session)
      return {
        state: session.state,
        bot: session.username,
        remainingSeconds: live(session) ? Math.max(0, Math.ceil((session.expiresAt - now()) / 1000)) : 0,
        message: session.unreachable ? TELEGRAM_TEXTS.network : session.message,
        ...(session.chat ? { destination: { username: session.chat.username, chat: masked(session.chat.id) } } : {}),
      }
    },

    /** Writes the found chat. Anything else than a live, found pairing is refused, and a failed write leaves the old configuration. */
    confirm(sessionId) {
      const session = current?.id === sessionId ? current : null
      if (session) expireIfDue(session)
      if (!session || session.state !== 'found') return { ok: false, error: session?.message ?? TELEGRAM_TEXTS.expired }
      try {
        save({ botToken: session.token, chatId: session.chat.id, botUsername: session.username })
      } catch {
        return { ok: false, error: TELEGRAM_TEXTS.store }
      }
      end(session, 'connected', TELEGRAM_TEXTS.connected)
      return { ok: true, message: TELEGRAM_TEXTS.connected }
    },

    cancel(sessionId) {
      const session = sessionId === undefined ? current : current?.id === sessionId ? current : null
      if (session && live(session)) end(session, 'cancelled', TELEGRAM_TEXTS.cancelled)
      return { ok: true, message: TELEGRAM_TEXTS.cancelled }
    },

    /** For the tests: settles when the poll loop has stopped. */
    idle: () => current?.done ?? Promise.resolve(),
  }
}

export const pairingService = createPairingService()
