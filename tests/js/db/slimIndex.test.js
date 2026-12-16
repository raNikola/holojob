// The slim index of the Jobs list (owner decision 2026-12-15, D): the list built from the database WITHOUT the ad text must answer exactly as the list built from the scored file,
// in every mode and for every filter, sort, page, count, the one-ad route, the chosen-rows route and the AI context. Two roots hold the same data: one reads the file, the other
// the shadow database (filled by the real refresh). A seeded battery of requests is asked of both and the answers must be equal, `revision` aside. Temp roots only.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearListIndex, handleJobsListRequest } from '../../../scripts/job-list.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { forgetPhrases } from '../../../scripts/db/scored-slim.js'
import { runPython, tempDir } from './helpers.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const DAY = 86400000
const iso = (ms) => new Date(NOW - ms).toISOString()

function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const TEXTS = [
  'We are a fully remote company. Own the payments roadmap.', 'This is not a remote role: on-site in Belgrade. Kubernetes.', 'Work from anywhere, 100% remote, stakeholders and discovery.',
  // Serbian letters, both cases, and the same words with the Latin lookalikes (Search must tell them apart exactly as the JavaScript filter does); U+0130 and U+212A lower-case to ASCII letters in JavaScript only
  'Tražimo menadžera: čaša, ćevapi, šuma, žaba, đak. ČAŠA ĆEVAPI ŠUMA ŽABA ĐAK. Remote.', 'Trazimo menadzera: casa, cevapi, suma, zaba, dak. CASA CEVAPI SUMA ZABA DAK.', '\u0130stanbul office. Kelvin \u212a sign. Discovery.',
  'Hybrid, two days in the office. Sponsorship is not offered.', '<p>Remote-first team.</p> Discovery and roadmap.', 'Plain text without any work mode. ', 'Remote work available with a 25 days per year allowance.',
]
const MODES = ['remote', 'hybrid', 'onsite', 'unclear', undefined]

/** `tied`: every score and date equal, no block, so only the neutral order (remote-feasible first) decides the order: the clear-remote phrase decides who is first. */
function scoredRows(seed, n = 60, { tied = false } = {}) {
  const r = rng(seed)
  const one = (list) => list[Math.floor(r() * list.length)]
  const rows = Array.from({ length: n }, (_, i) => ({
    jobId: `j${String(i).padStart(3, '0')}`, title: one(['Senior Product Manager', 'Product Owner', 'Delivery Lead', 'Data Analyst']), company: one(['Acme', 'Globex', 'Initech', 'acme']),
    location: one(['Remote', 'Niš, Serbia', 'Berlin, Germany', 'Remote, EU']), site: one(['linkedin', 'indeed']), provider: one(['jobspy', 'greenhouse', 'lever']),
    jobUrl: `https://x.example/${i}`, description: one(TEXTS) + ` #${i % 5}`, isRemote: one([true, false, null]), matchScore: r() < 0.15 ? null : 20 + Math.floor(r() * 75),
    jobopsScore: r() < 0.2 ? null : Math.floor(r() * 100), matchLabel: one(['Good', 'Weak', null]), priority: one(['P1', 'P2', 'P3']), applyRecommendation: one(['Apply', 'Maybe']),
    blockedBy: r() < 0.12 ? ['visa'] : [], dataStatus: 'ok', qualification: one(['matched', 'unclear', 'blocked', null]), matchPercent: Math.floor(r() * 100),
    datePosted: iso(Math.floor(r() * 30) * DAY), firstSeen: iso(25 * DAY), contractWording: one(['contractor', 'employment', 'both', 'none', 'notext', undefined]),
    ...(r() < 0.75 ? { llmFacts: { _fingerprint: `f${i}`, workMode: one(MODES), mustHaves: [`req ${i}`, 'roadmap'], jobCountry: one(['RS', 'DE', 'US', '']), remoteEligibility: one([[], ['WORLDWIDE'], ['US']]) } } : {}),
    ...(r() < 0.3 ? { eligibility: { state: 'unknown', b2b: r() < 0.3 } } : {}),
    ...(r() < 0.1 ? { keptByUser: true } : {}),
    ...(r() < 0.04 ? { description: 12345 } : {}), // a text that is not a string stays in the row
  }))
  if (!tied) return rows
  return rows.map((row) => ({ ...row, matchScore: 60, jobopsScore: 50, blockedBy: [], qualification: 'matched', isRemote: false, datePosted: iso(3 * DAY), eligibility: { state: 'unknown' }, llmFacts: { _fingerprint: row.jobId, workMode: 'unclear', jobCountry: '', remoteEligibility: [] } }))
}
const route = (row, i) => ({
  jobId: row.jobId, title: row.title, company: row.company, location: row.location, jobUrl: row.jobUrl, provider: row.provider, site: row.site, isRemote: row.isRemote,
  datePosted: row.datePosted, salary: null, expiresAt: null, firstSeen: row.firstSeen, lastSeen: iso(DAY), closedAt: null, absentSince: null, class: ['found', 'absent', 'closed', 'held'][i % 4],
  reason: 'x', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null,
})

