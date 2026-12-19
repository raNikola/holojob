// The slim index of the Jobs list (SQLITE_MIGRATION_PLAN section 23, owner decision 2026-12-15, D): the scored rows read from the database WITHOUT the ad text. The list
// needs the text for two things only, and neither needs it held: the clear-remote phrase of each row (worked out once per text and kept as `_clearRemote`,
// `clearRemoteOf` in src/modules/jobs/workAuthorization.js) and the Search filter (the texts are read for that one request). The one-ad and chosen-rows routes read the text of their
// own rows. Everything else of a row (the facts, the marks, the engine's answer) is in the row, exactly as before.
//
// The rows come from the database, the scored list's one home (stage 7). A database that cannot serve the list gives null and the caller reads the whole document instead.
import crypto from 'node:crypto'
import { CLEAR_REMOTE_VERSION, clearRemoteUncached } from '../../src/modules/jobs/workAuthorization.js'
import { databasePath, holdsStore, openDb, storeUnwritten } from './storage.js'
import { scanTexts } from './text-scan.js'
import { SCAN_THREADS, scanInThreads } from './text-scan-pool.js'
import { tx } from './tx.js'


const NOT_SET = Symbol('not set')
const rows = new Map() // job_id -> { hash, row }: the parse of a stored row, kept while its stored text and facts stay the same (told by their hash; the texts themselves are not held): a store replace re-parses only the rows that changed
const storedHash = (json, fact) => crypto.createHash('sha1').update(json).update('\0').update(fact ?? '').digest('base64')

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

/** `{ ...docs, jobs }` with slim rows, or null when the database cannot serve the list now. */
export function readSlimScored(dataDir) {
  let db
  try {
    holdsStore(dataDir, 'scored_jobs')
    if (storeUnwritten(dataDir, 'scored_jobs')) return null
    db = openDb(dataDir, 'scored_jobs')
  } catch {
    return null // the caller reads the whole document instead, and meets the same trouble there with its own message
  }
  const fresh = []
  const result = tx(db, 'read', () => {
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
    for (const r of db.prepare('SELECT j.job_id AS job_id, j.row_json AS row_json, f.facts_json AS facts_json FROM jobs j LEFT JOIN job_facts f ON f.job_id = j.job_id ORDER BY j.rowid').iterate()) {
      live.add(r.job_id)
      const fact = r.facts_json ?? undefined
      const hash = storedHash(r.row_json, fact)
      const phrase = hashes.has(r.job_id) ? phrases.get(r.job_id).phrase : undefined
      let held = rows.get(r.job_id)
      if (held === undefined || held.hash !== hash) {
        const parsed = JSON.parse(r.row_json)
        if (fact !== undefined) parsed.llmFacts = JSON.parse(fact)
        held = { hash, phrase: NOT_SET, row: parsed }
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
  const db = openDb(dataDir, 'scored_jobs')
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

const byTerm = (terms, matches) => new Map(terms.map((term, i) => [term, new Set(matches[i])]))
const ALL_ROWS = [-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]

/** For each of the lower-cased `terms`, the ids of the ads whose text holds it, as the Search filter reads it (`scanTexts`): a Map term -> Set of job ids. */
export function readScoredTextMatches(dataDir, terms) {
  const db = openDb(dataDir, 'scored_jobs')
  return byTerm(terms, tx(db, 'read', () => scanTexts(db, terms, ...ALL_ROWS)))
}

/** The text rows under which starting threads costs more than the scan. Test setting: 0 sends every scan to the threads. */
export const textScan = { minRows: 4000 }

/** `readScoredTextMatches`, a large table split by rowid over worker threads. Any trouble with a thread leaves the scan to this one. */
export async function readScoredTextMatchesSplit(dataDir, terms) {
  const db = openDb(dataDir, 'scored_jobs')
  const { low, high, n } = db.prepare('SELECT min(rowid) AS low, max(rowid) AS high, count(*) AS n FROM job_text').get()
  if (n > textScan.minRows && SCAN_THREADS > 1) {
    const step = Math.ceil((high - low + 1) / SCAN_THREADS)
    const ranges = []
    for (let from = low; from <= high; from += step) ranges.push([from, Math.min(high, from + step - 1)])
    try {
      return byTerm(terms, await scanInThreads(databasePath(dataDir), terms, ranges))
    } catch (error) {
      console.warn(`The ad-text search ran in one thread: ${error.message}`)
    }
  }
  return readScoredTextMatches(dataDir, terms)
}

/** For tests. */
export const forgetPhrases = () => phrases.clear()
