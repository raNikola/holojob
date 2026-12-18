/**
 * The candidate's profile and the intelligence built from it, on the server (TD-02, owner brief 2026-12-16: the server is the single master, the browser keeps nothing of its own).
 *
 * One table, `candidate_docs`, two rows: `profile` and `intelligence`, each with its own revision. The two are ONE VERSIONED UNIT: the intelligence row records `profile_rev`, the
 * profile revision it was built for. A write never goes backward there. (The one-time import of a browser's own copy existed from the `profile-server-ready` tag and is gone in the cleanup tag.)
 *
 *   GET  /api/candidate                  { enabled, profile: { rev, doc }, intelligence: { rev, profileRev, stale, doc } }   (`?profile=<rev>&intelligence=<rev>`: a document the caller holds is not sent again)
 *   PUT  /api/candidate/profile          { doc, baseRev, markIntelligenceStale? }   compare-and-set: 409 `stale` (with the current rev) when `baseRev` is not the stored one
 *   PUT  /api/candidate/intelligence     { doc, baseRev, profileRev }              the same, and `profileRev` is the profile revision the document was built for
 *
 * Off (the demo, or profile files that were never cut over: scripts/candidate_cutover.py) the routes answer `enabled: false` / 409 `not_enabled`; the page then holds the documents in memory only.
 * On: the JSON files `data/profile/candidate-profile.json` and `data/intelligence/candidate-intelligence.json` are a DERIVED PROJECTION: written here after each commit (and healed at
 * start and on every read) for the Python readers, the redaction and the backups that still read files. Nothing but this module writes them (tests/js/candidateStore.test.js).
 * Answers carry counts, revisions and ids; only GET returns the documents, to the owner's own browser. This module is NOT imported by any AI payload builder (tests/js/candidatePrivacy.test.js).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { backupBeforeWrite } from './auto-backup.js'
import { importedAt } from './server-imports.js'
import { BusyError } from './db/driver.js'
import { claimServerStore, openServerStore, openServerStoreRead, serverStoreOn } from './db/storage.js'
import { tx } from './db/tx.js'
import { MAX_LARGE_BODY_BYTES, readRawBody } from './read-body.js'
import { assertSafeToReplace } from './save-guard.js'

export class CandidateError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

const DOMAINS = ['profile', 'intelligence']
const FILES = { profile: 'data/profile/candidate-profile.json', intelligence: 'data/intelligence/candidate-intelligence.json' }
const MAX_DOC_BYTES = 20 * 1024 * 1024
const dataDirOf = (root) => `${root}/data`
export const candidateEnabled = (root) => serverStoreOn(dataDirOf(root), 'candidate_data') // false in the demo, and on an install never cut over from its files
const writeDb = (root) => { const db = openServerStore(dataDirOf(root), 'candidate_data'); claimServerStore(dataDirOf(root), 'candidate_data'); return db } // open (which creates it), then claim
const readDb = (root) => openServerStoreRead(dataDirOf(root), 'candidate_data')
/**
 * The browser's own copy of the profile or the intelligence is taken by the server in DEMO MODE only (the demo mirrors its example profile through the whole-file routes and the run
 * requests). Everywhere else those paths are closed, whatever the flag says: with the flag off the page holds nothing it may send, and a flag that cannot be read must not open them.
 */
export const demoModeOn = () => ['1', 'true'].includes((process.env.DEMO_MODE ?? '').toLowerCase())

/** False when the flag cannot be read (for start-up healing only; never used to open a write path). */
export function candidateEnabledOrFalse(root) {
  try { return candidateEnabled(root) } catch { return false }
}
export const projectionPath = (root, domain) => path.join(root, FILES[domain])

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  return JSON.stringify(value)
}
const textOf = (doc) => JSON.stringify(doc, null, 2)
/** What "the same profile" means: the stamps a save adds (updatedAt, profileVersion) and the transient marks are not content, so the server's mirror and a browser's copy of one version are equal. */
function comparableProfile(doc) {
  if (!isObject(doc)) return doc
  const rest = { ...doc }
  delete rest._confidence
  delete rest._editedFields
  const meta = isObject(doc.meta) ? { ...doc.meta } : {}
  delete meta.updatedAt
  delete meta.profileVersion
  return { ...rest, meta }
}
const sameProfile = (a, b) => canonicalJson(comparableProfile(a)) === canonicalJson(comparableProfile(b))

