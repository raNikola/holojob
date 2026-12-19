/**
 * Routes of Telegram Connect. Behind the request guard and the session like every Settings handler.
 *
 *   GET    /api/telegram/bot                      { ok, username }   the connected bot's @username (null when unknown)
 *   POST   /api/telegram/pairing                  { botToken } or { reuseToken: true } -> { ok, sessionId, bot, link, command, remainingSeconds }
 *   GET    /api/telegram/pairing/<session>        { state, bot, remainingSeconds, message, destination? }
 *   POST   /api/telegram/pairing/<session>/confirm
 *   DELETE /api/telegram/pairing/<session>        cancel
 *
 * No answer holds a token or a full chat id; errors are fixed text.
 */

import { getMe } from './api.js'
import { pairingService } from './pairing.js'
import { getTelegramCredential, getTelegramBotUsername } from '../secret-store.js'
import { readJsonObject } from '../read-body.js'

const MAX_BODY = 8 * 1024
const BASE = '/api/telegram'
const SESSION = /^\/api\/telegram\/pairing\/([0-9a-f]{32})(\/confirm)?$/

function send(res, status, data) {
  if (res.writableEnded) return // read-body.js has already answered 413
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

function wrongMethod(res, allowed) {
  res.setHeader('Allow', allowed.join(', '))
  send(res, 405, { error: `Use ${allowed.join(' or ')}` })
  return true
}

// A connection made before the username was stored: asked once per token, kept in memory, never written back.
const usernames = new Map()

async function connectedUsername(lookUp) {
  const credential = getTelegramCredential()
  if (!credential) return null
  const stored = getTelegramBotUsername()
  if (stored) return stored
  if (!usernames.has(credential.botToken)) {
    const me = await lookUp(credential.botToken)
    if (!me.ok || typeof me.result?.username !== 'string') return null // asked again next time
    usernames.set(credential.botToken, me.result.username)
  }
  return usernames.get(credential.botToken)
}

/** Returns true when it answered the request. `deps` are for the tests. */
export async function handleTelegramRequest(req, res, deps = {}) {
  const url = req.url?.split('?')[0] ?? ''
  if (url !== BASE && !url.startsWith(`${BASE}/`)) return false
  const { pairing = pairingService, lookUp = getMe } = deps
  try {
    if (url === `${BASE}/bot`) {
      if (req.method !== 'GET') return wrongMethod(res, ['GET'])
      send(res, 200, { ok: true, username: await connectedUsername(lookUp) })
      return true
    }
    if (url === `${BASE}/pairing`) {
      if (req.method !== 'POST') return wrongMethod(res, ['POST'])
      let body
      try {
        body = await readJsonObject(req, res, { limit: MAX_BODY })
      } catch {
        send(res, 400, { error: 'The request could not be read.' }) // never the body, it holds the token
        return true
      }
      const started = await pairing.start({ botToken: body.botToken, reuseToken: body.reuseToken })
      send(res, started.ok ? 200 : 400, started)
      return true
    }
    const match = SESSION.exec(url)
    if (!match) {
      send(res, 404, { error: 'Not found' })
      return true
    }
    const [, sessionId, confirm] = match
    if (confirm) {
      if (req.method !== 'POST') return wrongMethod(res, ['POST'])
      const result = pairing.confirm(sessionId)
      send(res, result.ok ? 200 : 409, result)
    } else if (req.method === 'GET') {
      send(res, 200, { ok: true, ...pairing.status(sessionId) })
    } else if (req.method === 'DELETE') {
      send(res, 200, pairing.cancel(sessionId))
    } else {
      return wrongMethod(res, ['GET', 'DELETE'])
    }
  } catch {
    send(res, 500, { error: 'Telegram connection error' })
  }
  return true
}
