/**
 * The browser's side of the owner's per-ad data (TD-02; the master is scripts/ad-owner-store.js, table `ad_owner_data`).
 *
 * Off (the server answers `enabled: false`, the default until the import is done): nothing here does anything and the browser holds the data as before.
 * On (owner decision 2026-12-16): the server is the only place a write goes. The browser holds a disposable READ CACHE of the rows (the stored list, so the screens that
 * read `loadJobs()` keep working), refreshed by the owner-data revision; it holds no write of its own and no queue. `writeOwnerFields` sends ONE ad's patch with the revision
 * this tab saw (compare-and-set), once; the cache takes the value only after the server did. A write that fails is shown with a manual Retry and what was typed is kept in
 * memory only; the Retry reads the server first (equal: done; unchanged: sent; changed by someone else: a conflict the owner decides). With the server unreachable the cached
 * view stays and writes are off. The one-time move of what only this browser holds is `previewOwnerImport` / `runOwnerImport` (Settings).
 */
import { ensureApiAvailable } from '../../utils/apiAvailability.js'
import { jobMatchKey, loadJobs, saveJobs } from './jobStorage.js'

export const OWNER_FIELDS = ['notes', 'extraLinks', 'sourceUrl', 'sourceChoice', 'outreach', 'aiInsights', 'tailoredAssets', 'keptRescoredAt']
const SERVER_KEY_MAX = 604 // `url:` / `tcl:` plus 600 characters, the server's limit

export class OwnerDataError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

const IDLE = { enabled: false, reachable: true, rows: {}, revision: null, failed: {}, error: null }
let state = IDLE
const listeners = new Set()
const chains = new Map()
const inflight = new Map() // jobId -> the fields being sent now (memory only: shown at once, gone when the server answers)

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const publish = (next) => { state = next; listeners.forEach((l) => l()) }

export const getOwnerDataState = () => state
export const ownerDataActive = () => state.enabled === true
/** Writes are possible: the server holds the data and was reachable at the last answer. Unreachable: the cached view stays, read-only. */
export const ownerDataWritable = () => state.enabled === true && state.reachable === true
export function subscribeOwnerData(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** For tests. */
export function resetOwnerData() {
  state = IDLE
  chains.clear()
}

export const pickOwnerFields = (source) => Object.fromEntries(OWNER_FIELDS.filter((f) => f in (source ?? {})).map((f) => [f, source[f]]))

// A write that did not reach the server is never silent and never queued (owner decision 2026-12-16): it is a notice with a manual Retry, and what was typed is kept in
// memory only (`state.failed`, gone with the page). Nothing is written to the browser for it, and nothing is sent again by itself: a write is compare-and-set.
//   { kind: 'not_saved', key, jobId, title }   the server could not be reached, or refused the write because the ad moved (a Retry reads it first)
//   { kind: 'conflict', key, jobId, title }    someone else changed the same field meanwhile: the owner chooses (use mine / keep the server's)
//   { kind: 'read_only' }                      the server cannot be reached: the cached view stays, writes are off until it answers
//   { kind: 'back' }                           the server answers again
const noticeListeners = new Set()
export function onOwnerNotice(listener) {
  noticeListeners.add(listener)
  return () => noticeListeners.delete(listener)
}
const notify = (notice) => noticeListeners.forEach((l) => l(notice))

async function request(method, url, body) {
  if (!(await ensureApiAvailable())) throw new OwnerDataError(0, 'The owner data needs the local API server')
  const res = await globalThis.fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    const { error, ...extra } = payload
    throw new OwnerDataError(res.status, error || `Request failed (${res.status})`, extra)
  }
  return payload
}

// THE CACHE REFRESH RULE (owner brief 2026-12-16). A server value replaces the browser's value of an ad only when (1) the server holds a row for that ad and
// (2) THIS browser's import has been verified (the server read every ad of it back). Before that, a load never changes, deletes or hides the browser's owner data;
// a browser-only ad (no server row) is never touched, and an ad with a failed write keeps what the owner typed.
const VERIFIED_KEY = 'job-dashboard-owner-import-verified'
export function ownerImportVerified() {
  try { return globalThis.localStorage?.getItem(VERIFIED_KEY) != null } catch { return false }
}
function markOwnerImportVerified() {
  try { globalThis.localStorage?.setItem(VERIFIED_KEY, new Date().toISOString()) } catch { /* the next import marks it */ }
}
/** Whether the stored list follows the server for the ads it has rows for. */
export const ownerCacheFollowsServer = () => state.enabled === true && ownerImportVerified()

// The jobs store tells its views about its own writes as `patch`, not `save` (a screen ignores its own `save`): the cache write goes through it.
let cacheWriter = (write) => write()
export const setCacheWriter = (fn) => { cacheWriter = fn }

