// The slim index of the Jobs list (SQLITE_MIGRATION_PLAN section 23, owner decision 2026-12-15, D): the scored rows read from the database WITHOUT the ad text. The list
// needs the text for two things only, and neither needs it held: the clear-remote phrase of each row (worked out once per text and kept as `_clearRemote`,
// `clearRemoteOf` in src/modules/jobs/workAuthorization.js) and the Search filter (the texts are read for that one request). The one-ad and chosen-rows routes read the text of their
// own rows. Everything else of a row (the facts, the marks, the engine's answer) is in the row, exactly as before.
//
// Where the rows come from: the database when the scored store is master (`scored_jobs` = sqlite), or when it is in shadow AND the database was filled from the very file that
// is there now (the recorded fingerprint is the file's inode, size and mtime). Any other case, or any database trouble, gives null and the caller reads the file as before.
import fs from 'node:fs'
import path from 'node:path'
import { CLEAR_REMOTE_VERSION, clearRemoteUncached } from '../../src/modules/jobs/workAuthorization.js'
import { openStoreDb, storageBackend } from './storage.js'
import { tx } from './tx.js'

export const SHADOW_FORMAT = 2 // python/storage/shadow.py FORMAT: part of the recorded fingerprint

const NOT_SET = Symbol('not set')
const rows = new Map() // job_id -> { json, fact, row }: the parse of a stored row, kept while its stored text (and its facts) stay the same: a store replace re-parses only the rows that changed

/** The kept phrases of the ad texts (table job_text_derived), or none when the database has no such table yet. */
function derivedRows(db) {
  try {
    return db.prepare('SELECT job_id, text_hash, version, clear_remote FROM job_text_derived').all()
  } catch {
    return []
  }
}

/** Keeps the phrases just worked out, and drops the rows of texts that are gone. Best effort: a busy or old database only means the phrases are worked out again next time. */
function persistDerived(db, fresh) {
  try {
    tx(db, 'write', () => {
      const put = db.prepare('INSERT OR REPLACE INTO job_text_derived (job_id, text_hash, version, clear_remote, odd) VALUES (?, ?, ?, ?, ?)')
      for (const item of fresh) put.run(item.jobId, item.hash, CLEAR_REMOTE_VERSION, item.phrase === null ? null : JSON.stringify(item.phrase), item.odd)
      db.exec('DELETE FROM job_text_derived WHERE job_id NOT IN (SELECT job_id FROM job_text)')
    })
    db.exec('PRAGMA optimize')
  } catch { /* see above */ }
}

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
  const fresh = []
  const result = tx(db, 'read', () => {
    if (!scoredDatabaseIsCurrent(dataDir, db)) return null
    const facts = new Map(db.prepare('SELECT job_id, facts_json FROM job_facts').all().map((r) => [r.job_id, r.facts_json]))
    const hashes = new Map(db.prepare('SELECT job_id, text_hash FROM job_text').all().map((r) => [r.job_id, r.text_hash]))
    const stale = [...hashes].filter(([id, hash]) => phrases.get(id)?.hash !== hash).map(([id]) => id)
    if (stale.length) {
      // The phrase of a text is kept in the database under the text's hash and the rule's name; only a text with no such row is searched (the regular expressions over every text cost seconds).
      for (const r of derivedRows(db)) if (hashes.get(r.job_id) === r.text_hash && r.version === CLEAR_REMOTE_VERSION && phrases.get(r.job_id)?.hash !== r.text_hash) phrases.set(r.job_id, { hash: r.text_hash, phrase: r.clear_remote === null ? null : JSON.parse(r.clear_remote) })
      const todo = new Set(stale.filter((id) => phrases.get(id)?.hash !== hashes.get(id)))
      if (todo.size) {
        for (const r of db.prepare('SELECT job_id, description, text_hash FROM job_text').iterate()) {
          if (!todo.has(r.job_id)) continue
          const phrase = clearRemoteUncached(r.description)
          phrases.set(r.job_id, { hash: r.text_hash, phrase })
          fresh.push({ jobId: r.job_id, hash: r.text_hash, phrase, odd: /[\u0130\u212a]/.test(String(r.description)) ? 1 : 0 })
        }
      }
    }
    const jobs = []
    const live = new Set()
    for (const r of db.prepare('SELECT job_id, row_json FROM jobs ORDER BY rowid').iterate()) {
      live.add(r.job_id)
      const fact = facts.get(r.job_id)
      const phrase = hashes.has(r.job_id) ? phrases.get(r.job_id).phrase : undefined
      let held = rows.get(r.job_id)
      if (held === undefined || held.json !== r.row_json || held.fact !== fact) {
        const parsed = JSON.parse(r.row_json)
        if (fact !== undefined) parsed.llmFacts = JSON.parse(fact)
        held = { json: r.row_json, fact, phrase: NOT_SET, row: parsed }
        rows.set(r.job_id, held)
      }
      if (held.phrase !== phrase || held.phrase === NOT_SET) {
        // The same object is handed out again while the stored row and its phrase stay the same (the list keeps per-row work by object); a new phrase makes a new object.
        const row = held.phrase === NOT_SET ? held.row : { ...held.row }
        row._clearRemote = phrase !== undefined ? phrase : clearRemoteUncached(row.description) // a text that is not a string stays in the row
        held.row = row
        held.phrase = phrase
      }
      jobs.push(held.row)
    }
    if (rows.size > live.size + 1000) for (const id of rows.keys()) if (!live.has(id)) rows.delete(id)
    const docs = {}
    for (const r of db.prepare("SELECT key, value_json FROM store_docs WHERE store = 'scored' ORDER BY rowid").all()) docs[r.key] = JSON.parse(r.value_json)
    if (phrases.size > hashes.size + 1000) for (const id of phrases.keys()) if (!hashes.has(id)) phrases.delete(id) // rows that left the list
    return { ...docs, jobs }
  })
  if (fresh.length) persistDerived(db, fresh)
  return result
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

