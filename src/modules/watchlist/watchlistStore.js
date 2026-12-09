// The company watchlist as the browser sees it (scripts/watchlist-handler.js is the master; the browser keeps no copy beyond this session's read).
// A star toggles a company by its name; the server computes the key and a company is matched here by the same key (companyKey.js).
import { companyKey } from './companyKey.js'

let state = { status: 'idle', companies: [], error: null }
let keys = new Set()
let inflight = null
const listeners = new Set()

export const getWatchlist = () => state
export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(next) {
  state = next
  keys = new Set(next.companies.map((c) => c.key))
  for (const listener of listeners) listener()
}
/** For tests. */
export function resetWatchlist() {
  state = { status: 'idle', companies: [], error: null }
  keys = new Set()
  inflight = null
}

async function request(method, url, body, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok && data.ok !== false, data }
  } catch (e) {
    return { ok: false, data: { error: e.message } }
  }
}

const failure = (data) => data?.errors?.join('; ') || data?.error || 'The watchlist could not be reached.'

function apply(result) {
  if (result.ok) {
    publish({ status: 'ready', companies: result.data.companies || [], error: null })
    return { ok: true }
  }
  publish({ ...state, status: state.status === 'idle' ? 'error' : state.status, error: failure(result.data) })
  return { ok: false, message: failure(result.data) }
}

/** One read at a time: a list mounts a star on every row, and all of them ask at once; they share the one request. */
export function refreshWatchlist(fetchImpl) {
  if (!inflight) {
    inflight = request('GET', '/api/watchlist', undefined, fetchImpl).then(apply).finally(() => { inflight = null })
  }
  return inflight
}
export async function followCompany(name, fetchImpl) {
  const result = await request('POST', '/api/watchlist/add', { name }, fetchImpl)
  const done = apply(result)
  return done.ok ? { ok: true, key: result.data.key } : done
}
export async function unfollowCompany(key, fetchImpl) {
  return apply(await request('POST', '/api/watchlist/remove', { key }, fetchImpl))
}
/** Looks up the LinkedIn id and the boards: a slow call (several public requests), made only on the owner's click. */
export async function resolveCompany(key, fetchImpl) {
  return apply(await request('POST', '/api/watchlist/resolve', { key }, fetchImpl))
}

/** Asks the stored boards again: one public request per board, no LinkedIn request and no AI call. Records their health. */
export async function reprobeCompany(key, fetchImpl) {
  return apply(await request('POST', '/api/watchlist/reprobe', { key }, fetchImpl))
}

/** Whether a company name is on the watchlist (by key, so spellings agree). */
export const isWatched = (name) => keys.has(companyKey(name))
export const keyOf = (name) => companyKey(name)
