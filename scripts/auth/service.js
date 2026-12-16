/**
 * Sessions and sign-in (docs/plans/auth.md 4.2 to 4.5): the cookie, the login, the password change, the resolver the gate uses. Pure of HTTP details except the cookie text;
 * the routes (scripts/api/routes/auth.js) and the gate (gate.js) call it.
 *
 * The cookie is `__Host-holojob_session`: HttpOnly, Secure (always), SameSite=Strict, Path=/, no Domain. Its value is 32 random bytes (base64url); only its sha256 is stored.
 * A password or a token never appears in a return value except the one token `login` / `changePassword` hand back for the Set-Cookie line.
 */
import { getAuthPepper } from '../secret-store.js'
import {
  ABSOLUTE_MS, AuthUnavailable, TOKEN_PATTERN, authDb, findSession, getAccount, hashToken, insertSession, newToken, recordEvent, replaceHashOnly, revokeSession, setPasswordHash,
} from './store.js'
import { MAX_PASSWORD_LENGTH, ScryptBusy, hashPassword, needsRehash, normalizePassword, passwordProblem, verifyDummy, verifyPassword } from './password.js'
import { loginThrottle } from './throttle.js'
import { BusyError } from '../db/driver.js'

export const COOKIE_NAME = '__Host-holojob_session'
const MAX_USERNAME_LENGTH = 64

export const normalizeUsername = (value) => normalizePassword(value).trim().toLowerCase()

export function readCookie(header, name = COOKIE_NAME) {
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return null
}
export const hasSessionCookie = (header) => readCookie(header) !== null

export const sessionCookie = (token) => `${COOKIE_NAME}=${token}; Max-Age=${Math.floor(ABSOLUTE_MS / 1000)}; Path=/; HttpOnly; Secure; SameSite=Strict`
export const clearedCookie = () => `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`

/** "Firefox on Linux": a label for the Security screen, at most 60 characters, no raw user agent. */
export function deviceLabel(userAgent) {
  const ua = String(userAgent ?? '')
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl\//i.test(ua) ? 'curl' : 'Browser'
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iOS/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux|X11/.test(ua) ? 'Linux' : 'unknown system'
  return `${browser} on ${os}`.slice(0, 60)
}

/** Waits and tries again a few times when another process holds the write lock (the server connection waits only 100 ms). */
async function whenFree(fn, tries = 5) {
  for (let i = 0; ; i += 1) {
    try {
      return fn()
    } catch (err) {
      if (!(err instanceof BusyError) || i >= tries) throw err
      await new Promise((resolve) => setTimeout(resolve, 50 * (i + 1)))
    }
  }
}

/** The live session of this request, or null. A cookie from a request that is neither secure nor direct is ignored (a leaked cookie is useless over HTTP). May throw AuthUnavailable. */
export function resolveSession(req, info, { now = Date.now() } = {}) {
  if (!info.allowed) return null
  const token = readCookie(req.headers?.cookie)
  if (!token || !TOKEN_PATTERN.test(token)) return null
  return findSession(hashToken(token), { now })
}

/** { setup, authenticated } for GET /api/auth/status: nothing else (no username). */
export function statusOf(req, info) {
  let account
  try {
    account = getAccount(authDb())
  } catch (err) {
    if (err instanceof AuthUnavailable) return { setup: false, authenticated: false, unavailable: true }
    throw err
  }
  if (!account) return { setup: true, authenticated: false }
  let session = null
  try { session = resolveSession(req, info) } catch { /* unavailable: not authenticated */ }
  return { setup: false, authenticated: Boolean(session) }
}

const reply = (status, body, extra = {}) => ({ status, body, ...extra })
export const GENERIC_LOGIN_ERROR = { error: 'invalid_credentials' }

/**
 * The sign-in. Order matters for cost: the HTTPS rule, the throttle and the shape checks all run before any hashing; only then one scrypt (queued, bounded).
 * Returns { status, body, token?, retryAfter? }.
 */
