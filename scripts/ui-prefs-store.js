/**
 * The owner's interface preferences on the server (TD-02, owner decision 2026-12-16: the browser keeps no business or preference data, only a disposable read cache).
 * Today one preference: `jobsFilters`, the filters of the Jobs list. One small private file, `data/config/ui-prefs.json` (600), written whole with a revision.
 *
 *   GET /api/ui-prefs                 { ok, rev, prefs }
 *   PUT /api/ui-prefs  { prefs, baseRev }   the keys named replace the stored ones; 409 `stale` (with the current prefs) when `baseRev` is not the stored revision
 *
 * A key outside PREF_KEYS is refused; a value over its size cap is refused. Nothing here is business data: it is never read by an AI payload builder.
 */
import fs from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { MAX_JSON_BODY_BYTES, readRawBody } from './read-body.js'

const PREF_KEYS = { jobsFilters: 8_000 } // key -> the largest stored JSON text, bytes
const file = (root) => path.join(root, 'data/config/ui-prefs.json')

class PrefsError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

export function loadPrefs(root) {
  try {
    const doc = JSON.parse(fs.readFileSync(file(root), 'utf8'))
    if (doc && typeof doc === 'object' && Number.isInteger(doc.rev) && doc.prefs && typeof doc.prefs === 'object') return { rev: doc.rev, prefs: doc.prefs }
  } catch { /* none yet, or unreadable: no preferences */ }
  return { rev: 0, prefs: {} }
}

export function savePrefs(root, body) {
  const incoming = body?.prefs
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) throw new PrefsError(400, 'prefs must be an object')
  for (const [key, value] of Object.entries(incoming)) {
    if (!(key in PREF_KEYS)) throw new PrefsError(400, `unknown preference: ${key}`)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new PrefsError(400, `${key} must be an object`)
    if (Buffer.byteLength(JSON.stringify(value)) > PREF_KEYS[key]) throw new PrefsError(413, `${key} is too large`)
  }
  const current = loadPrefs(root)
  if (!Number.isInteger(body.baseRev) || body.baseRev !== current.rev) throw new PrefsError(409, 'the preferences changed since they were read', { code: 'stale', current })
  const next = { rev: current.rev + 1, prefs: { ...current.prefs, ...incoming } }
  fs.mkdirSync(path.dirname(file(root)), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(file(root), `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
  return next
}

function send(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

/** Handle /api/ui-prefs. Returns false for any other URL. */
export async function handleUiPrefsRequest(req, res, url, { root } = {}) {
  if (url !== '/api/ui-prefs') return false
  try {
    if (req.method === 'GET') {
      send(res, 200, { ok: true, ...loadPrefs(root) })
    } else if (req.method === 'PUT') {
      const raw = (await readRawBody(req, res, { limit: MAX_JSON_BODY_BYTES })).toString('utf-8')
      let body
      try { body = raw ? JSON.parse(raw) : {} } catch { throw new PrefsError(400, 'Body is not valid JSON') }
      send(res, 200, { ok: true, ...savePrefs(root, body) })
    } else {
      res.setHeader('Allow', 'GET, PUT')
      send(res, 405, { error: 'Method not allowed' })
    }
  } catch (e) {
    send(res, e instanceof PrefsError ? e.status : 500, { error: e instanceof PrefsError ? e.message : 'The preferences could not be read or written.', ...(e.extra ?? {}) })
  }
  return true
}
