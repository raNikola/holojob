/**
 * Routes of Settings, Notifications. Behind the request guard like every /api route.
 *
 *   GET  /api/notifications           { ok, notifications, fixed, deliveries: { <channel>: [...] }, ready: { <channel>: bool } }
 *   PUT  /api/notifications           { notifications, fixed }   save both; 400 with the fields at fault
 *   POST /api/notifications/preview   { query }                  -> { ok, total, waiting }   "Matches now: N"
 *   POST /api/notifications/test      { channel }                -> { ok, outcome, reason }  "Send test"
 *
 * No route returns a secret, and no answer holds an ad: the preview is two numbers.
 */

import { listMatches } from './job-list.js'
import { notifyService } from './notify-service.js'
import { cleanQuery, readConfig, readState, saveConfig, updateState } from './notify-store.js'
import { readJsonObject } from './read-body.js'
import { describeSecrets } from './secret-store.js'
import { CHANNELS } from '../src/modules/notifications/model.js'

const MAX_BODY = 256 * 1024
const BASE = '/api/notifications'
const METHODS = { [BASE]: ['GET', 'PUT'], [`${BASE}/preview`]: ['POST'], [`${BASE}/test`]: ['POST'] }

function send(res, status, data) {
  if (res.writableEnded) return // read-body.js has already answered 413
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

const answer = () => ({ ok: true, ...readConfig(), deliveries: readState().deliveries, ready: { telegram: describeSecrets().telegram.set } })

/** The sets and timer claims of notifications that no longer exist go with them. */
function forgetRemoved(notifications) {
  const ids = new Set(notifications.map((n) => n.id))
  updateState((state) => {
    for (const key of Object.keys(state.sets)) if (!ids.has(key.split(':')[0])) delete state.sets[key]
  })
}

/** Returns true when it answered the request. `deps` are for the tests. */
export async function handleNotificationsRequest(req, res, deps = {}) {
  const url = req.url?.split('?')[0] ?? ''
  if (!Object.hasOwn(METHODS, url)) return false
  const { service = notifyService, matches = listMatches } = deps
  if (!METHODS[url].includes(req.method)) {
    res.setHeader('Allow', METHODS[url].join(', '))
    send(res, 405, { error: `Use ${METHODS[url].join(' or ')}` })
    return true
  }
  try {
    if (req.method === 'GET') {
      send(res, 200, answer())
      return true
    }
    let body
    try {
      body = await readJsonObject(req, res, { limit: MAX_BODY })
    } catch (e) {
      send(res, 400, { error: e.message })
      return true
    }
    if (url === BASE) {
      const saved = saveConfig(body)
      if (!saved.ok) {
        send(res, 400, { error: 'Some notifications are not valid.', errors: saved.errors })
        return true
      }
      forgetRemoved(saved.notifications)
      service.reload()
      send(res, 200, answer())
      return true
    }
    if (url === `${BASE}/preview`) {
      let query
      try {
        query = cleanQuery(body.query)
      } catch (e) {
        send(res, 400, { error: e.message })
        return true
      }
      const found = await matches(query)
      if (!found) send(res, 503, { error: 'The Jobs list could not be read.' })
      else send(res, 200, { ok: true, total: found.total, waiting: found.waiting })
      return true
    }
    if (!CHANNELS.includes(body.channel)) {
      send(res, 400, { error: 'Unknown channel' })
      return true
    }
    const result = await service.engine.test(body.channel)
    send(res, 200, { ok: result.ok, deliveries: readState().deliveries })
  } catch {
    send(res, 500, { error: 'Notifications could not be read or saved.' })
  }
  return true
}
