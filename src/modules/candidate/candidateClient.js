/**
 * The browser's side of the profile and the intelligence (TD-02, owner brief 2026-12-16; the master is scripts/candidate-store.js).
 *
 * The browser keeps NO copy of either document (cleanup step, owner brief 2026-12-16): clearing all browser storage loses nothing and a page that cannot reach the server shows none.
 * Off (the server answers `enabled: false`): in the demo the page holds its own example profile in memory (re-loaded at every open); otherwise the owner has not run the cutover yet
 * and the app shows a blocking screen (CandidateGate) instead of an empty profile: nothing is shown, changed or sent.
 * On: the server is the only master. The documents live in MEMORY (read synchronously by `loadProfile` / `loadIntelligence`, so the ~30 screens that read them are unchanged) and a write
 * goes to the server only, with the revision this tab saw (compare-and-set), one in flight per document, the last edit winning, never queued past the page. The browser keeps no write
 * of its own and no queue. A write that does not reach the server is a notice with a manual Retry; what was typed stays in memory. A 409 is NEVER resent by itself: it becomes a
 * conflict the owner decides ("Use my text" / "Keep the server's"). With the server away the view stays and writes are off.
 * The intelligence is built for a profile revision (the unit): it is written with the profile revision it was derived from, after the profile's own write has settled.
 */
import { ensureApiAvailable } from '../../utils/apiAvailability.js'
import { announceSaveRefused } from '../jobs/saveRefused.js'

const SAVE_DELAY_MS = 300
const DOMAINS = ['profile', 'intelligence']

const empty = (domain) => ({ rev: 0, doc: null, ...(domain === 'intelligence' ? { profileRev: null, stale: false } : {}) })
const IDLE = { enabled: false, demo: false, known: false, reachable: true, profile: empty('profile'), intelligence: empty('intelligence'), failed: {}, saving: {} }
let state = IDLE
const listeners = new Set()
const externalListeners = new Set()
const noticeListeners = new Set()
const timers = {}
const pending = {} // domain -> { doc, builtFor }: the latest typed document not yet sent (memory only)
const flights = {} // domain -> the promise of the write in flight
const waiters = { profile: [], intelligence: [] } // callers waiting for the next flush of a domain to settle

let staleMarkNext = false // an import changed the profile under the intelligence: the next profile write says so (the server keeps the flag)
export const markIntelligenceStaleOnNextWrite = () => { if (pending.profile) pending.profile.markStale = true; else staleMarkNext = true }

const publish = (next) => { state = next; listeners.forEach((l) => l()) }
const notify = (notice) => noticeListeners.forEach((l) => l(notice))

export const getCandidateState = () => state
export const candidateActive = () => state.enabled === true
/** The server's answer is still wanted: it holds the documents, or this page could not ask at load (then the next look may find the flag on). */
export const candidateNeedsRead = () => state.enabled === true || state.known === false
export const candidateWritable = () => state.enabled === true && state.reachable === true
/** The demo holds its own profile in the page; everywhere else the server holds it. */
export const candidateIsDemo = () => state.demo === true
/** Why the page cannot show or change the profile, or null when it can: the server was never reached, or the owner has not switched the server store on. */
export const candidateBlock = () => (state.known === false ? 'unreachable' : (!state.enabled && !state.demo ? 'not_enabled' : null))
export function subscribeCandidate(listener) { listeners.add(listener); return () => listeners.delete(listener) }
/** Called when a document was replaced by the server's copy (another browser's write, a conflict resolved with "keep the server's"), not by this tab's own write. */
export function onCandidateExternal(listener) { externalListeners.add(listener); return () => externalListeners.delete(listener) }
export function onCandidateNotice(listener) { noticeListeners.add(listener); return () => noticeListeners.delete(listener) }
/** For tests. */
export function resetCandidateClient() {
  for (const d of DOMAINS) { clearTimeout(timers[d]); delete timers[d]; delete pending[d]; delete flights[d]; waiters[d] = [] }
  state = IDLE
}

export const getProfileDoc = () => state.profile.doc
export const getIntelligenceDoc = () => state.intelligence.doc
export const intelligenceIsStale = () => state.enabled === true && state.intelligence.doc !== null && (state.intelligence.stale === true || staleMarkNext || pending.profile?.markStale === true)

