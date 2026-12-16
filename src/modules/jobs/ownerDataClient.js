/**
 * The browser's side of the owner's per-ad data (TD-02; the master is scripts/ad-owner-store.js, table `ad_owner_data`).
 *
 * Off (the server answers `enabled: false`, the default): nothing here does anything and the browser holds the data as before.
 * On: the server holds notes, extra links, source URL / choice, outreach, AI insights, the tailored-files index and the Keep re-score time of every
 * ad. The browser keeps a READ CACHE of them in the stored list (so the screens that read `loadJobs()` keep working) and writes ONE AD at a time:
 * `writeOwnerFields` sends a patch with the revision this tab last saw (compare-and-set). A stale answer is never overwritten: a change to other
 * fields is retried on the new revision, a change to the same field takes the server's value into the cache and is counted as a conflict. A failed
 * write (server away) stays in `pending` and is sent again at the next refresh; it is shown, never dropped. Nothing here sends the whole list.
 * The one-time move of what only this browser holds is `previewOwnerImport` / `runOwnerImport` (Settings); the browser copy is removed only by the owner,
 * after the server has said `verified`.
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

const IDLE = { enabled: false, rows: {}, pending: {}, conflicts: 0, error: null }
let state = IDLE
const listeners = new Set()
const chains = new Map()

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const publish = (next) => { state = next; listeners.forEach((l) => l()) }

export const getOwnerDataState = () => state
// A write that did not reach the server is never silent (owner brief 2026-12-16): the screen shows each of these as a notice that stays until closed.
//   { kind: 'conflict', jobId, title, verified }  another tab / browser saved a different value of the same field first
//   { kind: 'not_saved', jobId, title }           the server could not be reached or refused it; the change is kept here and sent again at the next load
const noticeListeners = new Set()
export function onOwnerNotice(listener) {
  noticeListeners.add(listener)
  return () => noticeListeners.delete(listener)
}
const notify = (notice) => noticeListeners.forEach((l) => l(notice))

export const ownerDataActive = () => state.enabled === true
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

// The jobs store tells its views about its own writes as `patch`, not `save` (a screen ignores its own `save`): the cache write goes through it.
let cacheWriter = (write) => write()
export const setCacheWriter = (fn) => { cacheWriter = fn }

// THE CACHE REFRESH RULE (owner brief 2026-12-16). A server value replaces the browser's value of an ad only when (1) the server holds a row for that ad and
// (2) THIS browser's import has been verified (the server read every ad of it back). Before that, a load never changes, deletes or hides the browser's owner data;
// a browser-only ad (no server row) is never touched, before or after. A key with a write waiting keeps the browser's value as well.
const VERIFIED_KEY = 'job-dashboard-owner-import-verified'
export function ownerImportVerified() {
  try { return globalThis.localStorage?.getItem(VERIFIED_KEY) != null } catch { return false }
}
function markOwnerImportVerified() {
  try { globalThis.localStorage?.setItem(VERIFIED_KEY, new Date().toISOString()) } catch { /* the next import marks it */ }
}
/** Whether the stored list follows the server for the ads it has rows for. */
export const ownerCacheFollowsServer = () => state.enabled === true && ownerImportVerified()

/** Lays the server's owner fields over the stored list (the read cache), by the rule above. Saves only when something changed. */
function applyServerRows(rows) {
  if (!ownerCacheFollowsServer()) return
  const stored = loadJobs()
  let changed = false
  const jobs = stored.jobs.map((job) => {
    const key = jobMatchKey(job)
    const row = rows[key]
    if (!row || state.pending[key]) return job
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

/** Reads the server's rows and, when it holds the owner data, refreshes the cache and sends what waited. Resolves to the state. */
export async function refreshOwnerData() {
  try {
    const answer = await request('GET', '/api/jobs/owner')
    publish({ ...state, enabled: answer.enabled === true, rows: answer.rows ?? {}, error: null })
    if (state.enabled) {
      await flushPending()
      applyServerRows(state.rows)
    }
  } catch (e) {
    publish({ ...state, error: e.message })
  }
  return state
}

async function send(job, fields) {
  const key = jobMatchKey(job)
  if (key.length > SERVER_KEY_MAX) throw new OwnerDataError(400, 'This ad has no usable key')
  const patch = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v === undefined ? null : v]))
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const known = state.rows[key] ?? null
    try {
      const result = await request('POST', '/api/jobs/owner/patch', { key, jobId: job.jobId, patch, baseRev: known ? known.rev : null })
      const row = { ...(known ?? {}), jobId: job.jobId, rev: result.rev }
      for (const [field, value] of Object.entries(patch)) { if (value === null) delete row[field]; else row[field] = value }
      publish({ ...state, rows: { ...state.rows, [key]: row } })
      return { ok: true }
    } catch (e) {
      if (e.status !== 409 || e.extra?.code !== 'stale') throw e
      const current = e.extra.current ?? null
      publish({ ...state, rows: { ...state.rows, ...(current ? { [key]: current } : {}) } })
      // Another write moved this ad. If it left every field I am writing as I last knew it, mine is still a plain change: send it on the new revision.
      const untouched = Object.keys(patch).every((f) => sameJson(known?.[f], current?.[f]))
      if (untouched && attempt === 0) continue
      publish({ ...state, conflicts: state.conflicts + 1 })
      notify({ kind: 'conflict', jobId: job.jobId, title: job.title || job.jobId, verified: ownerImportVerified() })
      applyServerRows({ [key]: current ?? {} }) // takes the server's value only after a verified import; before it the browser keeps its own and the import lists the difference
      return { ok: false, reason: 'conflict', current }
    }
  }
  return { ok: false, reason: 'conflict' }
}

/**
 * Writes owner fields of ONE ad to the server (a field set to undefined is removed). Writes of one ad go one after the other. Resolves to
 * `{ ok: true }`, `{ ok: false, reason: 'conflict', current }` (the server's value is now in the cache) or `{ ok: false, reason: 'pending' }` (kept, sent again later).
 */
export function writeOwnerFields(job, fields) {
  if (!ownerDataActive() || !job?.jobId || !Object.keys(fields ?? {}).length) return Promise.resolve({ ok: true, skipped: true })
  const key = jobMatchKey(job)
  const run = (chains.get(key) ?? Promise.resolve()).then(async () => {
    try {
      const result = await send(job, fields)
      if (result.ok) { const { [key]: _done, ...rest } = state.pending; publish({ ...state, pending: rest }) }
      return result
    } catch {
      const waiting = state.pending[key]
      publish({ ...state, pending: { ...state.pending, [key]: { job: { jobId: job.jobId, jobUrl: job.jobUrl, title: job.title, company: job.company, location: job.location }, fields: { ...(waiting?.fields ?? {}), ...fields } } } })
      notify({ kind: 'not_saved', jobId: job.jobId, title: job.title || job.jobId })
      return { ok: false, reason: 'pending' }
    }
  })
  chains.set(key, run.catch(() => {}))
  return run
}

async function flushPending() {
  for (const { job, fields } of Object.values(state.pending)) await writeOwnerFields(job, fields)
}

export const pendingOwnerCount = () => Object.keys(state.pending).length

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