export async function login(req, info, { username, password }, { throttle = loginThrottle, now = Date.now, log = console } = {}) {
  if (!info.allowed) {
    log.warn?.(`login refused: the request is not HTTPS and not a direct localhost connection (peer ${info.peer}${info.trustedPeer ? '' : ', not a trusted proxy'})`)
    return reply(403, { error: 'https_required' })
  }
  const wait = throttle.check(info.clientIp)
  if (!wait.ok) return reply(429, { error: 'too_many_attempts' }, { retryAfter: wait.retryAfter })
  let account
  let pepper
  try {
    account = getAccount(authDb())
    pepper = getAuthPepper()
  } catch (err) {
    if (err instanceof AuthUnavailable) return reply(503, { error: 'auth_unavailable' })
    throw err
  }
  if (!account) return reply(401, { error: 'setup_required' })
  if (!pepper) return reply(503, { error: 'auth_unavailable' })

  const shaped = typeof username === 'string' && typeof password === 'string' && username.length <= MAX_USERNAME_LENGTH && [...password].length <= MAX_PASSWORD_LENGTH
  let ok = false
  try {
    if (shaped && normalizeUsername(username) === account.username) ok = await verifyPassword(password, account.passwordHash, pepper)
    else await verifyDummy(shaped ? password : '')
  } catch (err) {
    if (err instanceof ScryptBusy) return reply(503, { error: 'busy' }, { retryAfter: 5 })
    throw err
  }
  if (!ok) {
    throttle.fail(info.clientIp)
    try { recordEvent('login_failed', null, { now: now() }) } catch { /* the answer does not depend on the log */ }
    return reply(401, GENERIC_LOGIN_ERROR)
  }
  throttle.success(info.clientIp)
  if (needsRehash(account.passwordHash)) {
    try { replaceHashOnly(await hashPassword(password, pepper)) } catch { /* the old hash still works; tried again at the next login */ }
  }
  const token = newToken()
  try {
    await whenFree(() => insertSession({ tokenHash: hashToken(token), device: deviceLabel(req.headers?.['user-agent']), now: now() }))
  } catch (err) {
    if (err instanceof BusyError) return reply(503, { error: 'auth_unavailable' })
    throw err
  }
  return reply(200, { ok: true }, { token })
}

/** Ends this session. Idempotent: no session is still a success (the cookie is cleared by the caller). */
export function logout(req, info, { now = Date.now() } = {}) {
  let session = null
  try { session = resolveSession(req, info, { now }) } catch { /* unavailable */ }
  if (session) revokeSession(session.id, 'logout', { now })
}

/** Change password for the signed-in session: others end, this one gets a new token. Returns { status, body, token? }. */
export async function changePassword(session, { current, next }, { now = Date.now, throttle = loginThrottle, clientIp = '' } = {}) {
  const wait = throttle.check(clientIp)
  if (!wait.ok) return reply(429, { error: 'too_many_attempts' }, { retryAfter: wait.retryAfter })
  const account = getAccount(authDb())
  const pepper = getAuthPepper()
  if (!account || !pepper) return reply(503, { error: 'auth_unavailable' })
  if (typeof current !== 'string' || typeof next !== 'string' || [...current].length > MAX_PASSWORD_LENGTH) return reply(400, { error: 'invalid_request' })
  const problem = passwordProblem(next, account.username)
  if (problem) return reply(400, { error: 'weak_password', message: problem })
  let ok
  try {
    ok = await verifyPassword(current, account.passwordHash, pepper)
  } catch (err) {
    if (err instanceof ScryptBusy) return reply(503, { error: 'busy' }, { retryAfter: 5 })
    throw err
  }
  if (!ok) {
    throttle.fail(clientIp)
    return reply(403, { error: 'wrong_password' })
  }
  throttle.success(clientIp)
  let passwordHash
  try {
    passwordHash = await hashPassword(next, pepper)
  } catch (err) {
    if (err instanceof ScryptBusy) return reply(503, { error: 'busy' }, { retryAfter: 5 })
    throw err
  }
  // The current session is ended too and a new one made, so the token that was on the wire before the change is dead.
  const token = newToken()
  const at = now()
  await whenFree(() => {
    setPasswordHash({ passwordHash, revoke: 'all', now: at })
    insertSession({ tokenHash: hashToken(token), device: session.device, now: at })
  })
  return reply(200, { ok: true }, { token })
}
