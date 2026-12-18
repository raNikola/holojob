/**
 * The owner's own data about an ad, on the server (TD-02, SQLITE_MIGRATION_PLAN sections 9 and 29). The server is the only master; the browser keeps a read cache.
 *
 * Fields (the ones the scored list does not carry, `OWNER_ROW_FIELDS` of src/modules/jobs/jobListClient.js): notes, extraLinks, sourceUrl, sourceChoice, outreach, aiInsights,
 * tailoredAssets (the index of the tailored files), keptRescoredAt. One row per ad in the table `ad_owner_data`, keyed by the match key like `job_state`; status and Keep stay in
 * job_state and an application with its events and contacts stays in the application tables, so no field here is in two places.
 *
 *   GET  /api/jobs/owner                     { enabled, count, rows: { "<matchKey>": { jobId, rev, updatedAt, ...fields } } }
 *   POST /api/jobs/owner/patch               { key, jobId, patch, baseRev }  one ad, compare-and-set: `baseRev` is the rev the client saw (null: none). 409 `stale` when the row moved.
 *                                            A field set to null is removed. No whole-list route exists.
 *   POST /api/jobs/owner/import/preview      { rows: [{ key, jobId, ...fields }] }  counts only; writes nothing
 *   POST /api/jobs/owner/import              { rows, confirm: true, previewSha, resolutions? }  the one-time move of the browser's copy, per ad:
 *        an ad the server has no row for is added; a row that already holds the same values is left; a row that DIFFERS is a conflict and is never overwritten unless the
 *        request names it in `resolutions` ({ "<key>": "server" | "browser" }); "browser" writes the browser's fields over the server's (an explicit choice), "server" keeps the server's.
 *        The answer says whether every ad is now on the server as the browser had it or as the owner resolved it (`verified`); the browser removes its copy only after that.
 *
 * Off (DEMO_MODE) the routes answer `enabled: false` / 409 `not_enabled` and nothing is read or written. Counts and ids only in every answer
 * except GET, which returns the owner's own data to the owner's own browser. This module is NOT imported by any AI payload builder (tests/js/adOwnerPrivacy.test.js).
 */
import crypto from 'node:crypto'
import { BusyError } from './db/driver.js'
import { claimServerStore, openServerStore, openServerStoreRead, serverStoreOn } from './db/storage.js'
import { tx } from './db/tx.js'
import { MAX_LARGE_BODY_BYTES, readRawBody } from './read-body.js'

export class OwnerDataError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

const MATCH_KEY = /^(url|tcl):.{1,600}$/s
const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_ROWS = 50_000

/** field name -> [column, the largest stored JSON text in bytes, a shape check]. The one list: a field that is not here is refused. */
const isText = (v) => typeof v === 'string'
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const FIELDS = {
  notes: ['notes', 50_000, isText],
  extraLinks: ['extra_links', 50_000, Array.isArray],
  sourceUrl: ['source_url', 4_000, isText],
  sourceChoice: ['source_choice', 4_000, (v) => isText(v) || isObject(v)],
  outreach: ['outreach', 400_000, isObject],
  aiInsights: ['ai_insights', 400_000, isObject],
  tailoredAssets: ['tailored_assets', 4_000_000, isObject],
  keptRescoredAt: ['kept_rescored_at', 100, isText],
}
export const OWNER_FIELDS = Object.keys(FIELDS)

const dataDirOf = (root) => `${root}/data`
export const ownerDataEnabled = (root) => serverStoreOn(dataDirOf(root), 'ad_owner_data') // off in the demo only
const writeDb = (root) => { const db = openServerStore(dataDirOf(root), 'ad_owner_data'); claimServerStore(dataDirOf(root), 'ad_owner_data'); return db } // open (which creates it), then claim
const readDb = (root) => openServerStoreRead(dataDirOf(root), 'ad_owner_data')

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  return JSON.stringify(value)
}
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')

/** The checked fields of one object: only the owner fields, each of its shape and size; null removes. */
function checkedFields(source, { allowNull }) {
  const out = {}
  for (const [name, value] of Object.entries(source ?? {})) {
    if (!(name in FIELDS)) continue
    if (value === null || value === undefined) { if (allowNull) out[name] = null; continue }
    const [, max, ok] = FIELDS[name]
    if (!ok(value)) throw new OwnerDataError(400, `${name} has the wrong shape`)
    if (Buffer.byteLength(JSON.stringify(value)) > max) throw new OwnerDataError(413, `${name} is too large`)
    out[name] = value
  }
  return out
}

