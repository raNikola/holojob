/**
 * AI Memory on the server (docs/plans/ai-memory-server.md): the last document that lived only in the browser. One row (`ai_memory`), compare-and-set by revision.
 *
 *   GET  /api/ai-memory                  { enabled, rev, doc, imported }
 *   PUT  /api/ai-memory                  { doc, baseRev }                      409 `stale` with the current rev: the browser reads again and re-applies its append
 *
 * Off (`storage.json` "ai_memory": "json") the routes answer `enabled: false` / 409 `not_enabled` and the app shows a blocking screen: the browser keeps no copy. The one-time
 * browser import ended with the cleanup step; `server_imports` still says whether one was verified.
 * The document is private: no AI payload builder imports this module; what an AI feature sends is what the browser's context builder sent before.
 */
import crypto from 'node:crypto'
import { getDefaultMemory, MEMORY_LISTS } from '../src/modules/ai/aiMemoryMerge.js'
import { BusyError } from './db/driver.js'
import { openStoreDb, storageBackend } from './db/storage.js'
import { tx } from './db/tx.js'
import { MAX_LARGE_BODY_BYTES, readRawBody } from './read-body.js'
import { importedAt } from './server-imports.js'

export class AiMemoryError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

const MAX_DOC_BYTES = 1024 * 1024
const WRITE_WAIT_MS = 20000
const dataDirOf = (root) => `${root}/data`
export const aiMemoryEnabled = (root) => storageBackend(dataDirOf(root), 'ai_memory') === 'sqlite'
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

const requireEnabled = (root) => {
  if (!aiMemoryEnabled(root)) throw new AiMemoryError(409, 'The server does not hold AI Memory yet (storage flag ai_memory is not sqlite).', { code: 'not_enabled' })
}

/** The known lists of a document, nothing else. */
function sanitize(doc) {
  if (!isObject(doc)) throw new AiMemoryError(400, 'the memory must be an object')
  const out = getDefaultMemory()
  for (const key of MEMORY_LISTS) if (Array.isArray(doc[key])) out[key] = doc[key]
  if (typeof doc.updatedAt === 'string') out.updatedAt = doc.updatedAt
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_DOC_BYTES) throw new AiMemoryError(413, 'the memory is too large')
  return out
}

const getRow = (db) => db.prepare("SELECT * FROM ai_memory WHERE id = 'memory'").get()
const docOf = (row) => (row ? JSON.parse(row.body) : null)

function putRow(db, doc, rev, at) {
  const body = JSON.stringify({ ...doc, updatedAt: at })
  db.prepare("INSERT OR REPLACE INTO ai_memory (id, body, rev, sha256, updated_at) VALUES ('memory', ?, ?, ?, ?)").run(body, rev, sha256(body), at)
}

async function write(root, fn) {
  const db = openStoreDb(dataDirOf(root))
  const deadline = Date.now() + WRITE_WAIT_MS
  for (;;) {
    let started = false
    try {
      return tx(db, 'write', () => { started = true; return fn(db) }, { retries: 0 })
    } catch (err) {
      if (started || !(err instanceof BusyError)) throw err
      if (Date.now() >= deadline) throw new AiMemoryError(503, 'The database is busy with another write. Try again in a moment.', { code: 'busy' })
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

export function loadAiMemoryDoc(root) {
  if (!aiMemoryEnabled(root)) return { enabled: false }
  const row = getRow(openStoreDb(dataDirOf(root)))
  return { enabled: true, rev: row?.rev ?? 0, doc: docOf(row), imported: importedAt(dataDirOf(root), 'ai_memory') }
}

export async function writeAiMemory(root, body, { now = () => new Date() } = {}) {
  requireEnabled(root)
  const doc = sanitize(body?.doc)
  return write(root, (db) => {
    const row = getRow(db)
    const have = row?.rev ?? 0
    if (!Number.isInteger(body?.baseRev) || body.baseRev !== have) throw new AiMemoryError(409, 'AI Memory changed since it was read', { code: 'stale', current: { rev: have } })
    putRow(db, doc, have + 1, now().toISOString())
    return { status: 200, rev: have + 1 }
  })
}

function sendJson(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

async function readBody(req, res) {
  const raw = (await readRawBody(req, res, { limit: MAX_LARGE_BODY_BYTES })).toString('utf-8')
  try { return raw ? JSON.parse(raw) : {} } catch { throw new AiMemoryError(400, 'Body is not valid JSON') }
}

const WRITES = { 'PUT /api/ai-memory': writeAiMemory }

/** Handle a request under /api/ai-memory. Returns false for any other URL. */
export async function handleAiMemoryRequest(req, res, url, { root, demoMode = () => false } = {}) {
  if (url !== '/api/ai-memory' && !url.startsWith('/api/ai-memory/')) return false
  try {
    const route = `${req.method} ${url}`
    if (demoMode()) { // the demo keeps everything in the page
      if (route === 'GET /api/ai-memory') sendJson(res, 200, { ok: true, enabled: false, demo: true })
      else sendJson(res, 409, { ok: false, code: 'not_enabled', error: 'Not available in demo mode.' })
      return true
    }
    if (route === 'GET /api/ai-memory') { sendJson(res, 200, { ok: true, ...loadAiMemoryDoc(root) }); return true }
    const run = WRITES[route]
    if (!run) return false
    requireEnabled(root)
    const { status, ...result } = await run(root, await readBody(req, res))
    sendJson(res, status, { ok: true, ...result })
  } catch (err) {
    if (err instanceof AiMemoryError) sendJson(res, err.status, { ok: false, error: err.message, ...err.extra })
    else {
      console.error(`[ai-memory-store] ${err.code || err.name || 'error'}`)
      sendJson(res, err.status || 500, { ok: false, error: 'The request failed' })
    }
  }
  return true
}
