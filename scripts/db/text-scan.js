// The Search filter's scan over the ad texts (`description.toLowerCase().includes(term)`), for one range of table rows. One predicate, run in the server's thread
// (`readScoredTextMatches`) and in the scan's worker threads (`text-scan-pool.js`).
//
// Exactly the filter's answer: SQL only narrows (LIKE folds ASCII case; % _ and \ in a term are escaped) and the two characters whose JavaScript lower case is ASCII,
// U+0130 and U+212A (the kept `odd` flag of job_text_derived; a text with no flag yet counts as odd), are judged by the JavaScript test. A term with a non-ASCII
// letter cannot be narrowed: every text is judged. No text is kept.
import { CLEAR_REMOTE_VERSION } from '../../src/modules/jobs/workAuthorization.js'

/** For each term, in order, the ids of the ads whose text holds it, among the `job_text` rows with a rowid from `from` to `to`. */
export function scanTexts(db, terms, from, to) {
  const out = terms.map(() => [])
  const judge = (jobId, description) => {
    if (typeof description !== 'string') return
    const lower = description.toLowerCase()
    terms.forEach((term, i) => { if (lower.includes(term)) out[i].push(jobId) })
  }
  if (!terms.every((term) => /^[\x21-\x7e]+$/.test(term))) {
    for (const r of db.prepare('SELECT job_id, description FROM job_text WHERE rowid BETWEEN ? AND ?').iterate(from, to)) judge(r.job_id, r.description)
    return out
  }
  const patterns = terms.map((term) => `%${term.replace(/[\\%_]/g, '\\$&')}%`)
  const likes = terms.map(() => "t.description LIKE ? ESCAPE '\\'")
  // Only the rows that hold a term, and the odd ones, come back to JavaScript. With one term a row that is not odd is a match, so the flag is not asked twice.
  const flags = terms.length === 1 ? '' : likes.map((like, i) => `, ${like} AS m${i}`).join('')
  const statement = db.prepare(`SELECT t.job_id AS job_id, COALESCE(d.odd, 1) AS odd${flags} FROM job_text t LEFT JOIN job_text_derived d ON d.job_id = t.job_id AND d.text_hash = t.text_hash AND d.version = ?
    WHERE t.rowid BETWEEN ? AND ? AND (${likes.join(' OR ')} OR COALESCE(d.odd, 1) <> 0)`)
  const text = db.prepare('SELECT description FROM job_text WHERE job_id = ?')
  for (const r of statement.iterate(...(flags ? patterns : []), CLEAR_REMOTE_VERSION, from, to, ...patterns)) {
    if (r.odd) judge(r.job_id, String(text.get(r.job_id).description))
    else if (terms.length === 1) out[0].push(r.job_id)
    else terms.forEach((term, i) => { if (r[`m${i}`]) out[i].push(r.job_id) })
  }
  return out
}