class CandidateError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra }
}

async function request(method, url, body) {
  if (!(await ensureApiAvailable())) throw new CandidateError(0, 'The profile needs the local API server')
  const res = await globalThis.fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) { const { error, ...extra } = payload; throw new CandidateError(res.status, error || `Request failed (${res.status})`, extra) }
  return payload
}

const hasUnsent = (domain) => domain in pending || domain in flights || domain in state.failed

function adopt(answer, { only = DOMAINS } = {}) {
  const next = { ...state, enabled: answer.enabled === true, demo: answer.demo === true, known: true, reachable: true, imported: answer.imported ?? null }
  const replaced = []
  for (const domain of only) {
    const a = answer[domain]
    if (!a || a.unchanged) continue
    if (hasUnsent(domain)) continue // what was typed here is not replaced under the owner's hands
    next[domain] = { rev: a.rev, doc: a.doc ?? null, ...(domain === 'intelligence' ? { profileRev: a.profileRev ?? null, stale: a.stale === true } : {}) }
    replaced.push(domain)
  }
  publish(next)
  return replaced
}

/** The first read (before the page renders) and the refresh of a domain whose revision moved. Resolves to the state; never throws. */
export async function hydrateCandidate({ domains = DOMAINS } = {}) {
  const wasReachable = state.reachable
  try {
    const known = Object.fromEntries(domains.filter((d) => state.enabled && state[d].doc !== null).map((d) => [d, state[d].rev]))
    const query = Object.entries(known).map(([d, rev]) => `${d}=${rev}`).join('&')
    const answer = await request('GET', `/api/candidate${query ? `?${query}` : ''}`)
    const replaced = adopt(answer, { only: domains })
    if (replaced.length) externalListeners.forEach((l) => l(replaced)) // before the first render nobody listens; after a late first answer the profile state replaces its default
  } catch {
    publish({ ...state, reachable: false })
    if (wasReachable && state.known) notify({ kind: 'read_only' })
    return state
  }
  if (!wasReachable) notify({ kind: 'back' })
  return state
}

// --- writes ---------------------------------------------------------------------------------------------------

const settle = (domain) => (flights[domain] ?? Promise.resolve())

async function sendOnce(domain, { doc, builtFor, markStale }, { baseRevOverride } = {}) {
  const base = baseRevOverride !== undefined ? baseRevOverride : state[domain].rev
  const body = domain === 'profile' ? { doc, baseRev: base, ...(markStale ? { markIntelligenceStale: true } : {}) } : { doc, baseRev: base, profileRev: builtFor === 'current' ? state.profile.rev : builtFor }
  publish({ ...state, saving: { ...state.saving, [domain]: true } })
  try {
    const answer = await request('PUT', `/api/candidate/${domain}`, body)
    const { [domain]: _gone, ...failed } = state.failed
    const next = { ...state, failed, reachable: true, saving: { ...state.saving, [domain]: false } }
    next[domain] = { ...state[domain], rev: answer.rev, ...(domain === 'intelligence' ? { profileRev: answer.profileRev, stale: answer.stale === true } : {}) }
    publish(next)
    return { ok: true }
  } catch (e) {
    const saving = { ...state.saving, [domain]: false }
    if (e.status === 409 && e.extra?.code === 'stale') {
      publish({ ...state, saving, failed: { ...state.failed, [domain]: { doc, builtFor, markStale, kind: 'conflict', serverRev: e.extra.current?.rev ?? null } } })
      notify({ kind: 'conflict', domain })
      return { ok: false, reason: 'conflict' }
    }
    if (e.status === 409 && (e.extra?.code === 'would_lose_data')) {
      publish({ ...state, saving, failed: { ...state.failed, [domain]: { doc, builtFor, markStale, kind: 'refused' } } })
      announceSaveRefused(domain)
      return { ok: false, reason: 'refused' }
    }
    if (e.status === 409 && e.extra?.code === 'profile_moved') {
      publish({ ...state, saving, failed: { ...state.failed, [domain]: { doc, builtFor, markStale, kind: 'conflict', serverRev: e.extra.current?.rev ?? null } } })
      notify({ kind: 'conflict', domain })
      return { ok: false, reason: 'conflict' }
    }
    const unreachable = e.status === 0 || !e.status || e.status >= 500
    publish({ ...state, saving, reachable: unreachable ? false : state.reachable, failed: { ...state.failed, [domain]: { doc, builtFor, markStale, kind: 'not_saved' } } })
    notify({ kind: 'not_saved', domain })
    return { ok: false, reason: 'not_saved' }
  }
}

