// The muted companies as the browser sees them (scripts/mutes-handler.js and python/job_discovery/company_mutes.py are the master; no copy is kept beyond this
// session's read). Muting hides a company's unprotected ads from the Active list and leaves them out of the paid steps; no ad's status changes, Unmute restores everything.
import { companyKey } from '../watchlist/companyKey.js'

let state = { status: 'idle', muted: [], error: null }
let keys = new Set()
let inflight = null
const listeners = new Set()

export const getMutes = () => state
export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(next) {
  state = next
  keys = new Set(next.muted.map((m) => m.key))
  for (const listener of listeners) listener()
}
/** For tests. */
export function resetMutes() {
  state = { status: 'idle', muted: [], error: null }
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

const failure = (data) => data?.errors?.join('; ') || data?.error || 'The muted companies could not be reached.'

function apply(result) {
  if (result.ok) {
    publish({ status: 'ready', muted: result.data.muted || [], error: null })
    return { ok: true }
  }
  publish({ ...state, status: state.status === 'idle' ? 'error' : state.status, error: failure(result.data) })
  return { ok: false, message: failure(result.data) }
}

/** One read at a time, shared by every button that mounts. */
export function refreshMutes(fetchImpl) {
  if (!inflight) inflight = request('GET', '/api/mutes', undefined, fetchImpl).then(apply).finally(() => { inflight = null })
  return inflight
}
export async function muteCompany(name, fetchImpl) {
  return apply(await request('POST', '/api/mutes/mute', { name }, fetchImpl))
}
export async function unmuteCompany(key, fetchImpl) {
  return apply(await request('POST', '/api/mutes/unmute', { key }, fetchImpl))
}

/** The Set of muted company keys, for `composeJobList` (`mutedKeys`). */
export const mutedKeySet = () => keys
/** Whether a company name is muted (by key, so spellings agree). */
export const isMuted = (name) => keys.has(companyKey(name))
export const keyOf = (name) => companyKey(name)

// What a feed writes when it names no employer (python/job_discovery/company_mutes.py PLACEHOLDERS, the authority): such a name is no company, so no mute is offered for it.
const PLACEHOLDERS = new Set(['unknown', 'yc startup', 'unspecified', 'not named', 'n a', 'none', 'confidential', 'anonymous'])
export const canMute = (name) => { const key = companyKey(name); return key !== '' && !PLACEHOLDERS.has(key) }
