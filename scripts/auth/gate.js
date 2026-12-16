/**
 * The one enforcement point (docs/plans/auth.md 4.6): runs right after the request guard and before every handler. Default deny: a request that is not on the exact public list
 * (access.js) needs a live session, else 401. Nothing behind the gate ever sees an unauthenticated request.
 *
 *   no account yet        401 { error: 'setup_required' }  (the app stays locked; the first account is made only by the owner's script)
 *   account store down    503 { error: 'auth_unavailable' } (fail closed)
 *   no / bad / expired / revoked session, or a cookie that came over insecure HTTP: 401 { error: 'auth_required' }
 *   cookie + state-changing request without an allowed Origin and without Sec-Fetch-Site: same-origin: 403 { error: 'csrf' }
 *
 * Also: every /api answer is `Cache-Control: no-store` (private data is not kept by a shared browser or a proxy).
 */
import { sendJson } from '../api/http.js'
import { isPublicRoute } from './access.js'
import { describeRequest } from './request-info.js'
import { hasSessionCookie, resolveSession } from './service.js'
import { AuthUnavailable, authDb, getAccount } from './store.js'

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Answers the request itself when it must not go on. Returns true when it did. On success `req.auth = { sessionId, device }` and `req.client` is set. */
export function authGate(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const method = req.method ?? 'GET'
  const url = req.url?.split('?')[0] ?? ''
  const info = describeRequest(req)
  req.client = info

  const h = req.headers ?? {}
  if (STATE_CHANGING.has(method) && hasSessionCookie(h.cookie) && h.origin === undefined && String(h['sec-fetch-site'] ?? '').toLowerCase() !== 'same-origin') {
    sendJson(res, 403, { error: 'csrf' }) // a browser always sends one of the two on a same-site write; a request without either is not the app
    return true
  }
  if (isPublicRoute(method, url)) return false

  try {
    if (!getAccount(authDb())) {
      sendJson(res, 401, { error: 'setup_required' })
      return true
    }
    const session = resolveSession(req, info)
    if (!session) {
      sendJson(res, 401, { error: 'auth_required' })
      return true
    }
    req.auth = { sessionId: session.id, device: session.device }
    return false
  } catch (err) {
    if (err instanceof AuthUnavailable) {
      sendJson(res, 503, { error: 'auth_unavailable' })
      return true
    }
    throw err
  }
}
