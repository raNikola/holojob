/**
 * One place that notices an ended session (docs/plans/auth.md 4.9, D11). Wraps `fetch` once: a 401 `auth_required` answer to a same-origin /api request
 * (the sign-in routes excepted: a wrong password is not an ended session) dispatches SESSION_ENDED_EVENT. The answer is returned unchanged, so the calling code
 * still sees a 401 and treats it as any failed request. The 33 call sites are not edited.
 */
import { SESSION_ENDED_EVENT } from './authClient.js'

const OWN = new Set(['/api/auth/login', '/api/auth/logout', '/api/auth/status'])

function pathOf(input) {
  const text = typeof input === 'string' ? input : input?.url ?? ''
  if (text.startsWith('/')) return text.split('?')[0]
  try {
    const url = new URL(text, globalThis.location?.href)
    return url.origin === globalThis.location?.origin ? url.pathname : null
  } catch {
    return null
  }
}

export function installAuthFetch(target = globalThis) {
  if (target.fetch?.__authWrapped) return
  const original = target.fetch.bind(target)
  const wrapped = async (input, init) => {
    const res = await original(input, init)
    if (res.status === 401) {
      const path = pathOf(input)
      if (path?.startsWith('/api/') && !OWN.has(path)) {
        const body = await res.clone().json().catch(() => null)
        if (body?.error === 'auth_required' || body?.error === 'setup_required') target.dispatchEvent?.(new Event(SESSION_ENDED_EVENT))
      }
    }
    return res
  }
  wrapped.__authWrapped = true
  target.fetch = wrapped
}
