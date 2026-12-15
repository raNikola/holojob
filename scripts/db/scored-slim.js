// The slim index of the Jobs list (SQLITE_MIGRATION_PLAN section 23, owner decision 2026-12-15, D): the scored rows read from the database WITHOUT the ad text. The list
// needs the text for two things only, and neither needs it held: the clear-remote phrase of each row (worked out once per text and kept as `_clearRemote`,
// `clearRemoteOf` in src/modules/jobs/workAuthorization.js) and the Search filter (the texts are read for that one request). The one-ad and chosen-rows routes read the text of their
// own rows. Everything else of a row (the facts, the marks, the engine's answer) is in the row, exactly as before.
//
// Where the rows come from: the database when the scored store is master (`scored_jobs` = sqlite), or when it is in shadow AND the database was filled from the very file that
// is there now (the recorded fingerprint is the file's inode, size and mtime). Any other case, or any database trouble, gives null and the caller reads the file as before.
import fs from 'node:fs'
import path from 'node:path'
import { clearRemoteUncached } from '../../src/modules/jobs/workAuthorization.js'
import { openStoreDb, storageBackend } from './storage.js'
import { tx } from './tx.js'

export const SHADOW_FORMAT = 2 // python/storage/shadow.py FORMAT: part of the recorded fingerprint

const phrases = new Map() // job_id -> { hash, phrase }: the clear-remote phrase of the text with this hash (the same search, so the same answer, without the memo that would keep every text alive)

export function shadowFingerprint(file) {
  try {
    const st = fs.statSync(file, { bigint: true })
    return `f${SHADOW_FORMAT}:[${st.ino}, ${st.size}, ${st.mtimeNs}]`
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

const scoredFile = (dataDir) => path.join(dataDir, 'jobs', 'scored_jobs.json')

/** Whether the database holds the scored list as it is now: master, or a shadow filled from the file that is there. */
export function scoredDatabaseIsCurrent(dataDir, db) {
  const backend = storageBackend(dataDir, 'scored_jobs')
  if (backend === 'sqlite') return true
  if (backend !== 'shadow') return false
  const recorded = db.prepare("SELECT value_json FROM store_docs WHERE store = 'shadow' AND key = 'scored.fingerprint'").get()
  const now = shadowFingerprint(scoredFile(dataDir))
  return Boolean(recorded && now && JSON.parse(recorded.value_json) === now)
}

/** `{ ...docs, jobs }` with slim rows, or null when the database cannot serve the list now. */
export function readSlimScored(dataDir) {
  let db
  try {
    if (storageBackend(dataDir, 'scored_jobs') === 'json') return null
    db = openStoreDb(dataDir)
  } catch {
    return null
  }
  return tx(db, 'read', () => {
    if (!scoredDatabaseIsCurrent(dataDir, db)) return null
    const facts = new Map(db.prepare('SELECT job_id, facts_json FROM job_facts').all().map((r) => [r.job_id, r.facts_json]))
    const hashes = new Map(db.prepare('SELECT job_id, text_hash FROM job_text').all().map((r) => [r.job_id, r.text_hash]))
    const missing = [...hashes].filter(([id, hash]) => phrases.get(id)?.hash !== hash).length
    if (missing) {
      for (const r of db.prepare('SELECT job_id, description, text_hash FROM job_text').iterate()) {
        if (phrases.get(r.job_id)?.hash !== r.text_hash) phrases.set(r.job_id, { hash: r.text_hash, phrase: clearRemoteUncached(r.description) })
      }
    }
    const jobs = []
    for (const r of db.prepare('SELECT job_id, row_json FROM jobs ORDER BY rowid').iterate()) {
      const row = JSON.parse(r.row_json)
      const fact = facts.get(r.job_id)
      if (fact !== undefined) row.llmFacts = JSON.parse(fact)
      row._clearRemote = hashes.has(r.job_id) ? phrases.get(r.job_id).phrase : clearRemoteUncached(row.description) // a text that is not a string stays in the row
      jobs.push(row)
    }
    const docs = {}
    for (const r of db.prepare("SELECT key, value_json FROM store_docs WHERE store = 'scored' ORDER BY rowid").all()) docs[r.key] = JSON.parse(r.value_json)
    if (phrases.size > hashes.size + 1000) for (const id of phrases.keys()) if (!hashes.has(id)) phrases.delete(id) // rows that left the list
    return { ...docs, jobs }
  })
}

/** The ad texts of the named jobs (every job when `ids` is null), from the database. A job with no text row is not in the map. */
export function readScoredTexts(dataDir, ids = null) {
  const db = openStoreDb(dataDir)
  return tx(db, 'read', () => {
    const out = new Map()
    if (ids === null) {
      for (const r of db.prepare('SELECT job_id, description FROM job_text').iterate()) out.set(r.job_id, r.description)
      return out
    }
    const one = db.prepare('SELECT description FROM job_text WHERE job_id = ?')
    for (const id of ids) {
      const r = one.get(id)
      if (r) out.set(id, r.description)
    }
    return out
  })
}

/** For tests. */
export const forgetPhrases = () => phrases.clear()
