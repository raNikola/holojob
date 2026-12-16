/**
 * /api routes: sign-in and sessions (docs/plans/auth.md 4.7). Four are public (see scripts/auth/access.js); the rest need a session like every other route.
 * No route creates an account or resets a password: that is the owner's script (scripts/auth-admin.js). Answers never contain a hash, a token or the request.
 */
import { readJsonObject } from '../../read-body.js'
import { sendJson } from '../http.js'
import { describeRequest } from '../../auth/request-info.js'
import { changePassword, clearedCookie, login, logout, sessionCookie, statusOf } from '../../auth/service.js'
import { listSessions, recentEvents, revokeOthers, revokeSession } from '../../auth/store.js'
import { AuthUnavailable } from '../../auth/store.js'

const AUTH_BODY_LIMIT = 4096
const noBody = { error: 'Body must be a JSON object' }

async function body(req, res) {
  try {
    return await readJsonObject(req, res, { limit: AUTH_BODY_LIMIT })
  } catch {
    if (!res.writableEnded) sendJson(res, 400, noBody)
    return null
  }
}
function send(res, result, { cookie } = {}) {
  if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter))
  if (result.token) res.setHeader('Set-Cookie', sessionCookie(result.token))
  else if (cookie) res.setHeader('Set-Cookie', cookie)
  sendJson(res, result.status, result.body)
}
const clientOf = (req) => req.client ?? describeRequest(req) // set by the gate; a direct call of handleApiRequest (tests) has none

export const authRoutes = [
  {
    id: 'auth.status',
    access: 'public',
    methods: ['GET'],
    path: '/api/auth/status',
    handle(req, res) {
      sendJson(res, 200, statusOf(req, clientOf(req)))
      return true
    },
  },
  {
    id: 'auth.login',
    access: 'public',
    methods: ['POST'],
    path: '/api/auth/login',
    async handle(req, res) {
      const input = await body(req, res)
      if (!input) return true
      send(res, await login(req, clientOf(req), { username: input.username, password: input.password }))
      return true
    },
  },
  {
    id: 'auth.logout',
    access: 'public',
    methods: ['POST'],
    path: '/api/auth/logout',
    handle(req, res) {
      try { logout(req, clientOf(req)) } catch (err) { if (!(err instanceof AuthUnavailable)) throw err }
      res.setHeader('Set-Cookie', clearedCookie())
      sendJson(res, 200, { ok: true })
      return true
    },
  },
  {
    id: 'auth.session',
    access: 'private',
    methods: ['GET'],
    path: '/api/auth/session',
    handle(req, res) {
      const sessions = listSessions().map((s) => ({ ...s, current: s.id === req.auth.sessionId }))
      sendJson(res, 200, { sessions, events: recentEvents(20) })
      return true
    },
  },
  {
    id: 'auth.password',
    access: 'private',
    methods: ['POST'],
    path: '/api/auth/password',
    async handle(req, res) {
      const input = await body(req, res)
      if (!input) return true
      send(res, await changePassword({ id: req.auth.sessionId, device: req.auth.device }, { current: input.current, next: input.next }, { clientIp: clientOf(req).clientIp }))
      return true
    },
  },
  {
    id: 'auth.revoke',
    access: 'private',
    methods: ['POST'],
    path: '/api/auth/sessions/revoke',
    async handle(req, res) {
      const input = await body(req, res)
      if (!input) return true
      if (input.others === true) {
        sendJson(res, 200, { ok: true, ended: revokeOthers(req.auth.sessionId) })
        return true
      }
      if (!Number.isInteger(input.id)) {
        sendJson(res, 400, { error: 'invalid_request' })
        return true
      }
      // Ending this very session is a logout: the cookie is cleared with the answer.
      const ended = revokeSession(input.id, input.id === req.auth.sessionId ? 'logout' : 'revoked')
      if (input.id === req.auth.sessionId) res.setHeader('Set-Cookie', clearedCookie())
      sendJson(res, 200, { ok: true, ended })
      return true
    },
  },
]
