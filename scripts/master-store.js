// A store that is master in the database (flag `sqlite`, stage 3) as the Node side sees it: its revision, the one thing the list cache needs because the
// frozen JSON file no longer moves. The Python writers bump `master/<flag>.revision` in the same transaction as each write (python/storage/master.py).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { holdsStore, openDb, openReadDb, RETIRED } from './db/storage.js'
import { tx } from './db/tx.js'

export { BusyError } from './db/driver.js' // re-exported: a store module outside scripts/db never imports the driver itself

const dataDirOf = (root) => path.join(root, 'data')

/** True when the database is the store's home (`holdsStore`): a bad storage.json or a retired store still in its file throws. */
export const isMasterAt = (dataDir, flag) => holdsStore(dataDir, flag)
export const isMaster = (root, flag) => isMasterAt(dataDirOf(root), flag)

/** The data folder when `file` is the canonical `<data>/jobs/job_history.json` of a folder whose history is master in the database, else null. */
export function masterLedgerDir(file) {
  if (path.basename(file) !== 'job_history.json' || path.basename(path.dirname(file)) !== 'jobs') return null
  const dataDir = path.dirname(path.dirname(file))
  if (!('job_history' in RETIRED) && !fs.existsSync(path.join(dataDir, 'config', 'storage.json'))) return null
  return isMasterAt(dataDir, 'job_history') ? dataDir : null
}

/** '' while the store is a file; `db:<revision>` once it is master. Reads one small row. */
export function masterStamp(root, flag) {
  if (!isMaster(root, flag)) return ''
  const row = openReadDb(dataDirOf(root), flag).prepare("SELECT value_json FROM store_docs WHERE store = 'master' AND key = ?").get(`${flag}.revision`)
  return `db:${row?.value_json ?? '0'}`
}

// --- the documents of the two master stores, composed the way python/storage/porting.py composes them ----------------------------------------------------

const rows = (db, sql, ...args) => db.prepare(sql).all(...args)

/** The job history ledger as the file used to hold it (ad text included), from the database. null when the ledger does not exist there. */
export function readLedgerDocument(root) {
  const db = openReadDb(dataDirOf(root), 'job_history')
  const meta = rows(db, 'SELECT key, value_json FROM history_meta ORDER BY rowid')
  const entries = rows(db, 'SELECT job_id, entry_json FROM job_history ORDER BY rowid')
  if (meta.length === 0 && entries.length === 0) return null
  const texts = new Map(rows(db, 'SELECT job_id, description FROM history_text').map((r) => [r.job_id, r.description]))
  const doc = {}
  for (const { key, value_json: value } of meta) doc[key] = JSON.parse(value)
  doc.jobs = {}
  for (const { job_id: id, entry_json: json } of entries) {
    const entry = JSON.parse(json)
    if (texts.has(id) && entry.job) entry.job.description = texts.get(id)
    doc.jobs[id] = entry
  }
  return doc
}

/** One ledger entry's ad (the `job` object, text included), or null. Reads one row. */
export function readLedgerJob(root, jobId) {
  const db = openReadDb(dataDirOf(root), 'job_history')
  const row = db.prepare('SELECT entry_json FROM job_history WHERE job_id = ?').get(jobId)
  if (!row) return null
  const job = JSON.parse(row.entry_json).job ?? null
  const text = db.prepare('SELECT description FROM history_text WHERE job_id = ?').get(jobId)
  if (job && text) job.description = text.description
  return job
}

/** The filtered ads store as the file held it, from the database. null when there is none. */
export function readFilteredDocument(root) {
  const db = openReadDb(dataDirOf(root), 'filtered_ads')
  const docs = rows(db, "SELECT key, value_json FROM store_docs WHERE store = 'filtered' ORDER BY rowid")
  const ads = rows(db, 'SELECT job_id, row_json FROM filtered_ads ORDER BY rowid')
  if (docs.length === 0 && ads.length === 0) return null
  const doc = {}
  for (const { key, value_json: value } of docs) doc[key] = JSON.parse(value)
  doc.ads = Object.fromEntries(ads.map((r) => [r.job_id, JSON.parse(r.row_json)]))
  return doc
}

