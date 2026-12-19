/**
 * Sending one Telegram message through the Bot API (benchmark: ApplyPack src/notifier.ts `deliverTelegram`, src/notify/telegram-check.ts).
 *
 * The bot token is part of the request URL, so nothing that could quote it leaves this module: no error message, no reply body, no URL, no log line.
 * A failure is one of the fixed reasons below. Plain text only (no parse_mode): the messages are counts.
 */

import { getTelegramCredential } from './secret-store.js'

const API = 'https://api.telegram.org'
export const TIMEOUT_MS = 10_000

export const FAILURE_WORDS = {
  not_set_up: 'Telegram is not connected (Settings, Secrets).',
  token: 'Telegram refused the bot token.',
  chat: 'Telegram refused the chat: make sure you have started the bot, or change the chat (Settings, Secrets).',
  telegram: 'Telegram did not accept the message.',
  network: 'Telegram could not be reached.',
  timeout: 'Telegram did not answer in time.',
}

/** As ApplyPack's telegramFailure: 401 and 404 are the token, 400 and 403 on sending are the chat, anything else is Telegram's. */
function reasonOfStatus(status) {
  if (status === 401 || status === 404) return 'token'
  if (status === 400 || status === 403) return 'chat'
  return 'telegram'
}

/** { ok: true } or { ok: false, reason }. Never throws. */
export async function sendTelegram(text, { fetchImpl = globalThis.fetch, credential = getTelegramCredential, timeoutMs = TIMEOUT_MS } = {}) {
  let timer
  try {
    const secret = credential()
    if (!secret) return { ok: false, reason: 'not_set_up' }
    const controller = new AbortController()
    timer = setTimeout(() => controller.abort(), timeoutMs)
    let response
    try {
      response = await fetchImpl(`${API}/bot${secret.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: secret.chatId, text, disable_web_page_preview: true }),
        redirect: 'error',
        signal: controller.signal,
      })
    } catch {
      return { ok: false, reason: controller.signal.aborted ? 'timeout' : 'network' }
    }
    return response.ok ? { ok: true } : { ok: false, reason: reasonOfStatus(response.status) }
  } catch {
    return { ok: false, reason: 'telegram' }
  } finally {
    clearTimeout(timer)
  }
}
