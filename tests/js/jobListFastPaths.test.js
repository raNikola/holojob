// TD-18: the faster list paths may not change an answer. Each has an off switch; the same seeded rows are asked with every switch off (the earlier way: nothing shared between
// Active and History, the whole list sorted) and on, and the whole answer must be equal. The rows are made for the hard cases: ties on every part of the default key, ids that
// repeat a score, diacritics and LIKE wildcards, locations, the Recommended window, Saved / applied / kept ads, closed ads, queries with no result and pages past the end.
import { describe, expect, it } from 'vitest'
import { clearListBases, listBaseCache, pageSelection, queryJobList } from '../../src/modules/jobs/jobListQuery.js'
import { firstByDefault, orderDefault } from '../../src/modules/jobs/jobTableModel.js'
import { companyParts } from '../../src/modules/jobs/jobFilters.js'
import { importJobsFromFile, jobMatchKey } from '../../src/modules/jobs/jobStorage.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const DAY = 864e5
const iso = (ago) => new Date(NOW - ago).toISOString()
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const COMPANIES = ['Acme', 'acme', 'Fivetran Serbia', 'Bank of Serbia', 'Zürich Öl AG', 'Đorđe d.o.o.', '100%_Co', '']
const LOCATIONS = ['Remote', 'Niš, Serbia', 'Nis, Serbia', 'Berlin, Germany', 'Remote, EU', 'Austin, TX']
const TITLES = ['Product Manager', 'Šef proizvoda', 'Product Owner', '100% Remote PM', 'a_b\\c']

function input(seed, size) {
  const r = rng(seed)
  const one = (list) => list[Math.floor(r() * list.length)]
  const file = []
  const route = []
  for (let i = 0; i < size; i += 1) {
    const jobId = `j${String(Math.floor(r() * 1e6)).padStart(6, '0')}-${i}`
    const posted = r() < 0.15 ? null : iso(one([1, 2, 2, 3, 20]) * DAY) // few values: many ties
    const cls = one(['found', 'found', 'found', 'held', 'absent', 'closed', 'older_key', 'stale'])
    const row = {
      jobId, title: one(TITLES), company: one(COMPANIES), location: one(LOCATIONS), site: 'linkedin', provider: 'jobspy', jobUrl: `https://x.example/${jobId}`,
      description: one(['payments roadmap', 'Niš office, 100% remote', 'İstanbul a_b', '']), datePosted: posted, firstSeen: iso(5 * DAY), dataStatus: 'ok',
      matchScore: one([null, 50, 80, 80]), blockedBy: r() < 0.1 ? ['no_sponsorship'] : [], _clearRemote: null,
      ...(r() < 0.7 ? { jobopsScore: one([0, 70, 70, 85, 85, 100]), jobopsCurrent: true } : {}),
      ...(r() < 0.5 ? { matchPercent: one([10, 60, 90]), qualification: one(['qualified', 'unclear', 'not_qualified']) } : {}),
      ...(r() < 0.3 ? { eligibility: { state: one(['authorized', 'needs_sponsorship']) } } : {}),
    }
    file.push(row)
    route.push({
      jobId, title: row.title, company: row.company, location: row.location, jobUrl: row.jobUrl, provider: 'jobspy', site: 'linkedin', datePosted: posted, firstSeen: row.firstSeen,
      lastSeen: iso(one([0, 1, 30]) * DAY), closedAt: cls === 'closed' ? iso(DAY) : null, class: cls, reason: 'x', reasonCode: null, from: 'ledger', copyGroup: r() < 0.1 ? `g${Math.floor(r() * 4)}` : null, matchScore: null,
    })
  }
  const stored = importJobsFromFile({ meta: {}, jobs: file }, null).jobs
  const jobs = {}
  for (const job of stored) if (r() < 0.12) jobs[jobMatchKey(job)] = { jobId: job.jobId, status: one(['saved', 'rejected', 'new']), statusAt: iso(DAY), keep: r() < 0.3 }
  return { stored, server: route, jobStateDoc: { version: 1, jobs }, applications: { status: 'ready', store: { applications: {} }, settings: {} } }
}

const SORTS = [null, { key: 'title', dir: 'asc' }, { key: 'company', dir: 'desc' }, { key: 'date', dir: 'desc' }]
const FILTERS = [
  {}, { fitView: 'all' }, { fitView: 'recommended' }, { location: ['niš'] }, { location: ['remote'], fitView: 'all' }, { searchText: ['100%'] }, { searchText: ['a_b'] },
  { searchText: ['nothing-here'] }, { company: ['Fivetran'] }, { remoteOnly: true },
]
const PAGES = [{ offset: 0, limit: 5 }, { offset: 5, limit: 5 }, { offset: 0, limit: 1 }, { offset: 10000, limit: 5 }]
const RANKING = [null, { weights: { adAge: 2, reposts: 0, authUnconfirmed: 5, modeNotStated: 0 }, excludeClosed: false, percentile: null, matchTarget: 20 }]

function everyAnswer(data) {
  const out = []
  for (const ranking of RANKING) {
    for (const mode of ['active', 'all']) {
      for (const [f, filters] of FILTERS.entries()) {
        const page = PAGES[f % PAGES.length]
        const sort = SORTS[f % SORTS.length]
        for (const asked of [{ sort: null, ...page }, { sort, offset: 0, limit: 7 }]) {
          out.push(queryJobList({ ...data, ranking, reference: NOW, activeWindowDays: 14, minFitScore: 70, today: NOW, mode, filters, ...asked }))
        }
      }
      out.push(queryJobList({ ...data, ranking, reference: NOW, activeWindowDays: 14, minFitScore: 70, mode, filters: {}, offset: 0, limit: 1, withIds: true }))
    }
  }
  return out
}

describe('the faster list paths', () => {
  it.each([[1, 400], [2, 400], [3, 37]])('give the earlier answers (seed %i, %i ads)', (seed, size) => {
    const data = input(seed, size)
    listBaseCache.off = true
    pageSelection.off = true
    let before
    try { before = everyAnswer(data) } finally { listBaseCache.off = false; pageSelection.off = false }
    clearListBases()
    expect(everyAnswer(data)).toEqual(before)
  })

  it('selects the first rows of the default order, equal keys and repeated ids in the order they arrived', () => {
    const rows = input(9, 500).server.map((row, i) => ({ ...row, jobopsScore: [70, 85][i % 2], jobId: `id${i % 200}`, at: i }))
    for (const matchFirst of [true, false]) {
      for (const count of [0, 1, 2, 17, 50, 124, 125, 500, 900]) {
        expect(firstByDefault(rows, count, matchFirst).map((row) => row.at)).toEqual(orderDefault(rows, matchFirst).slice(0, count).map((row) => row.at))
      }
    }
  })

  it('gives the same company parts when a name is asked again', () => {
    for (const name of [...COMPANIES, null, undefined, '  Fivetran   Serbia ']) {
      const first = companyParts(name)
      expect(companyParts(name)).toEqual(first)
      expect(Object.isFrozen(first)).toBe(true)
    }
  })
})
