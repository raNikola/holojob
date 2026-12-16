// The browser's job list as one shared store (`jobStorage.js` is the backing store for now).
//
// Writes are field-level: `patchJob(jobId, patch)` reads the latest stored record at write time and applies only
// the given fields, so a view holding an older copy cannot revert what another view changed. Every mounted view
// re-reads through `subscribe` / `useJobs` / `useStoredJob`; other tabs arrive as a `storage` event.
//
// The shape is meant to move to the server later: a patch plus an optional `baseUpdatedAt`, and a `conflict`
// result instead of a silent overwrite. Nothing here talks to the server.
import { JOBS_STORAGE_KEY, loadJobs, onJobsSaved, saveJobs } from './jobStorage.js'
import { findDuplicateByUrl } from './manualJob.js'
import { stripDisplayFields } from './allAds.js'
import { OWNER_FIELDS, ownerCacheFollowsServer, ownerDataActive, pickOwnerFields, setCacheWriter, subscribeOwnerData, unsavedFieldsFor, writeOwnerFields } from './ownerDataClient.js'

/** Never part of a patch: the id names the record, `updatedAt` is stamped here, and tracking lives in the application store. */
const RESERVED = ['jobId', 'updatedAt', 'applicationTracking']

const listeners = new Set()
let snapshot = null
let patching = false
let detachStorage = null
const jobCache = new Map()

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function emit(source, extra = {}) {
  snapshot = null
  listeners.forEach((listener) => listener({ source, ...extra }))
}

let removing = null

// A save by a screen's own effect (`source: 'save'`) is told apart from a patch so a screen ignores its own echo.
onJobsSaved(() => emit(patching ? 'patch' : 'save', removing ? { removedId: removing } : {}))

/** The stored list, parsed once until the next write. */
export function getJobsSnapshot() {
  if (!snapshot) snapshot = { jobs: withUnsaved(loadJobs().jobs) }
  return snapshot
}

/** What the owner typed and the server has not taken yet (being sent, or failed: memory only) is shown over the stored row, so it does not disappear while it is in flight. */
function withUnsaved(jobs) {
  if (!ownerDataActive()) return jobs
  return jobs.map((job) => {
    const unsaved = unsavedFieldsFor(job.jobId)
    return unsaved ? { ...job, ...Object.fromEntries(Object.entries(unsaved).filter(([, v]) => v !== undefined && v !== null)) } : job
  })
}
subscribeOwnerData(() => emit('overlay'))

/** One stored job. The same object comes back while its content is unchanged, so effects keyed on it do not rerun. */
export function getStoredJob(jobId) {
  const fresh = getJobsSnapshot().jobs.find((job) => job.jobId === jobId) ?? null
  const cached = jobCache.get(jobId)
  if (cached && fresh && sameJson(cached, fresh)) return cached
  if (fresh) jobCache.set(jobId, fresh)
  else jobCache.delete(jobId)
  return fresh
}

function attachStorageListener() {
  if (detachStorage || typeof window === 'undefined') return
  const onStorage = (event) => {
    if (event.key === null || event.key === JOBS_STORAGE_KEY) emit('storage')
  }
  window.addEventListener('storage', onStorage)
  detachStorage = () => window.removeEventListener('storage', onStorage)
}

/** `listener({ source })` runs after any write: `patch` (this store), `save` (a screen's `saveJobs`) or `storage` (another tab). */
export function subscribe(listener) {
  listeners.add(listener)
  attachStorageListener()
  return () => {
    listeners.delete(listener)
    if (!listeners.size && detachStorage) {
      detachStorage()
      detachStorage = null
    }
  }
}

/** Tells every view to re-read, for a write made outside this store. */
export function invalidateJobs() {
  emit('invalidate')
}

/** Re-reads the stored list and tells the views only when it differs from what they last saw (focus, a timer). */
export function rereadJobs() {
  const fresh = loadJobs().jobs
  if (snapshot && sameJson(snapshot.jobs, fresh)) return false
  emit('reread')
  return true
}

setCacheWriter((write) => withPatching(write))

function withPatching(write) {
  patching = true
  try {
    write()
  } finally {
    patching = false
  }
}

/**
 * The fields of `next` that differ from `base`, the copy the caller rendered and built `next` from.
 * A field missing from `next` becomes `undefined`, which removes it.
 */