/** The ledger's generation, from the database (the peek of the file's first bytes, for a master ledger). */
export const ledgerState = (root) => ledgerStateAt(dataDirOf(root))
export function ledgerStateAt(dataDir) {
  const db = openReadDb(dataDir, 'job_history')
  const exists = db.prepare('SELECT EXISTS (SELECT 1 FROM job_history) OR EXISTS (SELECT 1 FROM history_meta) AS e').get().e === 1
  const row = db.prepare("SELECT value_json FROM history_meta WHERE key = 'generation'").get()
  const generation = row ? JSON.parse(row.value_json) : null
  return { exists, generation: Number.isInteger(generation) ? generation : null }
}

/** What stands for the ledger's bytes in a "did it change" check: `db:<revision>`. */
export const ledgerStamp = (root) => masterStamp(root, 'job_history')

// --- the scored list and the hand-entered jobs (stage 4a, master) ------------------------------------------------------------------------------------------

const JOBS_FILES = { scored_jobs: 'scored_jobs.json', manual_jobs: 'manual_jobs.json' }

/** The data folder when `file` is that store's canonical file in a folder whose flag is `sqlite`, else null. Same rule as python/storage/master.py `jobs_dir`. */
export function masterJobsDir(file, flag) {
  if (path.basename(file) !== JOBS_FILES[flag] || path.basename(path.dirname(file)) !== 'jobs') return null
  const dataDir = path.dirname(path.dirname(file))
  if (!(flag in RETIRED) && !fs.existsSync(path.join(dataDir, 'config', 'storage.json'))) return null
  return isMasterAt(dataDir, flag) ? dataDir : null
}

/** The scored list as the file held it (ad text and facts back in the rows), from the database. null when the store holds nothing. */
export function readScoredDocument(root) {
  const db = openReadDb(dataDirOf(root), 'scored_jobs')
  const docs = rows(db, "SELECT key, value_json FROM store_docs WHERE store = 'scored' ORDER BY rowid")
  const jobs = rows(db, 'SELECT job_id, row_json FROM jobs ORDER BY rowid')
  if (docs.length === 0 && jobs.length === 0) return null
  const text = new Map(rows(db, 'SELECT job_id, description FROM job_text').map((r) => [r.job_id, r.description]))
  const facts = new Map(rows(db, 'SELECT job_id, facts_json FROM job_facts').map((r) => [r.job_id, r.facts_json]))
  const doc = {}
  for (const { key, value_json: value } of docs) doc[key] = JSON.parse(value)
  doc.jobs = jobs.map(({ job_id: id, row_json: json }) => {
    const row = JSON.parse(json)
    if (text.has(id)) row.description = text.get(id)
    if (facts.has(id)) row.llmFacts = JSON.parse(facts.get(id))
    return row
  })
  return doc
}

/** The hand-entered jobs as the file held them, from the database. null when the store holds nothing. */
export function readManualDocument(root) {
  const db = openReadDb(dataDirOf(root), 'manual_jobs')
  const docs = rows(db, "SELECT key, value_json FROM store_docs WHERE store = 'manual' ORDER BY rowid")
  const jobs = rows(db, 'SELECT row_json FROM manual_jobs ORDER BY rowid')
  if (docs.length === 0 && jobs.length === 0) return null
  const doc = {}
  for (const { key, value_json: value } of docs) doc[key] = JSON.parse(value)
  doc.jobs = jobs.map((r) => JSON.parse(r.row_json))
  return doc
}

/**
 * The parsed document of `file` for a reader that used to `JSON.parse(fs.readFileSync(file))`: from the database when the file is the canonical scored list or manual jobs of a
 * master store (an absent store throws ENOENT as the file would), else the file. A database trouble throws its own error: never taken for "no file".
 */
export function readJobsFile(file) {
  for (const [flag, reader] of [['scored_jobs', readScoredDocument], ['manual_jobs', readManualDocument]]) {
    const dataDir = masterJobsDir(file, flag)
    if (dataDir === null) continue
    const doc = reader(path.dirname(dataDir))
    if (doc === null) throw Object.assign(new Error(`ENOENT: ${path.basename(file)} is not in the database`), { code: 'ENOENT' })
    return doc
  }
  return JSON.parse(fs.readFileSync(file, 'utf-8'))
}

