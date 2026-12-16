// A real sign-in for tests that drive the API through the gate (docs/plans/auth.md section 8). No bypass: the account and the session are made by the real store on the test's own data folder,
// the request carries the real cookie, and the gate checks it like any other. `signedIn(handler)` wraps handleApiRoutes: the request gets the cookie, a direct-localhost peer and, for a write
// without an Origin, `Sec-Fetch-Site: same-origin` (what a browser sends). A request that sets its own cookie header, or `x-test-anonymous`, is left as it is.
import path from 'node:path'
import { beforeEach } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { createAccount, hashToken, insertSession, newToken } from '../../../scripts/auth/store.js'
import { COOKIE_NAME } from '../../../scripts/auth/service.js'

const FIXTURE_HASH = 'scrypt$1024$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' // never verified: the session is made directly
const made = new Map() // data folder -> cookie

/** The cookie header of a signed-in session on the current HOLOJOB_DATA_DIR (made once per folder). */
export function sessionCookieFor(dataDir = process.env.HOLOJOB_DATA_DIR) {
  if (made.has(dataDir)) return made.get(dataDir)
  const db = connect(path.join(dataDir, 'db', 'holojob.db'))
  db.close()
  createAccount({ username: 'owner', passwordHash: FIXTURE_HASH })
  const token = newToken()
  insertSession({ tokenHash: hashToken(token), device: 'Test on Linux' })
  const cookie = `${COOKIE_NAME}=${token}`
  made.set(dataDir, cookie)
  return cookie
}

// The account and the session are made before each test (not on its first request), so a test that watches the file system sees only what the route does.
beforeEach(() => { sessionCookieFor() })

export function signRequest(req) {
  if (req.headers?.['x-test-anonymous'] !== undefined) {
    delete req.headers['x-test-anonymous']
    return req
  }
  req.headers ??= {}
  req.headers.host ??= 'localhost'
  req.socket ??= {}
  req.socket.remoteAddress ??= '127.0.0.1'
  if (req.headers.cookie === undefined) req.headers.cookie = sessionCookieFor()
  const host = String(req.headers.host ?? 'localhost')
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && req.headers['x-forwarded-proto'] === undefined) req.headers['x-forwarded-proto'] = 'https' // a named host (a request-guard test) is a proxied one
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers.origin === undefined && req.headers['sec-fetch-site'] === undefined) req.headers['sec-fetch-site'] = 'same-origin'
  return req
}

export const signedIn = (handler) => (req, res, ...rest) => handler(signRequest(req), res, ...rest)