async function flush(domain) {
  if (domain in flights) return flights[domain]
  if (!(domain in pending) || domain in state.failed) return { ok: true }
  const run = (async () => {
    let result = { ok: true }
    while (domain in pending && !(domain in state.failed)) {
      const item = pending[domain]
      delete pending[domain]
      if (domain === 'profile' && staleMarkNext) { item.markStale = true; staleMarkNext = false }
      if (domain === 'intelligence') await settle('profile') // the intelligence names the profile revision it was built for: the profile's own write comes first
      const builtFor = item.builtFor === 'current' ? state.profile.rev : item.builtFor
      if (domain === 'intelligence' && state.failed.profile) { result = { ok: false, reason: 'profile_not_saved' }; pending[domain] = item; break }
      result = await sendOnce(domain, { doc: item.doc, builtFor, markStale: item.markStale })
    }
    return result
  })().then((result) => {
    delete flights[domain]
    const done = waiters[domain].splice(0)
    done.forEach((resolve) => resolve(result))
    return result
  })
  flights[domain] = run
  return run
}

function schedule(domain) {
  clearTimeout(timers[domain])
  timers[domain] = setTimeout(() => { void flush(domain) }, SAVE_DELAY_MS)
}

function write(domain, doc, builtFor) {
  const holds = domain === 'intelligence' ? { ...state.intelligence, doc } : { ...state.profile, doc }
  if (state.demo && state.known) { // the demo has its own profile in this page; nothing is stored and nothing is sent
    publish({ ...state, [domain]: holds })
    return Promise.resolve({ ok: true, skipped: true })
  }
  if (!candidateWritable()) { // refused at once with the server away: the cached view stays
    notify({ kind: 'read_only' })
    return Promise.resolve({ ok: false, reason: 'read_only' })
  }
  publish({ ...state, [domain]: holds })
  pending[domain] = { doc, builtFor, ...(pending[domain]?.markStale ? { markStale: true } : {}) }
  if (domain in state.failed) { // the typed text replaces the unsent one; still nothing is sent by itself
    publish({ ...state, failed: { ...state.failed, [domain]: { ...state.failed[domain], doc, builtFor, ...(staleMarkNext ? { markStale: true } : {}) } } })
    return Promise.resolve({ ok: false, reason: state.failed[domain].kind })
  }
  schedule(domain)
  return new Promise((resolve) => { waiters[domain].push(resolve) })
}

/** The profile as typed (memory now, the server after a short pause). Resolves when the write settled; callers that do not need it ignore the promise. */
export const writeProfileDoc = (doc) => write('profile', doc, null)
/** The intelligence. `builtFor`: 'current' (regenerated from the profile as it is now, the default) or the profile revision it already carried (a weights-only edit). */
export const writeIntelligenceDoc = (doc, { builtFor = 'current' } = {}) => write('intelligence', doc, builtFor === 'keep' ? state.intelligence.profileRev : builtFor)

/** Sends what is waiting now and resolves to { ok } (a screen that says "saved" waits for it). */
export async function flushCandidate() {
  for (const d of DOMAINS) { clearTimeout(timers[d]); await flush(d) }
  return { ok: Object.keys(state.failed).length === 0 && (state.demo || candidateWritable()) }
}

