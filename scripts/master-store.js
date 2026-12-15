// A store that is master in the database (flag `sqlite`, stage 3) as the Node side sees it: its revision, the one thing the list cache needs because the
// frozen JSON file no longer moves. The Python writers bump `master/<flag>.revision` in the same transaction as each write (python/storage/master.py).
import fs from 'node:fs'
import path from 'node:path'
import { openStoreDb, storageBackend } from './db/storage.js'

const dataDirOf = (root) => path.join(root, 'data')

/** True when the store's flag is `sqlite`. A bad storage.json throws (never "false": that would read the frozen file). */
export const isMasterAt = (dataDir, flag) => storageBackend(dataDir, flag) === 'sqlite'
export const isMaster = (root, flag) => isMasterAt(dataDirOf(root), flag)

/** The data folder when `file` is the canonical `<data>/jobs/job_history.json` of a folder whose history is master in the database, else null. */
export function masterLedgerDir(file) {
  if (path.basename(file) !== 'job_history.json' || path.basename(path.dirname(file)) !== 'jobs') return null
  const dataDir = path.dirname(path.dirname(file))
  if (!fs.existsSync(path.join(dataDir, 'config', 'storage.json'))) return null
  return isMasterAt(dataDir, 'job_history') ? dataDir : null
}

/** '' while the store is a file; `db:<revision>` once it is master. Reads one small row. */
export function masterStamp(root, flag) {
  if (!isMaster(root, flag)) return ''
  const row = openStoreDb(dataDirOf(root)).prepare("SELECT value_json FROM store_docs WHERE store = 'master' AND key = ?").get(`${flag}.revision`)
  return `db:${row?.value_json ?? '0'}`
}

// --- the documents of the two master stores, composed the way python/storage/porting.py composes them ----------------------------------------------------

const rows = (db, sql, ...args) => db.prepare(sql).all(...args)

/** The job history ledger as the file used to hold it (ad text included), from the database. null when the ledger does not exist there. */
export function readLedgerDocument(root) {
  const db = openStoreDb(dataDirOf(root))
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
  const db = openStoreDb(dataDirOf(root))
  const row = db.prepare('SELECT entry_json FROM job_history WHERE job_id = ?').get(jobId)
  if (!row) return null
  const job = JSON.parse(row.entry_json).job ?? null
  const text = db.prepare('SELECT description FROM history_text WHERE job_id = ?').get(jobId)
  if (job && text) job.description = text.description
  return job
}

/** The filtered ads store as the file held it, from the database. null when there is none. */
export function readFilteredDocument(root) {
  const db = openStoreDb(dataDirOf(root))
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
  const db = openStoreDb(dataDir)
  const exists = db.prepare('SELECT EXISTS (SELECT 1 FROM job_history) OR EXISTS (SELECT 1 FROM history_meta) AS e').get().e === 1
  const row = db.prepare("SELECT value_json FROM history_meta WHERE key = 'generation'").get()
  const generation = row ? JSON.parse(row.value_json) : null
  return { exists, generation: Number.isInteger(generation) ? generation : null }
}

/** What stands for the ledger's bytes in a "did it change" check: `db:<revision>`. */
export const ledgerStamp = (root) => masterStamp(root, 'job_history')