function fakeSpawn(rows) {
  return () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: { filteredFile: 'ok', counts: {} }, rows }))); child.emit('close', 0) })
    return child
  }
}

async function makeRoot(scored, shadow, master = false) {
  const root = tempDir('slim-root-')
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(data, 'jobs'), { recursive: true })
  fs.writeFileSync(path.join(data, 'jobs', 'scored_jobs.json'), JSON.stringify({ meta: { generatedAt: iso(0) }, jobs: scored }))
  if (master) {
    // the store is master: the database is filled by the real cutover and the file is frozen (here made unreadable, so any read of it fails the answer)
    fs.mkdirSync(path.join(data, 'config'), { recursive: true })
    const done = await runPython('import os, sys\nfrom pathlib import Path\nfrom storage import cutover\nos.environ["HOLOJOB_PIPELINE_LOCK"] = sys.argv[1] + "/jobs/.pipeline.lock"\ncutover.cutover(Path(sys.argv[1]), "scored_jobs")\ncutover.cutover(Path(sys.argv[1]), "manual_jobs", allow_missing=True)', [data])
    expect(done.code, done.stderr).toBe(0)
    fs.writeFileSync(path.join(data, 'jobs', 'scored_jobs.json'), '{ frozen: not json')
  } else if (shadow) {
    fs.mkdirSync(path.join(data, 'config'), { recursive: true })
    fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ scored_jobs: 'shadow' }))
    const done = await runPython('import sys\nfrom pathlib import Path\nfrom storage import shadow\nr = shadow.refresh(Path(sys.argv[1]))\nprint([x["result"] if "result" in x else x for x in r])', [data])
    expect(done.code, done.stderr).toBe(0)
  }
  return root
}

function ask(root, rows, { path: urlPath = '/api/jobs/list', method = 'GET', query = '', body } = {}) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { resolve({ status: this.statusCode, json: JSON.parse(text) }) } }
    const req = method === 'POST' ? Object.assign(new EventEmitter(), { method, url: urlPath, headers: { 'content-length': String(JSON.stringify(body).length) } }) : { method, url: `${urlPath}${query ? `?${query}` : ''}` }
    handleJobsListRequest(req, res, urlPath, {
      root, spawnFn: fakeSpawn(rows), ensureView: async () => {}, readPageSize: async () => 7, readWindowDays: async () => 14, readMinFitScore: async () => 50, now: () => NOW,
    }).then((done) => { if (!done) resolve({ handled: false }) }, reject)
    if (method === 'POST') setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end') })
  })
}
const strip = (answer) => JSON.parse(JSON.stringify(answer, (key, value) => (key === 'revision' ? undefined : value)))
const q = (params) => new URLSearchParams(params).toString()

afterEach(() => { clearListIndex(); closeStoreDbs(); forgetPhrases() })