/** Lays the server's owner fields over the stored list (the read cache), by the rule above. Saves only when something changed. */
function applyServerRows(rows) {
  // a browser that holds no owner data of its own has nothing an import could protect, so it follows the server (a new browser, a fresh install)
  if (!ownerImportVerified() && ownerRowsFromJobs(loadJobs().jobs).length === 0) markOwnerImportVerified()
  if (!ownerCacheFollowsServer()) return
  const stored = loadJobs()
  let changed = false
  const jobs = stored.jobs.map((job) => {
    const key = jobMatchKey(job)
    const row = rows[key]
    if (!row || state.failed[key]) return job
    const next = { ...job }
    for (const field of OWNER_FIELDS) {
      if (row[field] === undefined) delete next[field]
      else next[field] = row[field]
    }
    if (OWNER_FIELDS.every((f) => sameJson(job[f], next[f]))) return job
    changed = true
    return next
  })
  if (changed) cacheWriter(() => saveJobs({ ...stored, jobs }))
}

/** After a write the server took: this ad's written fields go into the cache (the server's answer, not an echo of the typed text). */
function applyWritten(key, fields) {
  const stored = loadJobs()
  let changed = false
  const jobs = stored.jobs.map((job) => {
    if (jobMatchKey(job) !== key) return job
    const next = { ...job }
    for (const [field, value] of Object.entries(fields)) { if (value === undefined || value === null) delete next[field]; else next[field] = value }
    if (OWNER_FIELDS.every((f) => sameJson(job[f], next[f]))) return job
    changed = true
    return next
  })
  if (changed) cacheWriter(() => saveJobs({ ...stored, jobs }))
}

const setReachable = (reachable) => {
  if (state.reachable === reachable) return
  publish({ ...state, reachable })
  notify({ kind: reachable ? 'back' : 'read_only' })
}

/** Reads the server's rows (all of them, only when its revision moved) and refreshes the cache by the rule. Resolves to the state. */
export async function refreshOwnerData({ force = false } = {}) {
  try {
    const answer = await request('GET', `/api/jobs/owner${!force && state.revision ? `?since=${encodeURIComponent(state.revision)}` : ''}`)
    setReachable(true)
    if (answer.unchanged === true) return state
    publish({ ...state, enabled: answer.enabled === true, rows: answer.rows ?? {}, revision: answer.revision ?? null, error: null })
    if (state.enabled) applyServerRows(state.rows)
  } catch (e) {
    publish({ ...state, error: e.message })
    if (state.enabled || e.status === 0 || !e.status) setReachable(false)
  }
  return state
}

const titleOf = (job) => job.title || job.jobId

function fail(key, job, fields, base, kind, extra = {}) {
  publish({ ...state, failed: { ...state.failed, [key]: { job: { jobId: job.jobId, jobUrl: job.jobUrl, title: job.title, company: job.company, location: job.location }, fields: { ...(state.failed[key]?.fields ?? {}), ...fields }, base: { ...base, ...(state.failed[key]?.base ?? {}) }, kind, ...extra } } })
  notify({ kind, key, jobId: job.jobId, title: titleOf(job) })
}

function clearFailed(key, names = null) {
  const entry = state.failed[key]
  if (!entry) return
  const left = names ? Object.fromEntries(Object.entries(entry.fields).filter(([f]) => !names.includes(f))) : {}
  const { [key]: _gone, ...rest } = state.failed
  publish({ ...state, failed: Object.keys(left).length ? { ...rest, [key]: { ...entry, fields: left } } : rest })
}

/** One attempt, no repeat. Resolves to `{ ok: true }` or `{ ok: false, reason, ... }`; a failure is kept in memory and announced. */
async function sendOnce(job, fields, { baseRevOverride } = {}) {
  const key = jobMatchKey(job)
  if (key.length > SERVER_KEY_MAX) throw new OwnerDataError(400, 'This ad has no usable key')
  const known = state.rows[key] ?? null
  const base = Object.fromEntries(Object.keys(fields).map((f) => [f, known?.[f] ?? null]))
  const patch = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v === undefined ? null : v]))
  try {
    const result = await request('POST', '/api/jobs/owner/patch', { key, jobId: job.jobId, patch, baseRev: baseRevOverride !== undefined ? baseRevOverride : known ? known.rev : null })
    const row = { ...(known ?? {}), jobId: job.jobId, rev: result.rev }
    for (const [field, value] of Object.entries(patch)) { if (value === null) delete row[field]; else row[field] = value }
    publish({ ...state, rows: { ...state.rows, [key]: row } })
    clearFailed(key, Object.keys(fields))
    applyWritten(key, patch)
    return { ok: true }
  } catch (e) {
    if (e.status === 409 && e.extra?.code === 'stale') {
      fail(key, job, fields, base, 'not_saved', { stale: true })
      return { ok: false, reason: 'stale' }
    }
    if (e.status === 0 || !e.status || e.status >= 500) setReachable(false)
    fail(key, job, fields, base, 'not_saved')
    return { ok: false, reason: 'not_saved' }
  }
}

/**
 * Writes owner fields of ONE ad to the server (a field set to undefined is removed). Server only: nothing is written to the browser unless the server took it.
 * Writes of one ad go one after the other. Refused at once when the server cannot be reached (read-only).
 */