export function diffPatch(base, next) {
  const patch = {}
  for (const key of new Set([...Object.keys(base ?? {}), ...Object.keys(next ?? {})])) {
    if (RESERVED.includes(key)) continue
    if (!sameJson(base?.[key], next?.[key])) patch[key] = next?.[key]
  }
  return patch
}

/**
 * Applies `patch` to the latest stored record of `jobId`.
 * @returns {{ ok: true, job: object, changed: boolean } | { ok: false, reason: 'missing', jobId: string } | { ok: false, reason: 'conflict', current: object }}
 */
export function patchJob(jobId, patch, { baseUpdatedAt } = {}) {
  const state = loadJobs()
  const current = state.jobs.find((job) => job.jobId === jobId)
  if (!current) return { ok: false, reason: 'missing', jobId }
  if (baseUpdatedAt !== undefined && (current.updatedAt ?? null) !== baseUpdatedAt) return { ok: false, reason: 'conflict', current }

  const all = Object.fromEntries(Object.entries(patch ?? {}).filter(([key]) => !RESERVED.includes(key)))
  // With the server holding the owner data, an owner field is never written here: it goes to the server and reaches the cache when the server has taken it.
  const owner = ownerDataActive() ? pickOwnerFields(all) : {}
  const fields = Object.fromEntries(Object.entries(all).filter(([key]) => !(key in owner)))
  const ownerChanged = Object.keys(owner).some((key) => !sameJson(current[key], owner[key]))
  if (ownerChanged) void writeOwnerFields(current, owner)
  if (Object.keys(fields).every((key) => sameJson(current[key], fields[key]))) return { ok: true, job: current, changed: false, ...(ownerChanged ? { serverWrite: true } : {}) }

  const job = { ...current, ...fields, updatedAt: new Date().toISOString() }
  withPatching(() => saveJobs({ ...state, jobs: state.jobs.map((j) => (j.jobId === jobId ? job : j)) }))
  return { ok: true, job, changed: true, ...(ownerChanged ? { serverWrite: true } : {}) }
}

/** A row added while the server holds the owner data: its owner fields (a hand-entered job's notes and links) go to the server; the cache row carries them once it has taken them. */
function addWithOwner(job) {
  if (!ownerDataActive()) return job
  const owner = pickOwnerFields(job)
  if (!Object.keys(owner).length) return job
  void writeOwnerFields(job, owner)
  return Object.fromEntries(Object.entries(job).filter(([key]) => !(key in owner)))
}

/** `patchJob` with the patch worked out from the copy the caller rendered (`base`) and the object it built (`next`). */
export function patchJobFromCopy(jobId, base, next, options) {
  return patchJob(jobId, diffPatch(base, next), options)
}

/**
 * Removes one job from the stored list and touches no other record. The event carries `removedId`, so a screen that keeps its own
 * copy of the list drops the row instead of saving it back (`useJobsSync`). Callers must have deleted it on the server first.
 * @returns {boolean} whether the job was in the list
 */
export function removeJob(jobId) {
  const state = loadJobs()
  if (!state.jobs.some((j) => j.jobId === jobId)) return false
  removing = jobId
  try {
    withPatching(() => saveJobs({ ...state, jobs: state.jobs.filter((j) => j.jobId !== jobId) }))
  } finally {
    removing = null
  }
  jobCache.delete(jobId)
  return true
}

/** Adds a job the stored list does not hold yet; an existing record is never replaced. */
export function addJobIfAbsent(job) {
  const state = loadJobs()
  if (state.jobs.some((j) => j.jobId === job.jobId)) return false
  withPatching(() => saveJobs({ ...state, jobs: [...state.jobs, addWithOwner(job)] }))
  return true
}

/**
 * "Keep this ad": `row` is a row only the server holds, `ad` the ledger's copy of it. The one exception to "only rows from the file are
 * added". `keptByUser` is what makes it last with no other work on it. Display fields stay out, and so do the route's empty values.
 * A blank description is marked, not passed off as a whole ad. A record another tab stored meanwhile keeps its data and gets the mark.
 */