const JOBS_TABLE = { scored_jobs: ['jobs', 'scored'], manual_jobs: ['manual_jobs', 'manual'] }

/** Cheap: whether the store holds anything in the database (one indexed probe, never the document). */
function storeHoldsDocument(dataDir, flag) {
  const [table, docStore] = JOBS_TABLE[flag]
  const db = openReadDb(dataDir, flag)
  return Boolean(db.prepare(`SELECT EXISTS (SELECT 1 FROM ${table}) OR EXISTS (SELECT 1 FROM store_docs WHERE store = ?) AS held`).get(docStore).held)
}

export const jobsFileExists = (file) => {
  for (const flag of Object.keys(JOBS_FILES)) {
    const dataDir = masterJobsDir(file, flag)
    if (dataDir !== null) return storeHoldsDocument(dataDir, flag)
  }
  return fs.existsSync(file)
}

/** The `meta` of the scored list (or manual jobs) without building the document: the file way parses everything, the database way reads one document part. */
export function readJobsMeta(file) {
  for (const flag of Object.keys(JOBS_FILES)) {
    const dataDir = masterJobsDir(file, flag)
    if (dataDir === null) continue
    const row = openReadDb(dataDir, flag).prepare('SELECT value_json FROM store_docs WHERE store = ? AND key = ?').get(JOBS_TABLE[flag][1], 'meta')
    return row ? JSON.parse(row.value_json) : undefined
  }
  return JSON.parse(fs.readFileSync(file, 'utf-8')).meta
}

/** Modified time of `file` in ms; for the canonical scored list or manual jobs of a master store, the time of the last write to the database. null when unknown. */
export function jobsFileMtime(file) {
  const dataDir = masterJobsDir(file, 'scored_jobs') ?? masterJobsDir(file, 'manual_jobs')
  const target = dataDir === null ? [file] : [path.join(dataDir, 'db', 'holojob.db'), path.join(dataDir, 'db', 'holojob.db-wal')]
  let latest = null
  for (const f of target) {
    try { latest = Math.max(latest ?? 0, fs.statSync(f).mtimeMs) } catch { /* absent */ }
  }
  return latest
}

// --- the paid-answer caches (stage 5, master): fit3, jobops-fit, qualification ----------------------------------------------------------------------------

const PAID_FEATURE = { paid_fit3: 'fit3', paid_jobops: 'jobops_fit', paid_qualification: 'qualification' }

/** The cache document as the file held it (`entries` and the other top-level keys), from the database. null when the store holds nothing. */
export function readPaidDocument(root, flag) {
  const db = openReadDb(dataDirOf(root), flag)
  const entries = rows(db, 'SELECT answer_key, answer_json FROM paid_answers WHERE feature = ? ORDER BY rowid', PAID_FEATURE[flag])
  const docs = rows(db, 'SELECT key, value_json FROM store_docs WHERE store = ? ORDER BY rowid', flag)
  if (entries.length === 0 && docs.length === 0) return null
  const doc = {}
  for (const { key, value_json: value } of docs) doc[key] = JSON.parse(value)
  doc.entries = Object.fromEntries(entries.map((r) => [r.answer_key, JSON.parse(r.answer_json)]))
  return doc
}

// --- the application tracker (stage 6, master) ------------------------------------------------------------------------------------------------------------

/** The tracker store as the file held it, from the database. null when the store holds nothing. */
export function readApplicationsDocument(root) {
  const db = openReadDb(dataDirOf(root), 'applications')
  const docs = rows(db, "SELECT key, value_json FROM store_docs WHERE store = 'applications' ORDER BY rowid")
  const apps = rows(db, 'SELECT application_id, record_json FROM applications ORDER BY rowid')
  if (docs.length === 0 && apps.length === 0) return null
  const events = new Map()
  for (const r of rows(db, 'SELECT application_id, event_json FROM application_events ORDER BY application_id, seq')) {
    if (!events.has(r.application_id)) events.set(r.application_id, [])
    events.get(r.application_id).push(JSON.parse(r.event_json))
  }
  const doc = {}
  for (const { key, value_json: value } of docs) doc[key] = JSON.parse(value)
  doc.applications = Object.fromEntries(apps.map((r) => [r.application_id, { ...JSON.parse(r.record_json), events: events.get(r.application_id) ?? [] }]))
  return doc
}

