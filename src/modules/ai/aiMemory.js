/**
 * AI Memory in the browser (the master is scripts/ai-memory-store.js; docs/plans/ai-memory-server.md).
 *
 * Off (the server answers `enabled: false`: the default until the owner's cutover): the browser holds it under one key, as before.
 * On: the server is the only master. The document lives in MEMORY (read synchronously by `loadAiMemory`), a feature's additions are written to the server with the revision seen
 * (a 409 is read again and the same append re-applied: appends are deduplicated), and a write the server does not take is a notice and is dropped, never queued.
 * The old key is the copy to move until this browser's import is verified (a load never changes it); after that a disposable read cache.
 */
import { ensureApiAvailable } from '../../utils/apiAvailability.js'
import { applyFeature, getDefaultMemory, sameLists } from './aiMemoryMerge.js'

export { getDefaultMemory }

export const MEMORY_KEY = 'job-dashboard-ai-memory'
export const MEMORY_VERIFIED_KEY = 'job-dashboard-ai-memory-import-verified'
const WRITE_TRIES = 3

const IDLE = { enabled: false, known: false, rev: 0, doc: null, imported: null }
let server = IDLE
let chain = Promise.resolve()
const listeners = new Set()
const noticeListeners = new Set()

const publish = (next) => { server = next; listeners.forEach((l) => l()) }
export const getAiMemoryState = () => server
export function subscribeAiMemory(listener) { listeners.add(listener); return () => listeners.delete(listener) }
export function onAiMemoryNotice(listener) { noticeListeners.add(listener); return () => noticeListeners.delete(listener) }
/** For tests. */
export function resetAiMemoryClient() { server = IDLE; chain = Promise.resolve() }

const get = (key) => { try { return globalThis.localStorage?.getItem(key) ?? null } catch { return null } }
const set = (key, value) => { try { globalThis.localStorage?.setItem(key, value) } catch { /* not stored: nothing depends on it */ } }
const readKey = () => {
  try {
    const doc = JSON.parse(get(MEMORY_KEY) ?? 'null')
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null
  } catch { return null }
}

export const aiMemoryImportVerified = () => get(MEMORY_VERIFIED_KEY) != null
export const legacyAiMemory = () => readKey()
const writeCache = (doc) => { if (aiMemoryImportVerified() && doc) set(MEMORY_KEY, JSON.stringify(doc)) }

export function loadAiMemory() {
  const doc = server.enabled ? server.doc : readKey()
  return { ...getDefaultMemory(), ...doc }
}

async function request(method, url, body) {
  if (!(await ensureApiAvailable())) throw Object.assign(new Error('AI Memory needs the local API server'), { status: 0 })
  const res = await globalThis.fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(payload.error || `Request failed (${res.status})`), { status: res.status, code: payload.code })
  return payload
}

/** The first read (before the page renders) and the read before a feature builds its context. Never throws. */
export async function hydrateAiMemory() {
  try {
    const answer = await request('GET', '/api/ai-memory')
    publish(answer.enabled
      ? { enabled: true, known: true, rev: answer.rev, doc: answer.doc, imported: answer.imported ?? null }
      : { ...IDLE, known: true })
    if (answer.enabled) writeCache(answer.doc)
  } catch {
    // The server cannot be asked: a verified copy is shown from its cache, anything else stays as it is.
    if (!server.known && aiMemoryImportVerified()) publish({ ...IDLE, enabled: true, doc: readKey() })
  }
  return server
}

async function appendOnServer(featureId, result) {
  for (let attempt = 1; attempt <= WRITE_TRIES; attempt += 1) {
    const held = { ...getDefaultMemory(), ...server.doc }
    const next = applyFeature(held, featureId, result)
    if (sameLists(held, next)) return
    try {
      const answer = await request('PUT', '/api/ai-memory', { doc: next, baseRev: server.rev })
      publish({ ...server, rev: answer.rev, doc: next })
      writeCache(next)
      return
    } catch (e) {
      if (e.code !== 'stale' || attempt === WRITE_TRIES) throw e
      await hydrateAiMemory()
    }
  }
}

/** What one AI feature's answer adds to the memory. Resolves when it is stored (or has failed, with a notice). */
export function mergeFeatureIntoMemory(featureId, result) {
  if (!result) return chain
  if (!server.enabled) {
    const next = { ...applyFeature(loadAiMemory(), featureId, result), updatedAt: new Date().toISOString() }
    set(MEMORY_KEY, JSON.stringify(next))
    return chain
  }
  chain = chain.then(() => appendOnServer(featureId, result)).catch(() => { noticeListeners.forEach((l) => l()) })
  return chain
}

export const previewAiMemoryImport = (memory) => request('POST', '/api/ai-memory/import/preview', { memory })
/** The one-time copy of this browser's lists; marks the browser only when the server read everything back. */
export async function runAiMemoryImport(memory, previewSha) {
  const result = await request('POST', '/api/ai-memory/import', { memory, confirm: true, previewSha })
  if (result.verified === true) {
    set(MEMORY_VERIFIED_KEY, new Date().toISOString())
    await hydrateAiMemory()
  }
  return result
}
