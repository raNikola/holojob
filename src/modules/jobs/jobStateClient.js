/**
 * The browser's side of data/jobs/job-state.json (Wave 6 j; scripts/job-state-store.js is the master).
 *
 * Reading never writes: the server's statuses and Keep flags are laid over the job list for display (`withServerState`), and
 * nothing is written to the browser by a load. A status or Keep flag that exists only in this browser stays visible, and `pendingRows`
 * counts it until the owner exports the browser state and confirms the import (Settings). A status change is written to the
 * server first; a failed write changes nothing.
 */

import { ensureApiAvailable } from '../../utils/apiAvailability.js'
import { jobMatchKey } from './jobStorage.js'

export class JobStateError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

// `pending`: what the owner just asked for and the server has not yet confirmed or the list has not yet been read again, by match key: `{ status?, keep? }`. It is
// shown on the row at once (the icon switches), and taken off when the write failed (the icon rolls back) or when the list has been read again with the new state.
const IDLE = { status: 'idle', doc: null, sha256: null, error: null, pending: {} }
let state = IDLE
const listeners = new Set()
let inflight = null

export const getJobState = () => state
export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(next) {
  state = next
  for (const listener of listeners) listener()
}
/** For tests. */
export function resetJobState() {
  state = IDLE
  inflight = null
}

async function request(method, url, body) {
  if (!(await ensureApiAvailable())) throw new JobStateError(0, 'Job statuses need the local API server')
  const res = await globalThis.fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    const { error, ...extra } = payload
    throw new JobStateError(res.status, error || `Request failed (${res.status})`, extra)
  }
  return payload
}

export function refreshJobState() {
  if (inflight) return inflight
  if (state.status !== 'ready') publish({ ...state, status: 'loading', error: null })
  inflight = (async () => {
    try {
      const { doc, sha256 } = await request('GET', '/api/jobs/state')
      if (!(state.status === 'ready' && state.sha256 === sha256)) publish({ ...state, status: 'ready', doc, sha256, error: null })
    } catch (e) {
      publish({ ...state, status: 'error', error: e.message })
    } finally {
      inflight = null
    }
    return state
  })()
  return inflight
}

// --- pure ---------------------------------------------------------------------------------------

/** The rows sent to the server: ids and flags only (never a title, note or text). */
export function rowsFromJobs(jobs) {
  return (jobs ?? [])
    .filter((job) => job?.jobId)
    .map((job) => ({ jobId: job.jobId, key: jobMatchKey(job), status: job.status || 'new', keep: job.keptByUser === true, offList: job.offList === true }))
}

/** The jobs as shown: the server's status and Keep win where it has an entry; every other row keeps its local values. Saves nothing. */
export function withServerState(jobs, doc) {
  if (!doc?.jobs) return jobs
  return jobs.map((job) => {
    const entry = doc.jobs[jobMatchKey(job)]
    if (!entry) return job
    return { ...job, status: entry.status, ...(entry.keep ? { keptByUser: true } : {}) }
  })
}

/** Browser rows with a status or Keep the server does not hold (or holds differently): what an import would add or contest. */
export function pendingRows(jobs, doc) {
  if (!doc?.jobs) return []
  return rowsFromJobs(jobs).filter((row) => {
    const acted = row.keep || (row.status !== 'new')
    if (!acted) return false
    const entry = doc.jobs[row.key]
    if (!entry) return true
    const status = row.status === 'applied_manually' ? 'new' : row.status
    return entry.status !== status || entry.keep !== row.keep
  })
}

export const PENDING_NOTICE = (count) => `${count} status${count === 1 ? '' : 'es'} or Keep flag${count === 1 ? ' is' : 's are'} only in this browser, not on the server yet. They stay visible here. Settings > Data & backups > Data migration: export them, then import.`

/**
 * The rows with the owner's pending change laid over them (nothing is stored). A status shows as that status; Keep shows as a kept ad (so the "Keep this ad" icon goes);
 * Saved and Keep rows carry `protectedAd`, as the list route will say once it has read the new state. Rows with no pending change are returned as they are.
 */
export function withPending(rows, pending) {
  const keys = Object.keys(pending ?? {})
  if (!rows || !keys.length) return rows
  return rows.map((row) => {
    const change = pending[jobMatchKey(row)]
    if (!change) return row
    const next = { ...row }
    if (change.status !== undefined) next.status = change.status
    if (change.keep === true) { next.keptByUser = true; next.serverOnly = false }
    if (next.status === 'saved' || next.keptByUser === true) next.protectedAd = true
    return next
  })
}