export function readApplicationSettingsDocument(root) {
  const found = rows(openReadDb(dataDirOf(root), 'application_settings'), 'SELECT key, value_json FROM application_settings ORDER BY rowid')
  return found.length === 0 ? null : Object.fromEntries(found.map((r) => [r.key, JSON.parse(r.value_json)]))
}

const ROW_VERSION = 1
const jobIdOf = (app) => (typeof app.posting?.jobId === 'string' ? app.posting.jobId : null)

/**
 * Store `next` in ONE write transaction, given the `prev` it was derived from (the caller's append-only guard has already run): new applications are inserted whole,
 * an existing one only gets its record updated when it changed and its NEW events appended; the other top-level keys are replaced. A busy database is a 503-style
 * error for the caller, never a wait (the event loop stays free).
 */
export function writeApplicationsDocument(root, prev, next) {
  const db = openDb(dataDirOf(root), 'applications')
  tx(db, 'write', () => {
    const put = db.prepare('INSERT INTO store_docs (store, key, value_json) VALUES (?, ?, ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json')
    for (const [key, value] of Object.entries(next)) if (key !== 'applications') put.run('applications', key, JSON.stringify(value))
    for (const [id, app] of Object.entries(next.applications)) {
      const { events, ...record } = app
      const before = prev.applications[id]
      const recordJson = JSON.stringify(record)
      if (!before) {
        db.prepare('INSERT INTO applications (application_id, job_id, created_at, record_json, row_version) VALUES (?, ?, ?, ?, ?)')
          .run(id, jobIdOf(app), typeof app.createdAt === 'string' ? app.createdAt : null, recordJson, ROW_VERSION)
      } else {
        const { events: _old, ...beforeRecord } = before // eslint-disable-line no-unused-vars
        if (JSON.stringify(beforeRecord) !== recordJson) db.prepare('UPDATE applications SET record_json = ?, job_id = ? WHERE application_id = ?').run(recordJson, jobIdOf(app), id)
      }
      for (const event of events.slice(before ? before.events.length : 0)) {
        db.prepare('INSERT INTO application_events (application_id, seq, event_id, at, type, event_json) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, event.seq, event.id, typeof event.at === 'string' ? event.at : null, typeof event.type === 'string' ? event.type : null, JSON.stringify(event))
      }
    }
    bumpRevision(db, 'applications')
  }, { retries: 0 })
}

export function writeApplicationSettingsDocument(root, settings) {
  const db = openDb(dataDirOf(root), 'application_settings')
  tx(db, 'write', () => {
    db.exec('DELETE FROM application_settings')
    const put = db.prepare('INSERT INTO application_settings (key, value_json) VALUES (?, ?)')
    for (const [key, value] of Object.entries(settings)) put.run(key, JSON.stringify(value))
    bumpRevision(db, 'application_settings')
  }, { retries: 0 })
}

function bumpRevision(db, flag) {
  const row = db.prepare("SELECT value_json FROM store_docs WHERE store = 'master' AND key = ?").get(`${flag}.revision`)
  db.prepare("INSERT INTO store_docs (store, key, value_json) VALUES ('master', ?, ?) ON CONFLICT (store, key) DO UPDATE SET value_json = excluded.value_json")
    .run(`${flag}.revision`, JSON.stringify((row ? JSON.parse(row.value_json) : 0) + 1))
}

/** What stands for the tracker store's bytes in a check that it did not change between two steps: sha256 of `db:<revision>` (moves with every write). */
export const applicationsSha = (root) => crypto.createHash('sha256').update(`db:${masterStamp(root, 'applications').replace(/^db:/, '')}`).digest('hex')

/** Does any application (voided ones too) name this job? One indexed query. */
export const applicationNamesJob = (root, jobId) => Boolean(openReadDb(dataDirOf(root), 'applications').prepare('SELECT 1 FROM applications WHERE job_id = ? LIMIT 1').get(jobId))
