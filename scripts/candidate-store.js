/**
 * The candidate's profile and the intelligence built from it, on the server (TD-02, owner brief 2026-12-16: the server is the single master, the browser keeps nothing of its own).
 *
 * One table, `candidate_docs`, two rows: `profile` and `intelligence`, each with its own revision. The two are ONE VERSIONED UNIT: the intelligence row records `profile_rev`, the
 * profile revision it was built for. A write never goes backward there, and the one-time browser import takes a pair or neither (the owner's choice is for the unit, never per
 * document, so a newer profile from one browser is never paired with an older intelligence from another).
 *
 *   GET  /api/candidate                  { enabled, profile: { rev, doc }, intelligence: { rev, profileRev, stale, doc } }   (`?profile=<rev>&intelligence=<rev>`: a document the caller holds is not sent again)
 *   PUT  /api/candidate/profile          { doc, baseRev, markIntelligenceStale? }   compare-and-set: 409 `stale` (with the current rev) when `baseRev` is not the stored one
 *   PUT  /api/candidate/intelligence     { doc, baseRev, profileRev }              the same, and `profileRev` is the profile revision the document was built for
 *   POST /api/candidate/import/preview   { profile, intelligence, intelligenceStale? }   counts only; writes nothing
 *   POST /api/candidate/import           { profile, intelligence, confirm: true, previewSha, resolution: 'server' | 'browser' }   the one-time move of a browser's pair
 *
 * Off (`storage.json` "candidate_data": "json", the default) the routes answer `enabled: false` / 409 `not_enabled` and the browser stays the master, as before.
 * On: the JSON files `data/profile/candidate-profile.json` and `data/intelligence/candidate-intelligence.json` are a DERIVED PROJECTION: written here after each commit (and healed at
 * start and on every read) for the Python readers, the redaction and the backups that still read files. Nothing but this module writes them (tests/js/candidateStore.test.js).
 * Answers carry counts, revisions and ids; only GET returns the documents, to the owner's own browser. This module is NOT imported by any AI payload builder (tests/js/candidatePrivacy.test.js).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { backupBeforeWrite } from './auto-backup.js'
import { importedAt, recordImport } from './server-imports.js'
import { BusyError } from './db/driver.js'
import { openStoreDb, storageBackend } from './db/storage.js'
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
export const candidateEnabled = (root) => storageBackend(dataDirOf(root), 'candidate_data') === 'sqlite'
/**
 * For the LEGACY paths that still take the browser's copy (the two whole-file saves, the copies on a discovery / tailor / Re-scrape request): false when the flag cannot be read.
 * Those paths end with the cleanup tag; a store that cannot say which is master is refused loudly everywhere else.
 */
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
  if (!candidateEnabled(root)) throw new CandidateError(409, 'The server does not hold the profile yet (storage flag candidate_data is not sqlite).', { code: 'not_enabled' })
}

const WRITE_WAIT_MS = 20000
async function write(root, fn) {
  const db = openStoreDb(dataDirOf(root))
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
  const rows = rowsOf(openStoreDb(dataDirOf(root)))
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
  const rows = rowsOf(openStoreDb(dataDirOf(root)))
  return { profile: `p${rows.profile?.rev ?? 0}`, intelligence: `i${rows.intelligence?.rev ?? 0}:${rows.intelligence?.profile_rev ?? 0}:${rows.intelligence?.stale ?? 0}:p${rows.profile?.rev ?? 0}` }
}

/** The stored document of a domain, or null (off, none, reset). The one reader for server code that needs the profile or the intelligence while the flag is on. */
export function readDoc(root, domain) {
  if (!candidateEnabled(root)) return null
  const row = rowsOf(openStoreDb(dataDirOf(root)))[domain]
  return row ? JSON.parse(row.body) : null
}

// --- the derived projection ------------------------------------------------------------------------

