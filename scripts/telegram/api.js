/**
 * The three Bot API reads a pairing needs: getMe, getWebhookInfo, getUpdates (sending stays in notify-telegram.js).
 *
 * The bot token is part of the URL, so nothing that could quote it leaves this module: no error message, reply body, URL or log line.
 * A failure is { ok: false, reason } with reason 'token' | 'conflict' | 'network'.
 */

const API = 'https://api.telegram.org'
export const TIMEOUT_MS = 10_000

async function call(method, token, body, { fetchImpl = globalThis.fetch, signal, timeoutMs = TIMEOUT_MS }) {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), timeoutMs)
  try {
    const response = await fetchImpl(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
    })
    if (response.status === 401 || response.status === 404) return { ok: false, reason: 'token' }
    if (response.status === 409) return { ok: false, reason: 'conflict' }
    const answer = response.ok ? await response.json() : null
    return answer?.ok === true ? { ok: true, result: answer.result } : { ok: false, reason: 'network' }
  } catch {
    return { ok: false, reason: 'network' }
  } finally {
    clearTimeout(timer)
  }
}

export const getMe = (token, options = {}) => call('getMe', token, {}, options)

export const getWebhookInfo = (token, options = {}) => call('getWebhookInfo', token, {}, options)

/** A long poll of `seconds`; the request's own timeout is longer than that. */
export const getUpdates = (token, { offset, seconds }, options = {}) => call(
  'getUpdates', token,
  { timeout: seconds, allowed_updates: ['message'], ...(offset === undefined ? {} : { offset }) },
  { timeoutMs: seconds * 1000 + TIMEOUT_MS, ...options },
)
