/**
 * AI Memory in the browser (the master is scripts/ai-memory-store.js; docs/plans/ai-memory-server.md).
 *
 * The browser keeps NO copy (cleanup step): the document lives in memory (read synchronously by `loadAiMemory`), a feature's additions are written to the server with the
 * revision seen (a 409 is read again and the same append re-applied: appends are deduplicated), and a write the server does not take is a notice and is dropped, never queued.
 * With the server away, or its store not switched on, the app shows a blocking screen (CandidateGate) instead of an empty memory. The demo holds it in the page.
 */
import { ensureApiAvailable } from '../../utils/apiAvailability.js'
import { applyFeature, getDefaultMemory, sameLists } from './aiMemoryMerge.js'

export { getDefaultMemory }

const WRITE_TRIES = 3

const IDLE = { enabled: false, demo: false, known: false, reachable: true, rev: 0, doc: null, imported: null }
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

/** Why the page cannot use AI Memory, or null when it can: the server was never reached, or the owner has not switched the server store on. */
export const aiMemoryBlock = () => (server.known === false ? 'unreachable' : (!server.enabled && !server.demo ? 'not_enabled' : null))

export function loadAiMemory() {
  return { ...getDefaultMemory(), ...server.doc }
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
      ? { ...IDLE, enabled: true, known: true, rev: answer.rev, doc: answer.doc, imported: answer.imported ?? null }
      : { ...IDLE, demo: answer.demo === true, known: true, doc: answer.demo === true ? server.doc : null })
  } catch {
    publish({ ...server, reachable: false }) // what was read stays; nothing was read: the gate blocks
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
    if (server.demo) publish({ ...server, doc: applyFeature(loadAiMemory(), featureId, result) })
    return chain
  }
  chain = chain.then(() => appendOnServer(featureId, result)).catch(() => { noticeListeners.forEach((l) => l()) })
  return chain
}