/**
 * For each of the lower-cased `terms`, the ids of the ads whose text holds it, as the Search filter reads it (`description.toLowerCase().includes(term)`): a Map term -> Set of job ids.
 * Exactly the filter's answer: SQL only narrows (`lower()` folds ASCII; the two characters whose JavaScript lower case is ASCII, U+0130 and U+212A, are always kept as candidates) and every
 * candidate is judged by the same JavaScript test. A term with a non-ASCII letter cannot be narrowed that way: every text is judged. No text is kept.
 */
export function readScoredTextMatches(dataDir, terms) {
  const db = openStoreDb(dataDir)
  return tx(db, 'read', () => {
    const out = new Map(terms.map((term) => [term, new Set()]))
    const narrowed = terms.every((term) => /^[\x21-\x7e]+$/.test(term))
    if (!narrowed) {
      for (const r of db.prepare('SELECT job_id, description FROM job_text').iterate()) {
        if (typeof r.description !== 'string') continue
        const lower = r.description.toLowerCase()
        for (const term of terms) if (lower.includes(term)) out.get(term).add(r.job_id)
      }
      return out
    }
    // ASCII terms: SQL decides, except for a text that holds one of the two characters whose JavaScript lower case is ASCII (U+0130, U+212A; the kept `odd` flag, job_text_derived):
    // those, and a text with no kept flag yet, are judged by the JavaScript test.
    // LIKE folds ASCII case as lower() does, without making a lower-cased copy of every text (about twice as fast on the 5x list); % _ and \ in a term are escaped.
    const flags = terms.map((_, i) => `t.description LIKE ? ESCAPE '\\' AS m${i}`).join(', ')
    const patterns = terms.map((term) => `%${term.replace(/[\\%_]/g, '\\$&')}%`)
    const statement = db.prepare(`SELECT t.job_id AS job_id, ${flags}, COALESCE(d.odd, 1) AS odd FROM job_text t LEFT JOIN job_text_derived d ON d.job_id = t.job_id AND d.text_hash = t.text_hash AND d.version = ?`)
    const text = db.prepare('SELECT description FROM job_text WHERE job_id = ?')
    for (const r of statement.iterate(...patterns, CLEAR_REMOTE_VERSION)) {
      if (r.odd) {
        const lower = String(text.get(r.job_id).description).toLowerCase()
        terms.forEach((term) => { if (lower.includes(term)) out.get(term).add(r.job_id) })
      } else {
        terms.forEach((term, i) => { if (r[`m${i}`]) out.get(term).add(r.job_id) })
      }
    }
    return out
  })
}

/** For tests. */
export const forgetPhrases = () => phrases.clear()