function rowOf(r) {
  const row = { jobId: r.job_id, rev: r.rev, updatedAt: r.updated_at }
  for (const [name, [column]] of Object.entries(FIELDS)) if (r[column] !== null && r[column] !== undefined) row[name] = JSON.parse(r[column])
  return row
}

function readAll(root) {
  const db = readDb(root)
  const read = () => Object.fromEntries(db.prepare('SELECT * FROM ad_owner_data ORDER BY match_key').all().map((r) => [r.match_key, rowOf(r)]))
  return db.inTransaction ? read() : tx(db, 'read', read)
}

const WRITE_WAIT_MS = 20000
async function write(root, fn) {
  const db = writeDb(root)
  const deadline = Date.now() + WRITE_WAIT_MS
  for (;;) {
    let started = false
    try {
      return tx(db, 'write', () => { started = true; return fn(db) }, { retries: 0 })
    } catch (err) {
      if (started || !(err instanceof BusyError)) throw err
      if (Date.now() >= deadline) throw new OwnerDataError(503, 'The database is busy with another write. Try again in a moment.', { code: 'busy' })
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

const requireEnabled = (root) => {
  if (!ownerDataEnabled(root)) throw new OwnerDataError(409, 'The server holds no owner data in demo mode (the demo keeps it in the page).', { code: 'not_enabled' })
}

/** A name for the owner data as it stands: changes with any write, a delete or an import, and with nothing else (the revision of this domain). `off` while the flag is off. */
export function ownerStamp(root) {
  if (!ownerDataEnabled(root)) return 'off'
  const db = readDb(root)
  const row = db.inTransaction
    ? db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(rev), 0) AS revs, COALESCE(MAX(updated_at), \'\') AS at FROM ad_owner_data').get()
    : tx(db, 'read', () => db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(rev), 0) AS revs, COALESCE(MAX(updated_at), \'\') AS at FROM ad_owner_data').get())
  return sha256(`${row.n}:${row.revs}:${row.at}`).slice(0, 20)
}

/** The rows, or `{ enabled: false }`. */
export function loadOwnerData(root) {
  if (!ownerDataEnabled(root)) return { enabled: false, count: 0, rows: {}, revision: 'off' }
  const rows = readAll(root)
  return { enabled: true, count: Object.keys(rows).length, rows, revision: ownerStamp(root) }
}

/** One ad's row (the retry of a failed write reads it first). */
export function readOwnerRow(root, body) {
  requireEnabled(root)
  const key = body?.key
  if (typeof key !== 'string' || !MATCH_KEY.test(key)) throw new OwnerDataError(400, 'key must be a job match key')
  const db = readDb(root)
  const read = () => db.prepare('SELECT * FROM ad_owner_data WHERE match_key = ?').get(key)
  const row = db.inTransaction ? read() : tx(db, 'read', read)
  return { status: 200, row: row ? rowOf(row) : null }
}

function put(db, key, jobId, fields, now) {
  const before = db.prepare('SELECT * FROM ad_owner_data WHERE match_key = ?').get(key)
  const merged = {}
  for (const [column] of Object.values(FIELDS)) merged[column] = before ? before[column] : null
  for (const [name, value] of Object.entries(fields)) merged[FIELDS[name][0]] = value === null ? null : JSON.stringify(value)
  const columns = Object.values(FIELDS).map(([column]) => column)
  if (before && columns.every((c) => merged[c] === before[c]) && before.job_id === jobId) return { changed: false, rev: before.rev }
  const rev = before ? before.rev + 1 : 0
  db.prepare(`INSERT OR REPLACE INTO ad_owner_data (match_key, job_id, ${columns.join(', ')}, rev, updated_at) VALUES (?, ?, ${columns.map(() => '?').join(', ')}, ?, ?)`)
    .run(key, jobId, ...columns.map((c) => merged[c]), rev, now)
  return { changed: true, rev }
}

/** One ad, one transaction, compare-and-set on `rev`. */
export function patchOwnerData(root, body, { now = () => new Date() } = {}) {
  requireEnabled(root)
  const { key, jobId, patch } = body ?? {}
  if (typeof key !== 'string' || !MATCH_KEY.test(key)) throw new OwnerDataError(400, 'key must be a job match key')
  if (typeof jobId !== 'string' || !JOB_ID.test(jobId)) throw new OwnerDataError(400, 'jobId is not valid')
  if (!isObject(patch) || Object.keys(patch).length === 0) throw new OwnerDataError(400, 'patch must be an object of owner fields')
  const unknown = Object.keys(patch).filter((name) => !(name in FIELDS))
  if (unknown.length) throw new OwnerDataError(400, `unknown owner field: ${unknown[0]}`)
  if (!('baseRev' in body) || !(body.baseRev === null || Number.isInteger(body.baseRev))) throw new OwnerDataError(400, 'baseRev must be the rev the client saw, or null')
  const fields = checkedFields(patch, { allowNull: true })
  return write(root, (db) => {
    const current = db.prepare('SELECT * FROM ad_owner_data WHERE match_key = ?').get(key)
    if ((current ? current.rev : null) !== body.baseRev) throw new OwnerDataError(409, 'this ad changed since it was read', { code: 'stale', current: current ? rowOf(current) : null })
    const { changed, rev } = put(db, key, jobId, fields, now().toISOString())
    return { status: 200, changed, rev }
  })
}

/** Removes the row of an ad the owner deleted (a hand-entered job). */
export function removeOwnerData(root, jobId) {
  if (!ownerDataEnabled(root)) return Promise.resolve({ removed: 0 })
  return write(root, (db) => ({ removed: db.prepare('DELETE FROM ad_owner_data WHERE job_id = ?').run(jobId).changes }))
}

// --- the one-time import of the browser's copy ----------------------------------------------------

function sanitizeRows(rows) {
  if (!Array.isArray(rows)) throw new OwnerDataError(400, 'rows must be a list')
  if (rows.length > MAX_ROWS) throw new OwnerDataError(413, 'too many rows')
  const clean = new Map()
  let invalid = 0
  let duplicates = 0
  for (const row of rows) {
    if (!isObject(row) || typeof row.key !== 'string' || !MATCH_KEY.test(row.key) || typeof row.jobId !== 'string' || !JOB_ID.test(row.jobId)) { invalid += 1; continue }
    let fields
    try { fields = checkedFields(row, { allowNull: false }) } catch { invalid += 1; continue }
    if (!Object.keys(fields).length) continue // an ad with no owner data is nothing to move
    if (clean.has(row.key)) { duplicates += 1; continue }
    clean.set(row.key, { jobId: row.jobId, fields })
  }
  return { rows: clean, invalid, duplicates }
}

/** The plan against the server rows. Pure. */
function planImport(rows, server) {
  const counts = { withOwnerData: rows.size, toAdd: 0, alreadyThere: 0, conflicts: 0 }
  const add = []
  const same = []
  const conflicts = []
  const addMissing = {} // key -> the fields the server row lacks
  for (const [key, { jobId, fields }] of rows) {
    const have = server[key]
    if (!have) { counts.toAdd += 1; add.push(key); continue }
    // A field the server row lacks is added; a field it holds with another value is a conflict (the server's stays unless the owner chooses the browser's).
    const differing = Object.keys(fields).filter((name) => have[name] !== undefined && canonicalJson(have[name]) !== canonicalJson(fields[name]))
    const missing = Object.keys(fields).filter((name) => have[name] === undefined)
    if (missing.length) { addMissing[key] = missing; if (!differing.length) counts.toAdd += 1 }
    if (!differing.length) { if (!missing.length) { counts.alreadyThere += 1; same.push(key) } continue }
    counts.conflicts += 1
    conflicts.push({ key, jobId, fields: differing })
  }
  return { counts, add, same, conflicts, addMissing }
}

const previewShaOf = (rows, server) => sha256(canonicalJson({ rows: Object.fromEntries(rows), server }))

export function previewOwnerImport(root, body) {
  requireEnabled(root)
  const { rows, invalid, duplicates } = sanitizeRows(body?.rows)
  const server = readAll(root)
  const plan = planImport(rows, server)
  return { status: 200, dryRun: true, previewSha: previewShaOf(rows, server), invalid, duplicates, counts: plan.counts, conflicts: plan.conflicts.map(({ jobId, fields }) => ({ jobId, fields })) }
}

export function applyOwnerImport(root, body, { now = () => new Date() } = {}) {
  requireEnabled(root)
  if (body?.confirm !== true) throw new OwnerDataError(409, 'The import needs { "confirm": true }')
  const { rows, invalid, duplicates } = sanitizeRows(body?.rows)
  const resolutions = isObject(body.resolutions) ? body.resolutions : {}
  return write(root, (db) => {
    const server = readAll(root)
    if (body.previewSha !== previewShaOf(rows, server)) throw new OwnerDataError(409, 'previewSha does not match the rows and the current server data; run the preview again', { code: 'stale_preview' })
    const plan = planImport(rows, server)
    const at = now().toISOString()
    let written = 0
    for (const key of plan.add) if (put(db, key, rows.get(key).jobId, rows.get(key).fields, at).changed) written += 1
    for (const [key, names] of Object.entries(plan.addMissing)) {
      if (put(db, key, server[key].jobId, Object.fromEntries(names.map((n) => [n, rows.get(key).fields[n]])), at).changed) written += 1
    }
    const kept = []
    const chosen = []
    for (const { key } of plan.conflicts) {
      const choice = resolutions[key]
      if (choice === 'browser') {
        // (the fields the server lacked were added above; this writes the contested ones too)
        // an explicit choice: the browser's fields over the server's, the server row's rev is the one the preview saw (the preview hash covers it)
        if (put(db, key, server[key].jobId, rows.get(key).fields, at).changed) written += 1
        chosen.push(key)
      } else if (choice === 'server') kept.push(key)
    }
    // Verify by reading back: every ad the browser had is on the server as the browser had it, or as the owner resolved it.
    const after = readAll(root)
    let verifiedAds = 0
    const unresolved = []
    for (const [key, { fields }] of rows) {
      const row = after[key]
      const asBrowser = row && Object.keys(fields).every((name) => canonicalJson(row[name] ?? null) === canonicalJson(fields[name]))
      // an ad the owner resolved with "server" counts as verified only once its missing fields are on the server too (written above)
      if (asBrowser || kept.includes(key)) verifiedAds += 1
      else unresolved.push(key)
    }
    return {
      status: 200, dryRun: false, changed: written > 0, written, invalid, duplicates, counts: plan.counts, resolved: { browser: chosen.length, server: kept.length },
      unresolvedConflicts: unresolved.length, verifiedAds, verified: unresolved.length === 0 && invalid === 0,
    }
  })
}

// --- routes ----------------------------------------------------------------------------------------

function sendJson(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

async function readBody(req, res) {
  const raw = (await readRawBody(req, res, { limit: MAX_LARGE_BODY_BYTES })).toString('utf-8')
  try { return raw ? JSON.parse(raw) : {} } catch { throw new OwnerDataError(400, 'Body is not valid JSON') }
}

const POSTS = {
  '/api/jobs/owner/one': readOwnerRow,
  '/api/jobs/owner/patch': patchOwnerData,
  '/api/jobs/owner/import/preview': previewOwnerImport,
  '/api/jobs/owner/import': applyOwnerImport,
}

/** Handle a request under /api/jobs/owner. Returns false for any other URL. */
export async function handleOwnerDataRequest(req, res, url, { root, now } = {}) {
  if (url !== '/api/jobs/owner' && !url.startsWith('/api/jobs/owner/')) return false
  try {
    if (req.method === 'GET' && url === '/api/jobs/owner') {
      // `?since=<revision>`: the rows are sent only when this domain moved (a change to the list, a status or an application does not move it)
      const since = new URL(req.url ?? url, 'http://local').searchParams.get('since')
      if (since && ownerDataEnabled(root) && since === ownerStamp(root)) {
        sendJson(res, 200, { ok: true, enabled: true, unchanged: true, revision: since })
        return true
      }
      sendJson(res, 200, { ok: true, ...loadOwnerData(root) })
      return true
    }
    const handler = req.method === 'POST' ? POSTS[url] : undefined
    if (!handler) {
      sendJson(res, 404, { error: 'API route not found' })
      return true
    }
    const result = await handler(root, await readBody(req, res), { ...(now ? { now } : {}) })
    const { status, ...rest } = result
    sendJson(res, status, { ok: true, ...rest })
  } catch (e) {
    sendJson(res, e instanceof OwnerDataError ? e.status : 500, { error: e instanceof OwnerDataError ? e.message : 'The owner data could not be read or written.', ...(e.extra ?? {}) })
  }
  return true
}
