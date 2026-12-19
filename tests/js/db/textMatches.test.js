// Search over the ad text in the database (stage 4b): `readScoredTextMatches` must give exactly what the Search filter gives (`text.toLowerCase().includes(term)`), including the two
// characters whose JavaScript lower case is ASCII, a term with a non-ASCII letter, and a text with no kept `odd` flag. Temp data only.
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { readScoredTextMatches, readScoredTextMatchesSplit, textScan } from '../../../scripts/db/scored-slim.js'
import { CLEAR_REMOTE_VERSION } from '../../../src/modules/jobs/workAuthorization.js'
import { SCAN_THREADS, stopScanThreads } from '../../../scripts/db/text-scan-pool.js'
import { tempDir } from './helpers.js'

const TEXTS = {
  a: 'Own the Payments ROADMAP.', b: 'no match here', c: 'İstanbul office, kubernetes', d: 'Kelvin K is a sign', e: 'Beograd, Niš and Zürich', f: 'roadmap', g: '', h: 'ĐORĐE ŠUMA', k: '100%_done a\\b', l: '100x done', i: '\u0130', j: '\u212a',
}

function seed(withFlags) {
  const dataDir = tempDir('text-matches-')
  const db = connect(path.join(dataDir, 'db', 'holojob.db'))
  for (const [id, text] of Object.entries(TEXTS)) {
    db.prepare("INSERT INTO jobs (job_id, match_key, title, row_json, row_version, updated_at) VALUES (?, ?, 't', '{}', 1, 'x')").run(id, `k:${id}`)
    db.prepare("INSERT INTO job_text (job_id, description, text_hash) VALUES (?, ?, ?)").run(id, text, `h-${id}`)
    if (withFlags) db.prepare('INSERT INTO job_text_derived (job_id, text_hash, version, clear_remote, odd) VALUES (?, ?, ?, NULL, ?)').run(id, `h-${id}`, CLEAR_REMOTE_VERSION, /[İK]/.test(text) ? 1 : 0)
  }
  db.close()
  return dataDir
}
const expected = (term) => Object.entries(TEXTS).filter(([, text]) => text.toLowerCase().includes(term)).map(([id]) => id).sort()

afterEach(() => closeStoreDbs())

describe.each([[true], [false]])('Search over the ad text in the database (kept flags: %s)', (withFlags) => {
  it('gives the filter\'s own answer for ASCII terms, the two odd characters, and non-ASCII terms', () => {
    const dataDir = seed(withFlags)
    const terms = ['100%_', '%', '_', 'a\\b', 'roadmap', 'istanbul', 'i', 'k', 'kubernetes', 'zürich', 'niš', 'đorđe', 'šuma', 'nothing-here']
    const found = readScoredTextMatches(dataDir, terms) // holds a non-ASCII term: every text is judged by JavaScript
    for (const term of terms) expect([...found.get(term)].sort(), term).toEqual(expected(term))
    expect(expected('i')).toContain('i') // the JavaScript lower case of U+0130 is "i" + a combining dot: SQL's lower() alone would miss it
    for (const term of ['100%_', '%', '_', 'a\\b', '\\']) expect([...readScoredTextMatches(dataDir, [term]).get(term)].sort(), term).toEqual(expected(term)) // LIKE wildcards in a term are text
    // ASCII terms only: the path where SQL decides. The ads 'i' and 'j' hold no other letter, so only the two odd characters can make them match.
    for (const term of ['i', 'k']) expect([...readScoredTextMatches(dataDir, [term]).get(term)].sort(), term).toEqual(expected(term))
    expect(readScoredTextMatches(dataDir, ['i']).get('i').has('i')).toBe(true) // U+0130 lower-cases to "i" + a combining dot in JavaScript, not in SQL's lower()
    expect(readScoredTextMatches(dataDir, ['k']).get('k').has('j')).toBe(true) // U+212A lower-cases to "k"
  })

  // TD-18: the same scan split by rowid over worker threads. On a machine with one processor the split is not used and this only repeats the check above.
  it('gives the same answer split over worker threads', async () => {
    const dataDir = seed(withFlags)
    const before = textScan.minRows
    textScan.minRows = 0
    const warned = vi.spyOn(console, 'warn')
    try {
      for (const terms of [['roadmap'], ['i', 'k', 'a\\b'], ['zürich', 'nothing-here'], ['%', '_']]) {
        const split = await readScoredTextMatchesSplit(dataDir, terms)
        for (const term of terms) expect([...split.get(term)].sort(), `${term} in ${SCAN_THREADS} threads`).toEqual(expected(term))
      }
      expect(warned).not.toHaveBeenCalled() // a thread that failed would have left the answer to the fallback
    } finally {
      textScan.minRows = before
      warned.mockRestore()
      await stopScanThreads()
    }
  })
})