export function writeOwnerFields(job, fields) {
  if (!ownerDataActive() || !job?.jobId || !Object.keys(fields ?? {}).length) return Promise.resolve({ ok: true, skipped: true })
  if (!ownerDataWritable()) {
    notify({ kind: 'read_only' })
    return Promise.resolve({ ok: false, reason: 'read_only' })
  }
  const key = jobMatchKey(job)
  inflight.set(job.jobId, { ...(inflight.get(job.jobId) ?? {}), ...fields })
  publish({ ...state })
  const run = (chains.get(key) ?? Promise.resolve()).then(() => sendOnce(job, fields)).finally(() => { inflight.delete(job.jobId); publish({ ...state }) })
  chains.set(key, run.catch(() => {}))
  return run
}

/**
 * The owner's Retry of a failed write. The server's value is read first, field by field: equal to what was sent -> done, nothing is resent; still what it was before
 * -> sent again on the current revision; changed by someone else -> a conflict, nothing is sent (`resolveOwnerConflict` is the owner's choice).
 */
export async function retryOwnerWrite(key) {
  const entry = state.failed[key]
  if (!entry) return { ok: true, skipped: true }
  let current
  try {
    current = (await request('POST', '/api/jobs/owner/one', { key })).row
    setReachable(true)
  } catch {
    setReachable(false)
    return { ok: false, reason: 'unreachable' }
  }
  const done = []
  const resend = {}
  const conflicting = {}
  for (const [field, sent] of Object.entries(entry.fields)) {
    const now = current?.[field] ?? null
    if (sameJson(now, sent)) done.push(field)
    else if (sameJson(now, entry.base[field] ?? null)) resend[field] = sent
    else conflicting[field] = now
  }
  if (current) publish({ ...state, rows: { ...state.rows, [key]: current } })
  if (done.length) { clearFailed(key, done); applyWritten(key, Object.fromEntries(done.map((f) => [f, entry.fields[f]]))) }
  if (Object.keys(conflicting).length) {
    publish({ ...state, failed: { ...state.failed, [key]: { ...state.failed[key], kind: 'conflict', conflict: conflicting, fields: Object.fromEntries(Object.entries(entry.fields).filter(([f]) => f in conflicting)), base: entry.base } } })
    notify({ kind: 'conflict', key, jobId: entry.job.jobId, title: titleOf(entry.job) })
    if (Object.keys(resend).length) await sendOnce(entry.job, resend, { baseRevOverride: current ? current.rev : null })
    return { ok: false, reason: 'conflict', fields: Object.keys(conflicting) }
  }
  if (Object.keys(resend).length) return sendOnce(entry.job, resend, { baseRevOverride: current ? current.rev : null })
  return { ok: true }
}

/** The owner's choice on a conflict: 'mine' sends what was typed on top of the server's current value, 'server' drops it and shows the server's. */
export async function resolveOwnerConflict(key, choice) {
  const entry = state.failed[key]
  if (!entry) return { ok: true, skipped: true }
  if (choice === 'server') {
    const current = state.rows[key] ?? null
    clearFailed(key)
    applyWritten(key, Object.fromEntries(Object.keys(entry.fields).map((f) => [f, current?.[f]])))
    return { ok: true }
  }
  const current = state.rows[key] ?? null
  return sendOnce(entry.job, entry.fields, { baseRevOverride: current ? current.rev : null })
}

/** What was typed for an ad and not saved (memory only): shown over the stored row so the text is not lost, and marked unsaved. */
export function unsavedFieldsFor(jobId) {
  const failed = Object.values(state.failed).find((entry) => entry.job.jobId === jobId)?.fields
  const sending = inflight.get(jobId)
  return failed || sending ? { ...(failed ?? {}), ...(sending ?? {}) } : null
}
export const failedWrites = () => Object.entries(state.failed).map(([key, entry]) => ({ key, ...entry }))

// --- the one-time import ------------------------------------------------------------------------

/** The browser's rows that hold owner data: key, id and the owner fields only. */
export function ownerRowsFromJobs(jobs) {
  return (jobs ?? [])
    .filter((job) => job?.jobId)
    .map((job) => ({ key: jobMatchKey(job), jobId: job.jobId, ...Object.fromEntries(OWNER_FIELDS.filter((f) => job[f] !== undefined && job[f] !== null && job[f] !== '').map((f) => [f, job[f]])) }))
    .filter((row) => Object.keys(row).length > 2)
}

export const previewOwnerImport = (jobs) => request('POST', '/api/jobs/owner/import/preview', { rows: ownerRowsFromJobs(jobs) })
export async function runOwnerImport(jobs, previewSha, resolutions = {}) {
  const result = await request('POST', '/api/jobs/owner/import', { rows: ownerRowsFromJobs(jobs), confirm: true, previewSha, resolutions })
  if (result.verified === true) markOwnerImportVerified()
  await refreshOwnerData()
  return result
}