/** Show a change on the row now, before the server has answered. */
export function markPending(job, patch) {
  const key = jobMatchKey(job)
  publish({ ...state, pending: { ...state.pending, [key]: { ...state.pending?.[key], ...patch } } })
}

const FORGET_AFTER_MS = 60 * 1000

/**
 * The write was accepted: the change stays on the row until a list read made AFTER it has arrived (`settlePending` with a newer revision). Not until a promise settles: a read
 * that a newer one replaces (the owner switched view while the list was being made again) would otherwise drop the change and show the old row. A minute at most, whatever happens.
 */
export function confirmPending(job, revision) {
  const key = jobMatchKey(job)
  if (!state.pending?.[key]) return
  publish({ ...state, pending: { ...state.pending, [key]: { ...state.pending[key], confirmed: true, after: revision ?? null } } })
  setTimeout(() => {
    if (!state.pending?.[key]) return
    const { [key]: _gone, ...rest } = state.pending
    publish({ ...state, pending: rest })
  }, FORGET_AFTER_MS)
}

/** A list read has arrived with this revision: every confirmed change made against another revision is in it, so its overlay is no longer needed. */
export function settlePending(revision) {
  const keys = Object.keys(state.pending ?? {}).filter((key) => state.pending[key].confirmed && state.pending[key].after !== revision)
  if (!keys.length) return
  publish({ ...state, pending: Object.fromEntries(Object.entries(state.pending).filter(([key]) => !keys.includes(key))) })
}

/** Take a pending change off (the write failed, or the list has been read again). */
export function clearPending(job) {
  const key = jobMatchKey(job)
  if (!state.pending?.[key]) return
  const { [key]: _gone, ...rest } = state.pending
  publish({ ...state, pending: rest })
}

// --- writes -------------------------------------------------------------------------------------

/**
 * Write a status (or Keep) change to the server. Resolves after the server's answer and updates the cache; rejects, changing
 * nothing, on any failure. A stale answer (409) refreshes the cache and rejects, so the owner sees the current value.
 */
export async function writeJobState(job, patch, { optimistic = false } = {}) {
  // `optimistic`: the row shows the change at once. A failed write takes it off again (the icon rolls back); a written one stays until the caller has read the list again (`clearPending`).
  if (optimistic) markPending(job, patch)
  try {
    const key = jobMatchKey(job)
    // The precondition is this ad's entry as the cache holds it (null: none yet), not the whole file: a click on another ad does not make this one stale.
    const result = await request('POST', '/api/jobs/state', { key, jobId: job.jobId, patch, ...(state.doc ? { baseEntry: state.doc.jobs?.[key] ?? null } : {}) })
    publish({ ...state, status: 'ready', doc: { ...(state.doc ?? { version: 1, updatedAt: null, jobs: {} }), jobs: { ...(state.doc?.jobs ?? {}), [jobMatchKey(job)]: result.entry } }, sha256: result.sha256, error: null })
    return result
  } catch (e) {
    if (optimistic) clearPending(job)
    if (e.status === 409) await refreshJobState()
    throw e
  }
}

/**
 * The same status for many ads in one request (`jobs` are rows with a title/url, or only `{ jobId, key }`). Resolves after the server's answer
 * and updates the cache; rejects, changing nothing, on any failure. Writes nothing in the browser.
 */
export async function writeJobStates(jobs, patch) {
  const items = jobs.map((job) => {
    const key = job.key ?? jobMatchKey(job)
    return { key, jobId: job.jobId, ...(state.doc ? { base: state.doc.jobs?.[key] ?? null } : {}) }
  })
  try {
    const result = await request('POST', '/api/jobs/state/batch', { items, patch })
    publish({ ...state, status: 'ready', doc: { ...(state.doc ?? { version: 1, updatedAt: null, jobs: {} }), jobs: { ...(state.doc?.jobs ?? {}), ...result.entries } }, sha256: result.sha256, error: null })
    return result
  } catch (e) {
    if (e.status === 409) await refreshJobState()
    throw e
  }
}

/** Export the browser's statuses and Keep flags to a private file on the server. Writes nothing else. */
export const exportBrowserState = (jobs) => request('POST', '/api/jobs/state/browser-export', { rows: rowsFromJobs(jobs) })
export const previewJobStateImport = (jobs) => request('POST', '/api/jobs/state/import/preview', { rows: rowsFromJobs(jobs) })
export async function runJobStateImport(jobs, previewSha) {
  const result = await request('POST', '/api/jobs/state/import', { rows: rowsFromJobs(jobs), confirm: true, previewSha })
  await refreshJobState()
  return result
}