function writeProjection(root, domain, body) {
  const file = projectionPath(root, domain)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(file, body, { mode: PRIVATE_FILE_MODE })
}

/** Rewrites a projection file that does not equal the stored document (a write that died between commit and projection, a restore that put an old file back). Never throws. */
export function healProjections(root, rows = rowsOf(openStoreDb(dataDirOf(root)))) {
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
export function resetCandidate(root, { now = () => new Date() } = {}) {
  if (!candidateEnabled(root)) return { reset: false }
  const db = openStoreDb(dataDirOf(root))
  return tx(db, 'write', () => {
    const at = now().toISOString()
    for (const domain of DOMAINS) {
      const row = getRow(db, domain)
      if (row && row.body !== 'null') putRow(db, domain, { body: 'null', rev: row.rev + 1, profileRev: null, stale: 0, at })
    }
    return { reset: true }
  })
}

// --- the one-time import of a browser's pair ----------------------------------------------------------

/** What a browser sends: a profile and, optionally, the intelligence built from it. Without a profile there is nothing to move (an intelligence alone has no unit). */
function sanitizePair(body) {
  const profile = body?.profile
  const intelligence = body?.intelligence
  let invalid = 0
  let p = null
  let i = null
  if (profile !== undefined && profile !== null) { if (isObject(profile)) p = profileForStore(profile, { stamp: false }); else invalid += 1 }
  if (intelligence !== undefined && intelligence !== null) { if (isObject(intelligence)) i = intelligenceForStore(intelligence); else invalid += 1 }
  if (i && !p) { i = null; invalid += 1 }
  return { profile: p, intelligence: i, invalid }
}

function planPair(pair, rows) {
  const state = (domain, doc) => {
    if (!doc) return 'none'
    const row = rows[domain]
    if (!row || row.body === 'null') return 'add'
    const stored = JSON.parse(row.body)
    return (domain === 'profile' ? sameProfile(stored, doc) : canonicalJson(stored) === canonicalJson(doc)) ? 'same' : 'differs'
  }
  const profile = state('profile', pair.profile)
  const intelligence = state('intelligence', pair.intelligence)
  const conflict = profile === 'differs' || intelligence === 'differs'
  // The unit: a browser pair is taken whole or not at all. A profile that is the server's own and an intelligence the server lacks is added; any difference is the owner's choice.
  return { profile, intelligence, conflict, counts: { profile, intelligence, conflict: conflict ? 1 : 0 } }
}

const previewShaOf = (pair, rows, stale) => sha256(canonicalJson({ pair: { profile: pair.profile, intelligence: pair.intelligence }, stale: stale === true, server: Object.fromEntries(DOMAINS.map((d) => [d, rows[d] ? [rows[d].rev, rows[d].sha256] : null])) }))

export function previewCandidateImport(root, body) {
  requireEnabled(root)
  const pair = sanitizePair(body)
  const rows = rowsOf(openStoreDb(dataDirOf(root)))
  const plan = planPair(pair, rows)
  const newer = (domain) => {
    const mine = domain === 'profile' ? pair.profile?.meta?.updatedAt : pair.intelligence?.meta?.generatedAt
    const theirs = rows[domain] && rows[domain].body !== 'null' ? (domain === 'profile' ? JSON.parse(rows[domain].body).meta?.updatedAt : JSON.parse(rows[domain].body).meta?.generatedAt) : null
    return typeof mine === 'string' && typeof theirs === 'string' ? (mine > theirs ? 'browser' : mine < theirs ? 'server' : 'same') : 'unknown'
  }
  return { status: 200, dryRun: true, previewSha: previewShaOf(pair, rows, body?.intelligenceStale), invalid: pair.invalid, counts: plan.counts, newer: plan.conflict ? { profile: newer('profile'), ...(pair.intelligence ? { intelligence: newer('intelligence') } : {}) } : null }
}

export function applyCandidateImport(root, body, { now = () => new Date() } = {}) {
  requireEnabled(root)
  if (body?.confirm !== true) throw new CandidateError(409, 'The import needs { "confirm": true }')
  const pair = sanitizePair(body)
  const stale = body.intelligenceStale === true
  const result = write(root, (db) => {
    const rows = rowsOf(db)
    if (body.previewSha !== previewShaOf(pair, rows, body.intelligenceStale)) throw new CandidateError(409, 'previewSha does not match the browser data and the current server data; run the preview again', { code: 'stale_preview' })
    const plan = planPair(pair, rows)
    if (plan.conflict && body.resolution !== 'server' && body.resolution !== 'browser') throw new CandidateError(409, 'the browser and the server differ: choose "server" (keep the server\'s, the default) or "browser"', { code: 'needs_resolution' })
    const takeBrowser = plan.conflict ? body.resolution === 'browser' : true
    const at = now().toISOString()
    const text = {}
    let written = 0
    let profileWritten = false
    if (takeBrowser && pair.profile && plan.profile !== 'same') {
      const body1 = textOf(pair.profile)
      putRow(db, 'profile', { body: body1, rev: (rows.profile ? rows.profile.rev : 0) + 1, at })
      text.profile = body1
      profileWritten = true
      written += 1
    }
    if (takeBrowser && pair.intelligence && (plan.intelligence !== 'same' || profileWritten)) {
      // The pair is one unit: the intelligence is now built for the profile just stored.
      const row = rows.intelligence
      const profileRev = getRow(db, 'profile')?.rev ?? 0
      const body2 = textOf(pair.intelligence)
      if (!(row && row.sha256 === sha256(body2) && row.profile_rev === profileRev && row.stale === (stale ? 1 : 0))) {
        putRow(db, 'intelligence', { body: body2, rev: (row ? row.rev : 0) + 1, profileRev, stale: stale ? 1 : 0, at })
        text.intelligence = body2
        written += 1
      }
    } else if (profileWritten && rows.intelligence && rows.intelligence.body !== 'null') {
      // The browser's profile replaced the server's and the browser has no intelligence of its own: the server's was built for another profile.
      db.prepare('UPDATE candidate_docs SET stale = 1 WHERE domain = ?').run('intelligence')
    }
    // Verify by reading back: every document the browser had is on the server as the browser had it, or the owner kept the server's.
    const after = rowsOf(db)
    const same = (domain, doc) => !doc || (after[domain] && after[domain].body !== 'null' && (domain === 'profile' ? sameProfile(JSON.parse(after[domain].body), doc) : canonicalJson(JSON.parse(after[domain].body)) === canonicalJson(doc)))
    const keptServer = plan.conflict && !takeBrowser
    const verified = pair.invalid === 0 && (keptServer || (same('profile', pair.profile) && same('intelligence', pair.intelligence)))
    if (verified && pair.profile) recordImport(db, 'candidate', at)
    return { status: 200, dryRun: false, changed: written > 0, written, invalid: pair.invalid, counts: plan.counts, resolved: plan.conflict ? body.resolution : null, verified, text }
  })
  return result.then((r) => {
    for (const domain of DOMAINS) if (r.text[domain]) afterCommit(root, domain, r.text[domain])
    delete r.text
    return r
  })
}
// (The loss guard of a normal save does not apply to the import: the owner chose in the dialog which side to keep.)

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
  'POST /api/candidate/import/preview': previewCandidateImport,
  'POST /api/candidate/import': applyCandidateImport,
}

/** Handle a request under /api/candidate. Returns false for any other URL. */
export async function handleCandidateRequest(req, res, url, { root, now, demoMode = () => false } = {}) {
  if (url !== '/api/candidate' && !url.startsWith('/api/candidate/')) return false
  try {
    if (demoMode()) { // the demo has its own profile in the page: the server holds none for it
      if (req.method === 'GET' && url === '/api/candidate') sendJson(res, 200, { ok: true, enabled: false })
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
