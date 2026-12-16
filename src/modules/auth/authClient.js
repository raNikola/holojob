/**
 * The browser side of sign-in (docs/plans/auth.md 4.9). Every call is a same-origin fetch; the session cookie is HttpOnly, so nothing here can read or keep it.
 * No password or answer is stored anywhere in the browser. Answers are small objects: { ok, error?, retryAfter? }.
 */

export const SESSION_ENDED_EVENT = 'holojob:session-ended'

async function send(method, url, body) {
  try {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
    let data = null
    try { data = await res.json() } catch { /* no body */ }
    return { ok: res.ok, status: res.status, data, retryAfter: Number(res.headers?.get?.('Retry-After')) || null }
  } catch {
    return { ok: false, status: 0, data: null, retryAfter: null }
  }
}

/** { state: 'ready' | 'login' | 'setup' | 'unavailable' | 'offline' }: what the page may show. */
export async function fetchAuthStatus() {
  const r = await send('GET', '/api/auth/status')
  if (r.status === 0 || !r.data) return { state: 'offline' }
  if (r.data.unavailable) return { state: 'unavailable' }
  if (r.data.setup) return { state: 'setup' }
  return { state: r.data.authenticated ? 'ready' : 'login' }
}

/** The message the owner sees for a sign-in that did not work. Fixed text: nothing the server sent is shown. */
export function loginMessage(result) {
  const code = result.data?.error
  if (code === 'invalid_credentials') return 'The username or the password is wrong.'
  if (code === 'too_many_attempts') return `Too many attempts. Try again in ${result.retryAfter ?? 'a few'} seconds.`
  if (code === 'https_required') return 'Signing in needs a secure (HTTPS) connection. Open the app through its HTTPS address.'
  if (code === 'busy') return 'The server is busy. Try again in a moment.'
  if (code === 'setup_required') return 'There is no account yet.'
  if (code === 'auth_unavailable') return 'The account store is not available. The server needs its database migrated.'
  if (result.status === 0) return 'The server could not be reached.'
  return 'Signing in did not work.'
}

export const signIn = (username, password) => send('POST', '/api/auth/login', { username, password })
export const signOut = () => send('POST', '/api/auth/logout', {})
export const fetchSessions = () => send('GET', '/api/auth/session')
export const changePassword = (current, next) => send('POST', '/api/auth/password', { current, next })
export const revokeOtherSessions = () => send('POST', '/api/auth/sessions/revoke', { others: true })
export const revokeSession = (id) => send('POST', '/api/auth/sessions/revoke', { id })

export function passwordChangeMessage(result) {
  const code = result.data?.error
  if (result.ok) return null
  if (code === 'wrong_password') return 'The current password is wrong.'
  if (code === 'weak_password') return typeof result.data?.message === 'string' ? result.data.message : 'That new password is too weak.'
  if (code === 'too_many_attempts') return `Too many attempts. Try again in ${result.retryAfter ?? 'a few'} seconds.`
  if (code === 'busy') return 'The server is busy. Try again in a moment.'
  return 'The password was not changed.'
}