describe('the list from the slim index equals the list from the file', () => {
  it.each([['a mixed list', { tied: false }], ['a list where only the clear-remote phrase decides the order', { tied: true }]])('answers every request of a seeded battery the same, in all modes: %s', async (_name, options) => {
    const scored = scoredRows(42, 60, options)
    const rows = [...scored.map(route), { ...route(scored[0], 1), jobId: 'ledger-only', title: 'Only in the ledger' }]
    const [file, slim] = [await makeRoot(scored, false), await makeRoot(scored, true)]
    const r = rng(7)
    const pick = (list) => list[Math.floor(r() * list.length)]
    const filterSets = [
      {}, { fitView: 'all' }, { fitView: 'recommended' }, { searchText: ['roadmap'] }, { searchText: ['remote'] }, { searchText: 'kubernetes' }, { searchText: ['payments', 'discovery'], fitView: 'all' },
      { remoteOnly: true }, { hideNeedsVisa: true }, { location: ['remote'] }, { provider: ['greenhouse'] }, { company: ['Acme'] }, { contractType: 'contractor' }, { contractType: 'none' },
      ...[['čaša'], ['ČAŠA'], ['ćevapi'], ['ŠUMA'], ['žaba'], ['đak'], ['ĐAK'], ['cevapi'], ['suma'], ['dak'], ['i'], ['k'], ['kelvin'], ['\u0130'], ['đak', 'roadmap'], ['čaša cevapi']].map((searchText) => ({ searchText, fitView: 'all' })),
      { status: 'saved' }, { hideNoLongerListed: true, fitView: 'all' }, { searchText: ['sponsorship'], remoteOnly: true, fitView: 'all' },
    ]
    const sorts = [null, { key: 'title', dir: 'asc' }, { key: 'tier', dir: 'desc' }, { key: 'company', dir: 'asc' }]
    let compared = 0
    for (const mode of ['active', 'all']) {
      for (const filters of filterSets) {
        for (const sort of [null, pick(sorts)]) {
          for (const extra of [{}, { ids: '1' }, { recent: '1' }]) {
            const query = q({ mode, filters: JSON.stringify(filters), ...(sort ? { sort: JSON.stringify(sort) } : {}), ...extra })
            const [a, b] = [await ask(file, rows, { query }), await ask(slim, rows, { query })]
            expect(b.status).toBe(a.status)
            expect(strip(b.json)).toEqual(strip(a.json))
            compared += 1
          }
        }
      }
      for (const offset of [7, 14, 56]) {
        const query = q({ mode, offset: String(offset), filters: JSON.stringify({ fitView: 'all' }) })
        const [a, b] = [await ask(file, rows, { query }), await ask(slim, rows, { query })]
        expect(strip(b.json)).toEqual(strip(a.json))
        compared += 1
      }
    }
    // the one-ad route (the text is read for it), the chosen-rows route and the AI context (both carry the text of their rows)
    for (const id of ['j000', 'j007', 'j031', 'j059']) {
      const [a, b] = [await ask(file, rows, { path: '/api/jobs/list/ad', query: q({ jobId: id }) }), await ask(slim, rows, { path: '/api/jobs/list/ad', query: q({ jobId: id }) })]
      expect(strip(b.json)).toEqual(strip(a.json))
      expect(b.json.row.description).toBe(a.json.row.description)
      compared += 1
    }
    const body = { jobIds: ['j001', 'j002', 'j040', 'nope'] }
    for (const [url] of [['/api/jobs/list/rows'], ['/api/jobs/list/context']]) {
      const [a, b] = [await ask(file, rows, { path: url, method: 'POST', body }), await ask(slim, rows, { path: url, method: 'POST', body })]
      expect(strip(b.json)).toEqual(strip(a.json))
      compared += 1
    }
    expect(compared).toBeGreaterThan(150)
  }, 60000) // a seeded battery of about 400 requests through two real roots: 3 to 5 s alone, over the 5 s default when the suite loads the machine (the pre-push gate failed on this)

  it('answers the same from a master scored list, and never reads the frozen file', async () => {
    const scored = scoredRows(42, 60, { tied: true })
    const rows = scored.map(route)
    const [file, master] = [await makeRoot(scored, false), await makeRoot(scored, false, true)]
    for (const query of [q({ mode: 'all', filters: JSON.stringify({ fitView: 'all' }) }), q({ mode: 'active' }), q({ mode: 'all', filters: JSON.stringify({ searchText: ['roadmap'], fitView: 'all' }) })]) {
      const [a, b] = [await ask(file, rows, { query }), await ask(master, rows, { query })]
      expect(b.status).toBe(200)
      expect(strip(b.json)).toEqual(strip(a.json))
    }
    const [a, b] = [await ask(file, rows, { path: '/api/jobs/list/ad', query: q({ jobId: 'j007' }) }), await ask(master, rows, { path: '/api/jobs/list/ad', query: q({ jobId: 'j007' }) })]
    expect(strip(b.json)).toEqual(strip(a.json))
  })

  it('does not hold the ad text in the index, and does not hand out its own hint', async () => {
    const scored = scoredRows(5, 20)
    const slim = await makeRoot(scored, true)
    const answer = await ask(slim, scored.map(route), { query: q({ mode: 'all', filters: JSON.stringify({ fitView: 'all' }) }) })
    for (const row of answer.json.rows) {
      expect(row).not.toHaveProperty('description')
      expect(row).not.toHaveProperty('_clearRemote')
    }
  })

  it('reads the file, not the database, when the file changed after the shadow was filled', async () => {
    const scored = scoredRows(11, 20)
    const slim = await makeRoot(scored, true)
    const changed = scored.map((row, i) => (i === 0 ? { ...row, title: 'Changed after the refresh' } : row))
    fs.writeFileSync(path.join(slim, 'data', 'jobs', 'scored_jobs.json'), JSON.stringify({ meta: { generatedAt: iso(0) }, jobs: changed }))
    const answer = await ask(slim, changed.map(route), { path: '/api/jobs/list/ad', query: q({ jobId: 'j000' }) })
    expect(answer.json.row.title).toBe('Changed after the refresh')
  })
})