export function promoteRow(row, ad) {
  const { matchScore: _score, closedAt: _closed, absentSince: _absent, ...slim } = stripDisplayFields(row)
  const job = { ...slim, ...ad, status: 'new', keptByUser: true, keptAt: new Date().toISOString() }
  if (String(job.description ?? '').trim()) delete job.descriptionIncomplete
  else job.descriptionIncomplete = true
  if (addJobIfAbsent(job)) return job
  return patchJob(row.jobId, { keptByUser: true, keptAt: job.keptAt }).job
}

/**
 * Adds a hand-entered job to the latest stored list and touches no other record. A job whose main link matches a
 * stored one (after `normalizeJobUrl`) is not added.
 * @returns {{ ok: true, job: object } | { ok: false, reason: 'duplicate', existing: object }}
 */
export function createJob(job) {
  const state = loadJobs()
  const existing = findDuplicateByUrl(state.jobs, job.jobUrl) ?? state.jobs.find((j) => j.jobId === job.jobId)
  if (existing) return { ok: false, reason: 'duplicate', existing }
  withPatching(() => saveJobs({ ...state, jobs: [...state.jobs, addWithOwner(job)] }))
  return { ok: true, job }
}

/**
 * What a screen that keeps its own list in state persists (the screens' save effect, the file import). Server owner data off: the whole list is saved as before.
 * On (TD-02): never the whole list. Each ad the screen changed is written as a patch of its own (`patchJob`: the stored record is read at write time, the owner
 * fields go to the server with the revision this tab saw), an ad the stored list lacks is added, and only the list-level fields (meta, filters, importedAt) are saved
 * with the stored jobs. An ad the screen no longer holds is not removed here: removal is `removeJob`.
 */
export function saveScreenState(state) {
  if (!ownerDataActive()) return saveJobs(state)
  const stored = new Map(getJobsSnapshot().jobs.map((job) => [job.jobId, job]))
  for (const job of state.jobs) {
    const have = stored.get(job.jobId)
    if (!have) addJobIfAbsent(job)
    else {
      const patch = diffPatch(have, job) // `have` is the snapshot: what is typed and not yet taken is in it, so the screen's echo of it is no new write
      if (Object.keys(patch).length) patchJob(job.jobId, patch)
    }
  }
  const latest = loadJobs()
  if (!sameJson({ meta: latest.meta, filters: latest.filters, importedAt: latest.importedAt }, { meta: state.meta, filters: state.filters, importedAt: state.importedAt })) {
    withPatching(() => saveJobs({ ...latest, meta: state.meta, filters: state.filters, importedAt: state.importedAt }))
  }
  return latest
}

/**
 * The in-memory list of a screen, brought up to date with the stored one: a stored field wins, a field the stored
 * record lacks (the description the scored-jobs file restores) stays, and a job only the screen holds stays.
 */
export function adoptStored(memoryJobs, storedJobs) {
  const stored = new Map(storedJobs.map((job) => [job.jobId, job]))
  const serverOwned = ownerCacheFollowsServer() // the stored list follows the server (verified import): an owner field it lacks was removed, the screen must not write it back
  const merged = memoryJobs.map((job) => {
    if (!stored.has(job.jobId)) return job
    const next = { ...job, ...stored.get(job.jobId) }
    if (serverOwned) for (const field of OWNER_FIELDS) if (!(field in stored.get(job.jobId))) delete next[field]
    return next
  })
  const known = new Set(memoryJobs.map((job) => job.jobId))
  return [...merged, ...storedJobs.filter((job) => !known.has(job.jobId))]
}

/**
 * What a screen that keeps its own list holds after a store event: the stored fields taken in, the removed job dropped, and, for a
 * write from another tab (`storage`), a hand-entered row the stored list no longer has. A hand-entered job is stored before any screen
 * holds it, so one missing there was deleted there; keeping it would let the screen's own save write it back.
 */
export function syncMemoryJobs(memoryJobs, storedJobs, { source, removedId } = {}) {
  const have = new Set(storedJobs.map((job) => job.jobId))
  const alive = memoryJobs.filter((job) => job.jobId !== removedId && !(source === 'storage' && job.manualEntry && !have.has(job.jobId)))
  return adoptStored(alive, storedJobs)
}

/** A prop copy of a job with the stored record on top, except tracking, which the screen derives from the application store. */
export function mergeLive(job, stored) {
  if (!stored) return job
  const { applicationTracking: _derived, ...rest } = stored
  return { ...job, ...rest }
}
