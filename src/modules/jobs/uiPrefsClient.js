/**
 * The Jobs list's filters live on the server (owner decision 2026-12-16: the browser keeps no preference or business data, only a disposable cache).
 * Read once at page load; a change is saved after a short pause (the last one wins, one write in flight). A failed save is not retried by itself and is not shown as an
 * error: a filter is not the owner's data, the next change saves again, and the page keeps the filters in memory meanwhile.
 */
import { ensureApiAvailable } from '../../utils/apiAvailability.js'

const SAVE_DELAY_MS = 600
let rev = null
let timer = null
let waiting = null
let sending = false

async function call(method, body) {
  if (!(await ensureApiAvailable())) throw new Error('no api')
  const res = await globalThis.fetch('/api/ui-prefs', { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(json.error || `Request failed (${res.status})`), { status: res.status, current: json.current })
  return json
}

/** The saved filters, or null (none saved, or the server cannot say). */
export async function loadJobsFilters() {
  try {
    const answer = await call('GET')
    rev = answer.rev
    return answer.prefs?.jobsFilters ?? null
  } catch {
    return null
  }
}

async function flush() {
  if (sending || !waiting) return
  sending = true
  const filters = waiting
  waiting = null
  try {
    if (rev === null) rev = (await call('GET')).rev
    rev = (await call('PUT', { prefs: { jobsFilters: filters }, baseRev: rev })).rev
  } catch (e) {
    if (e.status === 409 && e.current) { rev = e.current.rev; waiting = waiting ?? filters } // someone saved meanwhile: ours is the newer choice
    else rev = null
  } finally {
    sending = false
    if (waiting) schedule()
  }
}

function schedule() {
  clearTimeout(timer)
  timer = setTimeout(flush, SAVE_DELAY_MS)
}

/** Saves these filters after a pause; a later call replaces an earlier one that has not gone out yet. */
export function saveJobsFilters(filters) {
  waiting = filters
  schedule()
}

/** For tests. */
export function resetUiPrefsClient() {
  clearTimeout(timer)
  rev = null
  waiting = null
  sending = false
}