const requireEnabled = (root) => {
  if (!candidateEnabled(root)) throw new CandidateError(409, 'The profile is still in its JSON files: stop the server and run scripts/candidate_cutover.py --confirm.', { code: 'not_enabled' })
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
      if (Date.now() >= deadline) throw new CandidateError(503, 'The database is busy with another write. Try again in a moment.', { code: 'busy' })
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

function rowsOf(db) {
  const read = () => Object.fromEntries(db.prepare('SELECT * FROM candidate_docs').all().map((r) => [r.domain, r]))
  return db.inTransaction ? read() : tx(db, 'read', read)
}

/** One domain as the routes show it. `doc` is null when there is none (never written, or reset). */
function viewOf(row, { withDoc = true } = {}) {
  if (!row) return { rev: 0, doc: null, exists: false }
  const doc = JSON.parse(row.body)
  const view = { rev: row.rev, exists: doc !== null, updatedAt: row.updated_at, ...(row.domain === 'intelligence' ? { profileRev: row.profile_rev, stale: row.stale === 1 } : {}) }
  return withDoc ? { ...view, doc } : view
}

/** The stored documents. `since` = { profile: rev, intelligence: rev } the caller already holds: such a document is left out (`unchanged: true`). */
export function loadCandidate(root, since = {}) {
  if (!candidateEnabled(root)) return { enabled: false }
  const rows = rowsOf(readDb(root))
  healProjections(root, rows)
  const out = { enabled: true, imported: importedAt(dataDirOf(root), 'candidate') }
  for (const domain of DOMAINS) {
    const held = Number.isInteger(since[domain]) ? since[domain] : null
    out[domain] = held !== null && rows[domain] && rows[domain].rev === held ? { ...viewOf(rows[domain], { withDoc: false }), unchanged: true } : viewOf(rows[domain])
  }
  return out
}

/** The revision of each domain, for /api/jobs/revisions: changes with a write and with nothing else. `off` while the flag is off. */
export function candidateStamps(root) {
  if (!candidateEnabled(root)) return { profile: 'off', intelligence: 'off' }
  const rows = rowsOf(readDb(root))
  return { profile: `p${rows.profile?.rev ?? 0}`, intelligence: `i${rows.intelligence?.rev ?? 0}:${rows.intelligence?.profile_rev ?? 0}:${rows.intelligence?.stale ?? 0}:p${rows.profile?.rev ?? 0}` }
}

/** The stored document of a domain, or null (off, none, reset). The one reader for server code that needs the profile or the intelligence while the flag is on. */
export function readDoc(root, domain) {
  if (!candidateEnabled(root)) return null
  const row = rowsOf(readDb(root))[domain]
  return row ? JSON.parse(row.body) : null
}

// --- the derived projection ------------------------------------------------------------------------

function writeProjection(root, domain, body) {
  const file = projectionPath(root, domain)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(file, body, { mode: PRIVATE_FILE_MODE })
}

/** Rewrites a projection file that does not equal the stored document (a write that died between commit and projection, a restore that put an old file back). Never throws. */
export function healProjections(root, rows = rowsOf(readDb(root))) {
  let healed = 0
  for (const domain of DOMAINS) {
    const row = rows[domain]
    if (!row || row.body === 'null') continue
    try {
      let current = null
      try { current = fs.readFileSync(projectionPath(root, domain), 'utf8') } catch { /* missing: written below */ }
      if (current !== row.body) { writeProjection(root, domain, row.body); healed += 1 }
    } catch (e) {
      console.error(`[candidate-store] the ${domain} projection could not be written: ${e.code || 'error'}`)
    }
  }
  return healed
}

/** Server start and before a run that reads the files: the projections equal the database. */
export function syncProjections(root) {
  return candidateEnabled(root) ? healProjections(root) : 0
}

// --- writes -----------------------------------------------------------------------------------------

function checkedDoc(doc, label) {
  if (!isObject(doc)) throw new CandidateError(400, `${label} must be an object`)
  if (Buffer.byteLength(JSON.stringify(doc)) > MAX_DOC_BYTES) throw new CandidateError(413, `${label} is too large`)
  return JSON.parse(JSON.stringify(doc))
}

/** What the server stores of a profile the browser saves: no transient marks, a save stamp (as the file writer always did). The import keeps the stamp it was given. */
function profileForStore(doc, { stamp, now }) {
  const clone = checkedDoc(doc, 'profile')
  delete clone._confidence
  delete clone._editedFields
  if (stamp) clone.meta = { ...clone.meta, updatedAt: now.toISOString(), profileVersion: clone.meta?.profileVersion || '1.0' }
  return clone
}
function intelligenceForStore(doc) {
  return checkedDoc(doc, 'intelligence')
}

function putRow(db, domain, { body, rev, profileRev = null, stale = 0, at }) {
  db.prepare('INSERT OR REPLACE INTO candidate_docs (domain, body, rev, profile_rev, stale, sha256, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(domain, body, rev, profileRev, stale, sha256(body), at)
}

const getRow = (db, domain) => db.prepare('SELECT * FROM candidate_docs WHERE domain = ?').get(domain)
const docOfRow = (row) => (row ? JSON.parse(row.body) : null)

function assertBase(row, body, domain) {
  const have = row ? row.rev : 0
  if (!Number.isInteger(body?.baseRev) || body.baseRev !== have) {
    throw new CandidateError(409, `the ${domain} changed since it was read`, { code: 'stale', current: { rev: have, ...(row?.domain === 'intelligence' ? { profileRev: row.profile_rev } : {}) } })
  }
}

/** The guard and the automatic backup of the file the old server wrote: before the commit, so a refusal or a failed backup changes nothing. */
function guardAndBackup(root, domain, existingDoc, incomingDoc, text) {
  assertSafeToReplace(domain, existingDoc, incomingDoc)
  backupBeforeWrite(projectionPath(root, domain), text, { dataRoot: path.resolve(dataDirOf(root)) })
}

function afterCommit(root, domain, body) {
  try { writeProjection(root, domain, body); return true } catch (e) {
    console.error(`[candidate-store] the ${domain} projection could not be written: ${e.code || 'error'}`)
    return false
  }
}

/** One profile write, compare-and-set. `markIntelligenceStale` (an import) flags the intelligence as built for an older profile. */
export function writeProfile(root, body, { now = () => new Date() } = {}) {
  requireEnabled(root)
  const doc = profileForStore(body?.doc, { stamp: true, now: now() })
  const text = textOf(doc)
  const result = write(root, (db) => {
    const row = getRow(db, 'profile')
    assertBase(row, body, 'profile')
    const existing = docOfRow(row)
    if (existing && sameProfile(existing, doc)) return { status: 200, changed: false, rev: row.rev, savedAt: existing.meta?.updatedAt ?? null }
    guardAndBackup(root, 'profile', existing, doc, text)
    const rev = (row ? row.rev : 0) + 1
    putRow(db, 'profile', { body: text, rev, at: now().toISOString() })
    if (body.markIntelligenceStale === true && getRow(db, 'intelligence')) db.prepare('UPDATE candidate_docs SET stale = 1 WHERE domain = ?').run('intelligence')
    return { status: 200, changed: true, rev, savedAt: doc.meta.updatedAt, text }
  })
  return result.then((r) => {
    if (r.changed) r.projection = afterCommit(root, 'profile', r.text)
    delete r.text
    return r
  })
}

/** One intelligence write. `profileRev` is the profile revision it was built for: not a future one, not older than the stored one. An identical document built for the same profile writes nothing. */
export function writeIntelligence(root, body, { now = () => new Date() } = {}) {
  requireEnabled(root)
  const doc = intelligenceForStore(body?.doc)
  const text = textOf(doc)
  if (!Number.isInteger(body?.profileRev) || body.profileRev < 0) throw new CandidateError(400, 'profileRev must be the profile revision the intelligence was built for')
  const result = write(root, (db) => {
    const row = getRow(db, 'intelligence')
    assertBase(row, body, 'intelligence')
    const profile = getRow(db, 'profile')
    const profileNow = profile ? profile.rev : 0
    if (body.profileRev > profileNow) throw new CandidateError(409, 'the intelligence names a profile revision the server does not have', { code: 'profile_moved', current: { rev: profileNow } })
    if (row && row.profile_rev !== null && body.profileRev < row.profile_rev) throw new CandidateError(409, 'the intelligence was built for an older profile than the stored one', { code: 'profile_moved', current: { rev: profileNow, profileRev: row.profile_rev } })
    const builtForCurrent = body.profileRev === profileNow
    const stale = row && !builtForCurrent ? row.stale : 0
    if (row && sha256(text) === row.sha256 && row.profile_rev === body.profileRev && row.stale === stale) return { status: 200, changed: false, rev: row.rev, profileRev: row.profile_rev, stale: row.stale === 1 }
    guardAndBackup(root, 'intelligence', docOfRow(row), doc, text)
    const rev = (row ? row.rev : 0) + 1
    putRow(db, 'intelligence', { body: text, rev, profileRev: body.profileRev, stale, at: now().toISOString() })
    return { status: 200, changed: true, rev, profileRev: body.profileRev, stale: stale === 1, text }
  })
  return result.then((r) => {
    if (r.changed) r.projection = afterCommit(root, 'intelligence', r.text)
    delete r.text
    return r
  })
}

/**
 * The reset (Settings; called by scripts/profile-reset.js, synchronous like it): both documents become "none" at a higher revision, so another browser holding the old revision is refused, never merged back. The files the reset moved
 * away stay away (the projection of a "none" row is no file).
 */
/** A backup's profile and intelligence put into an install that holds neither yet (backup-handler.js): the exact text, one transaction, then the files. */
export function restoreDocuments(root, documents) {
  return write(root, (db) => {
    const at = new Date().toISOString()
    for (const domain of DOMAINS) { // the profile first: the intelligence names its revision
      if (documents[domain] === undefined) continue
      const row = getRow(db, domain)
      const profileRev = domain === 'intelligence' ? (getRow(db, 'profile')?.rev ?? 0) : null
      putRow(db, domain, { body: documents[domain], rev: (row ? row.rev : 0) + 1, profileRev, at })
    }
  }).then(() => { for (const [domain, body] of Object.entries(documents)) afterCommit(root, domain, body) })
}

export function resetCandidate(root, { now = () => new Date() } = {}) {
  if (!candidateEnabled(root)) return { reset: false }
  const db = readDb(root)
  return tx(db, 'write', () => {
    const at = now().toISOString()
    for (const domain of DOMAINS) {
      const row = getRow(db, domain)
      if (row && row.body !== 'null') putRow(db, domain, { body: 'null', rev: row.rev + 1, profileRev: null, stale: 0, at })
    }
    return { reset: true }
  })
}

// --- routes ------------------------------------------------------------------------------------------

function sendJson(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

async function readBody(req, res) {
  const raw = (await readRawBody(req, res, { limit: MAX_LARGE_BODY_BYTES })).toString('utf-8')
  try { return raw ? JSON.parse(raw) : {} } catch { throw new CandidateError(400, 'Body is not valid JSON') }
}

const WRITES = {
  'PUT /api/candidate/profile': writeProfile,
  'PUT /api/candidate/intelligence': writeIntelligence,
}

/** Handle a request under /api/candidate. Returns false for any other URL. */
export async function handleCandidateRequest(req, res, url, { root, now, demoMode = () => false } = {}) {
  if (url !== '/api/candidate' && !url.startsWith('/api/candidate/')) return false
  try {
    if (demoMode()) { // the demo has its own profile in the page: the server holds none for it
      if (req.method === 'GET' && url === '/api/candidate') sendJson(res, 200, { ok: true, enabled: false, demo: true })
      else sendJson(res, 409, { error: 'The demo does not use the server profile.', code: 'not_enabled' })
      return true
    }
    if (req.method === 'GET' && url === '/api/candidate') {
      const query = new URL(req.url ?? url, 'http://local').searchParams
      const since = Object.fromEntries(DOMAINS.map((d) => [d, query.has(d) ? Number(query.get(d)) : null]))
      sendJson(res, 200, { ok: true, ...loadCandidate(root, since) })
      return true
    }
    const handler = WRITES[`${req.method} ${url}`]
    if (!handler) {
      sendJson(res, 404, { error: 'API route not found' })
      return true
    }
    const { status, ...rest } = await handler(root, await readBody(req, res), { ...(now ? { now } : {}) })
    sendJson(res, status, { ok: true, ...rest })
  } catch (e) {
    if (e instanceof CandidateError) sendJson(res, e.status, { error: e.message, ...e.extra })
    else if (e?.code === 'would_lose_data' || e?.code === 'backup_failed') sendJson(res, e.status ?? 500, { ok: false, code: e.code, error: e.message }) // the save guard and the automatic backup
    else sendJson(res, 500, { error: 'The profile could not be read or written.' })
  }
  return true
}