/** Page hide: whatever waits is sent once, without waiting for the pause (keepalive; no retry, no queue: a failure here is the notice at the next open). */
export function flushOnPageHide() {
  for (const d of DOMAINS) {
    if (!(d in pending) || d in flights || d in state.failed) continue
    const { doc, builtFor } = pending[d]
    try {
      void globalThis.fetch(`/api/candidate/${d}`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d === 'profile' ? { doc, baseRev: state[d].rev } : { doc, baseRev: state[d].rev, profileRev: builtFor === 'current' ? state.profile.rev : builtFor }) })
    } catch { /* nothing more can be done at page hide */ }
  }
}

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
/** The profile without the save stamps and transient marks (what the server calls the same profile). */
function comparableProfile(doc) {
  if (!doc || typeof doc !== 'object') return doc
  const { _confidence: _c, _editedFields: _e, meta, ...rest } = doc
  const { updatedAt: _u, profileVersion: _v, ...metaRest } = meta ?? {}
  return { ...rest, meta: metaRest }
}

/** The owner's Retry of a failed write: the server's document is read first. Unchanged since this tab read it -> sent again; equal to what was typed -> done; changed by someone else -> a conflict. */
export async function retryCandidateWrite(domain) {
  const entry = state.failed[domain]
  if (!entry) return { ok: true, skipped: true }
  let answer
  try { answer = await request('GET', '/api/candidate') } catch { publish({ ...state, reachable: false }); return { ok: false, reason: 'unreachable' } }
  const server = answer[domain]
  delete pending[domain] // the failed entry holds the latest typed document
  publish({ ...state, reachable: true })
  const { [domain]: _f, ...failed } = state.failed
  if (sameJson(domain === 'profile' ? comparableProfile(server.doc) : server.doc, domain === 'profile' ? comparableProfile(entry.doc) : entry.doc)) {
    publish({ ...state, failed, [domain]: { ...state[domain], rev: server.rev } })
    return { ok: true }
  }
  if (server.rev === state[domain].rev) {
    publish({ ...state, failed })
    return sendOnce(domain, entry, { baseRevOverride: server.rev })
  }
  publish({ ...state, failed: { ...state.failed, [domain]: { ...entry, kind: 'conflict', serverRev: server.rev } } })
  notify({ kind: 'conflict', domain })
  return { ok: false, reason: 'conflict' }
}

/** The owner's choice on a conflict. 'mine': what was typed is sent on top of the server's current document. 'server': what was typed is dropped and the server's document is shown. */
export async function resolveCandidateConflict(domain, choice) {
  const entry = state.failed[domain]
  if (!entry) return { ok: true, skipped: true }
  const { [domain]: _f, ...failed } = state.failed
  let answer
  try { answer = await request('GET', '/api/candidate') } catch { publish({ ...state, reachable: false }); return { ok: false, reason: 'unreachable' } }
  const server = answer[domain]
  delete pending[domain]
  if (choice === 'server') {
    delete pending[domain]
    publish({ ...state, failed, reachable: true, [domain]: { rev: server.rev, doc: server.doc ?? null, ...(domain === 'intelligence' ? { profileRev: server.profileRev ?? null, stale: server.stale === true } : {}) } })
    externalListeners.forEach((l) => l([domain]))
    return { ok: true }
  }
  publish({ ...state, failed, reachable: true, [domain]: { ...state[domain], rev: server.rev } })
  const builtFor = domain === 'intelligence' && typeof entry.builtFor === 'number' ? Math.max(entry.builtFor, server.profileRev ?? 0) : entry.builtFor
  return sendOnce(domain, { ...entry, builtFor: domain === 'intelligence' && builtFor === 'current' ? state.profile.rev : builtFor }, { baseRevOverride: server.rev })
}

/** What was typed and not saved, for a notice (memory only). */
export const unsavedDomains = () => Object.keys(state.failed)

/** Nothing is held in this browser: with the server not switched on (demo) this empties the page's copy; with the server master the server's reset route does it. */
export function clearCandidateMemory() {
  if (candidateActive()) return
  publish({ ...state, profile: empty('profile'), intelligence: empty('intelligence') })
}

/** This page's own documents with no server master (the demo bootstrap, and the unit tests of the screens that read the profile). Never persisted. */
export function holdCandidateDocs(profile = null, intelligence = null) {
  publish({ ...IDLE, known: true, demo: true, profile: { rev: 0, doc: profile }, intelligence: { ...empty('intelligence'), doc: intelligence } })
}
