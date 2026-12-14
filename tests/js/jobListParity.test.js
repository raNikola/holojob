// Parity of the Jobs list between the browser's way and the server's (docs/redesign/JOBS_LIST_SERVER_PLAN.md, P1).
//
// One fixture builds the browser input (`importJobsFromFile` + the route's rows + the job-state doc + the application store) and the server input
// (the same data after a JSON round trip, deep-frozen so nothing may write to it). A seeded property test then draws random filter, mode, class and sort
// combinations and asserts that `queryJobList` (the server's function) gives the same ids, in the same order, on the first page and on every next page,
// and the same counts (computeJobStats, tier counts, class and facet counts), as the screen's own pipeline written out below, step for step.
//
// The screen's pipeline is repeated here on purpose: it is the reference that P3 replaces by a call to `queryJobList`, and until then this test is what
// holds the two together. Known and accepted difference: rows only the browser has (an `offList` row, a hand-entered job not yet synced) are not in the
// fixture, because the server cannot hold them (plan P5, Orphans).
import { describe, expect, it } from 'vitest'
import { composeJobList } from '../../src/modules/jobs/allAds.js'
import { fitViewApplies } from '../../src/modules/jobs/jobListView.js'
import { applyAllControls, classOptions, filterComposed, fitViewCut } from '../../src/modules/jobs/jobListView.js'
import { getCompanyOptions, normalizeTerms, getUniqueProviders, getUniqueSites, hiddenAsNotOnBoard } from '../../src/modules/jobs/jobFilters.js'
import { computeJobStats } from '../../src/modules/jobs/jobStats.js'
import { CATEGORY_IDS, statusCounts } from '../../src/modules/jobs/listFigures.js'
import { fitBandCounts, validMinFitScore } from '../../src/modules/jobs/fitTier.js'
import { hasMatches } from '../../src/modules/jobs/qualification.js'
import { fitScoreOf } from '../../src/modules/jobs/listRanking.js'
import { DEFAULT_SORT, SORT_COLUMNS, blockedLast, closedLast, defaultOrder, neutralCompare, neutralOrder, orderDefault, orderRows } from '../../src/modules/jobs/jobTableModel.js'
import { withServerState } from '../../src/modules/jobs/jobStateClient.js'
import { JOB_STATUSES, hasUserData, importJobsFromFile, jobMatchKey } from '../../src/modules/jobs/jobStorage.js'
import { applyExtraRows, selectExtraRows } from '../../src/modules/jobs/extraRows.js'
import { hasMatchScores } from '../../src/modules/jobs/matchScore.js'
import { dayOf, deadlineSortValue } from '../../src/modules/jobs/jobDeadline.js'
import { overlayTracking, trackerStats } from '../../src/modules/applications/trackingView.js'
import { appliedJobIds, statusFilterOptions } from '../../src/modules/applications/appliedFilter.js'
import { queryJobList, windowFor } from '../../src/modules/jobs/jobListQuery.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const WINDOW = 14 // the Settings default; a query below draws others
const DAY = 86400000
const iso = (offsetMs) => new Date(NOW - offsetMs).toISOString()

// --- a seeded generator --------------------------------------------------------------------------------------------------------------------------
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
const picker = (rand) => ({
  one: (list) => list[Math.floor(rand() * list.length)],
  chance: (p) => rand() < p,
  int: (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1)),
  some: (list, p) => list.filter(() => rand() < p),
})

const TITLES = ['Senior Product Manager', 'Product Owner', 'Technical Program Manager', 'Delivery Lead', 'Data Analyst', 'Engineering Manager', 'product manager']
const COMPANIES = ['Acme', 'Globex GmbH', 'Initech', 'Umbrella Ltd', 'acme', 'Stark Industries']
const LOCATIONS = ['Remote', 'Niš, Serbia', 'Belgrade, Serbia', 'Berlin, Germany', 'Remote, EU', 'Austin, TX']
const PROVIDERS = ['jobspy', 'greenhouse', 'lever', 'infostud', 'workable']
const SITES = ['linkedin', 'indeed', 'glassdoor', 'infostud']
const CLASSES = ['found', 'held', 'absent', 'closed', 'older_key', 'stale', 'unclassified']
const WORDS = ['payments', 'roadmap', 'sponsorship', 'kubernetes', 'discovery', 'remote', 'stakeholders']

/** The fixture: scored rows, the route's rows, the job-state doc and the application store, all plain data. */
function fixture(seed, size = 70) {
  const rand = rng(seed)
  const p = picker(rand)
  const scored = []
  for (let i = 0; i < size; i += 1) {
    const jobId = `j${String(i).padStart(3, '0')}`
    const read = !p.chance(0.1)
    const score = read && !p.chance(0.15) ? p.int(20, 95) : null
    scored.push({
      jobId, title: p.one(TITLES), company: p.one(COMPANIES), location: p.one(LOCATIONS), site: p.one(SITES), provider: p.one(PROVIDERS),
      jobUrl: `https://x.example/${jobId}`, description: `${p.one(WORDS)} ${p.one(WORDS)} ad ${jobId}`, isRemote: p.chance(0.5),
      matchScore: score, matchLabel: score === null ? 'Not read' : 'Good', dataStatus: read ? 'ok' : 'not_read',
      priority: p.one(['P1', 'P2', 'P3', 'Reject']), applyRecommendation: p.one(['Apply', 'Maybe', 'Skip']),
      blockedBy: p.chance(0.1) ? ['no_sponsorship'] : [],
      // the job-ops fit score (owner decision 2026-12-01): few values so ties happen, stale or current, or none
      ...(p.chance(0.6) ? { jobopsScore: p.one([0, 40, 69, 70, 85, 100]), jobopsCurrent: p.chance(0.85) } : {}),
      eligibility: p.chance(0.5) ? { state: p.one(['authorized', 'needs_sponsorship', 'unknown']) } : undefined,
      datePosted: p.chance(0.7) ? iso(p.int(0, 40) * DAY) : null, firstSeen: iso(p.int(1, 60) * DAY),
      isClosed: p.chance(0.1), isAbsent: p.chance(0.08),
      salaryMonthlyEur: p.chance(0.4) ? { min: p.int(1, 40) * 100, max: p.int(41, 90) * 100 } : undefined,
      engineCoverage: p.chance(0.5) ? { status: p.one(['not_evaluated', 'answered']) } : undefined,
      roleClass: p.one(['target', 'adjacent', 'other']), applyDeadline: p.chance(0.4) ? new Date(NOW + p.int(-5, 20) * DAY).toISOString().slice(0, 10) : undefined,
    })
  }
  const file = { meta: { generatedAt: iso(0) }, jobs: scored }
  const route = scored.map((row, i) => {
    const cls = p.one(CLASSES)
    return {
      jobId: row.jobId, title: row.title, company: row.company, location: row.location, jobUrl: row.jobUrl, provider: row.provider, site: row.site, isRemote: row.isRemote,
      datePosted: row.datePosted, salary: null, expiresAt: null, firstSeen: row.firstSeen, lastSeen: iso(p.int(0, 30) * DAY),
      closedAt: cls === 'closed' ? iso(DAY) : null, absentSince: cls === 'absent' ? iso(2 * DAY) : null, class: cls, reason: `why ${cls} ${i}`, reasonCode: null, from: 'ledger',
      copyGroup: p.chance(0.2) ? `g${p.int(0, 6)}` : null, matchScore: null,
    }
  })
  for (let i = 0; i < 25; i += 1) { // ads the ledger knows and no scored row holds
    const jobId = `s${String(i).padStart(3, '0')}`
    const cls = p.one(CLASSES)
    route.push({
      jobId, title: p.one(TITLES), company: p.one(COMPANIES), location: p.one(LOCATIONS), jobUrl: `https://y.example/${jobId}`, provider: p.one(PROVIDERS), site: p.one(SITES), isRemote: p.chance(0.5),
      datePosted: p.chance(0.5) ? iso(p.int(0, 40) * DAY) : null, salary: null, expiresAt: null, firstSeen: iso(p.int(10, 80) * DAY), lastSeen: iso(p.int(0, 45) * DAY),
      closedAt: cls === 'closed' ? iso(DAY) : null, absentSince: cls === 'absent' ? iso(2 * DAY) : null, class: cls, reason: `why ${cls}`, reasonCode: null, from: 'ledger',
      copyGroup: p.chance(0.2) ? `g${p.int(0, 6)}` : null, matchScore: null,
    })
  }
  const stored = importJobsFromFile(file, null).jobs
  const doc = { version: 1, updatedAt: iso(0), jobs: {} }
  for (const job of stored) {
    if (p.chance(0.3)) doc.jobs[jobMatchKey(job)] = { jobId: job.jobId, status: p.one(['saved', 'rejected', 'new']), statusAt: iso(DAY), keep: p.chance(0.3) }
  }
  const applications = {}
  for (const jobId of p.some([...scored.map((r) => r.jobId), 's001', 's002', 's003'], 0.12)) {
    applications[`a-${jobId}`] = {
      id: `a-${jobId}`, schemaVersion: 1, createdAt: iso(5 * DAY), posting: { jobId, title: `T ${jobId}`, company: 'Acme', capturedAt: iso(5 * DAY) },
      attempt: { channel: 'company_site', channelDetail: '', applicationUrl: '', appliedDate: '2026-11-03', cv: null }, events: [],
    }
  }
  return {
    stored,
    server: route,
    jobStateDoc: doc,
    applications: { status: 'ready', store: { applications }, settings: { stages: { work: [{ key: 'applied', label: 'Applied' }, { key: 'interview', label: 'Interview' }] } } },
  }
}

/** The server's copy of the input: JSON in and out, and frozen, so a write to it throws. */
function serverCopy(input) {
  const freeze = (value) => {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) }
    return value
  }
  return freeze(JSON.parse(JSON.stringify(input)))
}

// --- the screen's pipeline, as it was before the query existed -----------------------------------------------------------------------------------
function screenFiltered(input, query) {
  const { stored, server, jobStateDoc, applications } = input
  const store = applications.status === 'ready' ? applications.store : null
  const settings = applications.settings
  const composed = composeJobList({ stored, server, applications, reference: NOW, activeWindowDays: query.windowDays, jobStateDoc })
  const rows = overlayTracking(withServerState(query.mode === 'all' ? composed.all : composed.active, jobStateDoc), store, settings)
    .map((row) => (row.serverOnly && row.applicationTracking ? { ...row, status: 'applied_manually' } : row))
  const shown = query.mode === 'all' ? applyAllControls(rows, { classes: new Set(query.classes), recent: query.recent, reference: NOW, windowDays: query.windowDays }) : rows
  const effective = query.mode === 'all' ? { ...query.filters, showNotOnBoard: true, fitView: 'all' } : query.filters
  // The fit view (owner decision 2026-12-01): the screen counts before the cut and cuts after, as JobDiscoveryScreen does.
  const beforeFitView = filterComposed(shown, { ...effective, fitView: 'all' }, { appliedJobIds: appliedJobIds(store) })
  // Recommended is the fixed window over the whole Active list (owner decision 2026-12-11), never over the filtered rows.
  const activeAll = overlayTracking(withServerState(composed.active, jobStateDoc), store, settings).map((row) => (row.serverOnly && row.applicationTracking ? { ...row, status: 'applied_manually' } : row))
  const cut = { matching: hasMatches(rows), windowIds: windowFor(activeAll, { minFitScore: query.minFitScore, reference: NOW, appliedIds: appliedJobIds(store) }), appliedIds: appliedJobIds(store) }
  const filtered = fitViewCut(beforeFitView, effective.fitView, validMinFitScore(query.minFitScore), cut)
  return { composed, rows, shown, effective, beforeFitView, filtered, store, settings, cut }
}

const refDefaultOrder = (rows) => closedLast(blockedLast(defaultOrder(rows)))
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

function randomQuery(p) {
  const filters = {}
  if (p.chance(0.3)) filters.searchText = p.chance(0.5) ? [p.one([...WORDS, 'manager', 'ACME', 'zzz', ' lead '])] : p.some([...WORDS, 'manager', 'ACME', 'zzz'], 0.3).slice(0, 3)
  if (p.chance(0.2)) filters.provider = p.some(PROVIDERS, 0.4)
  if (p.chance(0.2)) filters.site = p.some(SITES, 0.4)
  if (p.chance(0.15)) filters.company = p.some(COMPANIES, 0.4)
  if (p.chance(0.2)) filters.location = p.chance(0.5) ? [p.one(['remote', 'serbia', 'ber'])] : p.some(['remote', 'serbia', 'ber'], 0.5).slice(0, 3)
  if (p.chance(0.2)) filters.remoteOnly = true
  if (p.chance(0.15)) filters.hideNeedsVisa = true
  if (p.chance(0.2)) filters.hideNoLongerListed = true
  if (p.chance(0.15)) filters.showNotOnBoard = true
  if (p.chance(0.2)) filters.status = p.one(['new', 'saved', 'rejected', 'applied', 'applied_manually'])
  if (p.chance(0.2)) Object.assign(filters, { salaryMode: 'set', salaryFrom: String(p.int(1, 4) * 1000), salaryTo: String(p.int(5, 9) * 1000), salaryIncludeUnknown: p.chance(0.5) })
  if (p.chance(0.6)) filters.fitView = p.one(['recommended', 'all'])
  const mode = p.one(['active', 'all'])
  const sort = p.one([null, DEFAULT_SORT, { key: 'tier', dir: 'asc' }, ...Object.keys(SORT_COLUMNS).flatMap((key) => [{ key, dir: 'asc' }, { key, dir: 'desc' }])])
  return {
    mode, filters, sort, classes: mode === 'all' && p.chance(0.5) ? p.some(CLASSES, 0.4) : [], recent: mode === 'all' && p.chance(0.3),
    limit: p.one([1, 3, 10, 25, 100]),
    windowDays: p.one([1, 7, 14, 30, 365]), // the Settings period: an absent ad is in Active only within it
    minFitScore: p.one([null, 0, 50, 70, 100]), // Settings minFitScore; null = not read (the view then cuts nothing)
  }
}

describe('the default sort key is the table\'s default order, as one comparison', () => {
  it.each([1, 2, 3, 4, 5, 6])('seed %i: orderDefault equals closedLast(blockedLast(defaultOrder(rows)))', (seed) => {
    const { stored, server } = fixture(seed * 101, 120)
    // route rows add closed rows and rows with no score; shuffle so the arrival order is not the answer
    const rand = rng(seed)
    const rows = [...stored, ...server.map((r) => ({ ...r, blockedBy: rand() < 0.1 ? ['x'] : [], isClosed: r.class === 'closed', matchScore: rand() < 0.5 ? Math.floor(rand() * 100) : null }))]
      // a job-ops score (few values, so ties happen), stale or current, or none
      .map((row) => (rand() < 0.6 ? { ...row, jobopsScore: [0, 50, 75, 100][Math.floor(rand() * 4)], jobopsCurrent: rand() < 0.85 } : row))
      .map((row) => ({ row, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.row)
    const ids = (list) => list.map((r) => r.jobId)
    expect(ids(orderDefault(rows))).toEqual(ids(refDefaultOrder(rows)))
  })
})

/**
 * The screen's pipeline on `input` against the server's query on `frozen`, for 120 seeded random queries: the same ads in the same order on every page, and
 * the same counts. `frozen` is what the server holds (JSON, deep-frozen); `input` is what the browser holds.
 */
function checkParity(input, frozenOrFor, seed, rounds = 120) {
  const serverFor = typeof frozenOrFor === 'function' ? frozenOrFor : () => frozenOrFor
  const rand = rng(seed * 7919)
  const p = picker(rand)
  let nonEmpty = 0
  for (let n = 0; n < rounds; n += 1) {
    const query = randomQuery(p)
    const frozen = serverFor(query)
    const ref = screenFiltered(input, query)
    const today = dayOf(NOW)
    const full = []
    let offset = 0
    let first = null
    for (;;) {
      const page = queryJobList({ ...frozen, reference: NOW, activeWindowDays: query.windowDays, minFitScore: query.minFitScore, mode: query.mode, filters: query.filters, classes: query.classes, recent: query.recent, sort: query.sort, offset, limit: query.limit, today })
      first ??= page
      expect(page.total).toBe(ref.filtered.length)
      expect(page.rows.length).toBeLessThanOrEqual(query.limit)
      full.push(...page.rows)
      offset += query.limit
      if (offset >= page.total) break
    }
    const ids = full.map((r) => r.jobId)
    expect(new Set(ids).size).toBe(ids.length) // no ad on two pages
    expect([...ids].sort()).toEqual(ref.filtered.map((r) => r.jobId).sort()) // every ad on some page
    if (ids.length) nonEmpty += 1

    // select-all across pages: the ids of every matching ad, in the same order; and a rows-only page is the same rows with no counts
    const everyId = queryJobList({ ...frozen, reference: NOW, activeWindowDays: query.windowDays, minFitScore: query.minFitScore, mode: query.mode, filters: query.filters, classes: query.classes, recent: query.recent, sort: query.sort, offset: 0, limit: 1, today, withIds: true })
    expect(everyId.ids).toEqual(ids)
    // a row only the server holds can be selected too (its status goes to the server's job state); a filtered-out ad is a link only
    expect(everyId.selectableIds).toEqual(full.filter((row) => !row.serverOnly || row.from !== 'filtered').map((row) => row.jobId))
    const rowsOnly = queryJobList({ ...frozen, reference: NOW, activeWindowDays: query.windowDays, minFitScore: query.minFitScore, mode: query.mode, filters: query.filters, classes: query.classes, recent: query.recent, sort: query.sort, offset: 0, limit: query.limit, today, withCounts: false })
    expect(rowsOnly.counts).toBeNull()
    expect(rowsOnly.rows.map((r) => r.jobId)).toEqual(first.rows.map((r) => r.jobId))

    if (!query.sort || query.sort === DEFAULT_SORT) {
      expect(ids).toEqual(refDefaultOrder(ref.filtered).map((r) => r.jobId))
    } else {
      // a picked column: the same ads in the same order as the browser's full rows give, and sorted by its value (empty last, either direction), ties in the neutral order
      expect(ids).toEqual(orderRows(ref.filtered, query.sort, today).map((r) => r.jobId))
      const column = SORT_COLUMNS[query.sort.key]
      const value = query.sort.key === 'deadline' ? (r) => deadlineSortValue(r, today) : column.value
      const sign = query.sort.dir === 'desc' ? -1 : 1
      const empty = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v))
      for (let i = 1; i < full.length; i += 1) {
        const a = value(full[i - 1])
        const b = value(full[i])
        if (empty(a) && !empty(b)) throw new Error(`an empty value before a value at ${i} (${query.sort.key})`)
        if (empty(a) || empty(b)) continue
        const order = column.type === 'number' ? a - b : collator.compare(String(a).trim(), String(b).trim())
        expect(sign * order).toBeLessThanOrEqual(0)
        if (order === 0) expect(neutralCompare(full[i - 1], full[i])).toBeLessThan(0)
      }
    }

    // counts: the screen's, from the same rows
    const viewJobs = overlayTracking(withServerState(input.stored, input.jobStateDoc), ref.store, ref.settings)
    const counts = first.counts
    const min = validMinFitScore(query.minFitScore)
    // The Recommended card is the Jobs list's Recommended view with no filter picked, whatever the list shows now (owner decision 2026-12-05): hidden copies
    // and archived rows are not counted.
    const recommendedList = queryJobList({ ...frozen, reference: NOW, activeWindowDays: query.windowDays, minFitScore: query.minFitScore, mode: 'active', filters: { fitView: 'recommended' }, offset: 0, limit: 1, today })
    const recommended = recommendedList.fitView.applied ? recommendedList.total : 0
    // One definition (listFigures.js): the stats and the figures count the WHOLE Active list, not the stored file and not the filtered rows.
    const activeRows = overlayTracking(withServerState(ref.composed.active, input.jobStateDoc), ref.store, ref.settings).map((row) => (row.serverOnly && row.applicationTracking ? { ...row, status: 'applied_manually' } : row))
    // The Activity screen's split of that same list (owner brief 2026-12-14): the window's own ads, and the Saved / Keep ads beside it. Worked out here from the list's ids and the window.
    const windowIds = windowFor(activeRows, { minFitScore: query.minFitScore, reference: NOW, appliedIds: appliedJobIds(ref.store) })
    const listedIds = recommended ? queryJobList({ ...frozen, reference: NOW, activeWindowDays: query.windowDays, minFitScore: query.minFitScore, mode: 'active', filters: { fitView: 'recommended' }, offset: 0, limit: recommended, today }).rows.map((row) => row.jobId) : []
    const recommendedWindow = listedIds.filter((id) => windowIds.has(id)).length
    expect(counts.stats).toEqual({ ...computeJobStats(activeRows, { minFitScore: min }), total: activeRows.length, ...statusCounts(activeRows), ...trackerStats(ref.store, ref.settings), recommended, recommendedWindow, recommendedExtras: recommended - recommendedWindow, matchTarget: null })
    expect(counts.figures.active.total).toBe(ref.composed.active.length)
    expect(CATEGORY_IDS.reduce((sum, id) => sum + counts.figures.active[id], 0)).toBe(counts.figures.active.total) // every row in exactly one category
    expect(counts.figures.active.recommended).toBe(recommended)
    if (query.mode === 'active') {
      expect(counts.figures.filtered.total).toBe(ref.beforeFitView.length) // the filtered number is the rows after the owner's filters, inside Active
      expect(counts.figures.filtered.total).toBeLessThanOrEqual(counts.figures.active.total)
    } else {
      expect(counts.figures.filtered).toBeNull()
    }
    const recommendedFit = fitViewApplies('recommended', min, ref.cut.matching) ? { recommended: fitViewCut(ref.beforeFitView, 'recommended', min, ref.cut).length } : {}
    expect(counts.fit).toEqual({ ...fitBandCounts(ref.beforeFitView, min), ...recommendedFit, shown: ref.filtered.length, all: ref.beforeFitView.length })
    // the recommended view only cuts: every row it shows is in All active, and the counts add up
    expect(ref.filtered.every((row) => ref.beforeFitView.includes(row))).toBe(true)
    expect(counts.classOptions).toEqual(query.mode === 'all' ? classOptions(ref.rows) : [])
    expect(counts.notOnBoardHidden).toBe(query.mode === 'active' ? ref.shown.filter((job) => hiddenAsNotOnBoard(job, ref.effective)).length : 0)
    expect(counts.copies).toEqual(ref.composed.copies)
    expect(counts.hasServerOnly).toBe(ref.rows.some((row) => row.serverOnly))
    expect(counts.facets).toEqual({
      hasScores: hasMatchScores(ref.rows), sites: getUniqueSites(ref.rows), providers: getUniqueProviders(ref.rows), companyOptions: getCompanyOptions(ref.rows),
      statusOptions: statusFilterOptions(JOB_STATUSES, ref.rows, ref.store, { active: query.mode === 'active' }),
    })
  }
  expect(nonEmpty).toBeGreaterThan(40) // the draw is not all empty answers
}

describe('the default order makes a row\'s key once, not once per comparison', () => {
  // A list of thousands of ads took 4 s a request when each comparison made both keys again (found on a simulated JobSpy run). This is not about time: it counts how often
  // a row is read, which is the same on any machine.
  const rowsReadCounting = (count) => {
    let reads = 0
    const rows = Array.from({ length: count }, (_, i) => ({
      jobId: `r${String(i).padStart(5, '0')}`, title: `Ad ${i}`, dataStatus: 'ok', datePosted: new Date(NOW - (i % 40) * DAY).toISOString(),
      get matchScore() { reads += 1; return 20 + (i % 70) },
    }))
    return { rows, reads: () => reads }
  }

  it('the default order reads each row a bounded number of times, however long the list', () => {
    const small = rowsReadCounting(200)
    orderDefault(small.rows)
    const large = rowsReadCounting(3000)
    orderDefault(large.rows)
    expect(large.reads() / 3000).toBeLessThan(8) // per row; a comparison-by-comparison key was about log2(n) times that
    expect(large.reads() / 3000).toBeLessThanOrEqual(small.reads() / 200 + 1) // and it does not grow with the length of the list
  })

  it('and gives the same order as before', () => {
    const { rows } = rowsReadCounting(300)
    const shuffled = rows.map((row) => ({ row, k: Math.sin(Number(row.jobId.slice(1)) * 12.9898) })).sort((a, b) => a.k - b.k).map((x) => x.row)
    expect(orderDefault(shuffled).map((r) => r.jobId)).toEqual(refDefaultOrder(shuffled).map((r) => r.jobId))
  })
})

describe('the server\'s query gives what the screen works out, on every page', () => {
  it.each([11, 22, 33, 44])('seed %i: ids, order, pages and counts agree for 120 random queries', (seed) => {
    const input = fixture(seed)
    checkParity(input, serverCopy(input), seed)
  })

  it('the default order of a page never depends on the order the rows arrive in', () => {
    const input = fixture(5)
    const shuffled = { ...input, stored: [...input.stored].reverse(), server: [...input.server].reverse() }
    const ask = (i) => queryJobList({ ...i, reference: NOW, activeWindowDays: WINDOW, mode: 'all', filters: {}, offset: 0, limit: 500 }).rows.map((r) => r.jobId)
    expect(ask(shuffled)).toEqual(ask(input))
  })

  it('refuses a missing page size, a bad offset and an unknown mode instead of guessing', () => {
    const base = { ...fixture(6), reference: NOW, activeWindowDays: WINDOW, mode: 'active', filters: {}, offset: 0, limit: 10 }
    expect(() => queryJobList({ ...base, limit: undefined })).toThrow(TypeError)
    expect(() => queryJobList({ ...base, limit: 0 })).toThrow(TypeError)
    expect(() => queryJobList({ ...base, offset: -1 })).toThrow(TypeError)
    expect(() => queryJobList({ ...base, offset: 1.5 })).toThrow(TypeError)
    expect(() => queryJobList({ ...base, mode: 'every' })).toThrow(TypeError)
    // the Active period is Settings': none, or one that is not whole days from 1 to 365, is no list
    for (const bad of [undefined, null, 0, -1, 1.5, 366, '14']) expect(() => queryJobList({ ...base, activeWindowDays: bad })).toThrow(TypeError)
  })

  it('a page past the end is empty, and the total stays', () => {
    const input = fixture(7)
    const all = queryJobList({ ...input, reference: NOW, activeWindowDays: WINDOW, mode: 'all', filters: {}, offset: 0, limit: 1000 })
    const past = queryJobList({ ...input, reference: NOW, activeWindowDays: WINDOW, mode: 'all', filters: {}, offset: all.total + 5, limit: 10 })
    expect(past.rows).toEqual([])
    expect(past.total).toBe(all.total)
  })
})

describe('a picked column only changes the order of equal values, so the same ads come in the same order on a server and a browser', () => {
  it('the fit column in its default direction is the default order among equal scores', () => {
    const input = fixture(9)
    const ids = (sort) => queryJobList({ ...input, reference: NOW, activeWindowDays: WINDOW, mode: 'all', filters: {}, sort, offset: 0, limit: 1000 }).rows
    const tier = ids({ key: 'tier', dir: 'desc' })
    const index = (row) => fitScoreOf(row)
    // rows of one tier come in the neutral order
    for (let i = 1; i < tier.length; i += 1) {
      if (index(tier[i - 1]) === index(tier[i]) && index(tier[i]) !== null) expect(neutralCompare(tier[i - 1], tier[i])).toBeLessThan(0)
    }
    expect(neutralOrder(tier).length).toBe(tier.length)
  })
})

// --- the browser's own rows (P2b): rows only the browser has, and owner work the server cannot see ---------------------------------------------------
//
// The browser holds `offList` rows, hand-entered jobs the server was never given, and owner work (outreach, assets, insights, legacy tracking, a status or
// Keep not yet on the server) on rows the server does hold. The server is told about them only through `selectExtraRows` (an allowlist) and
// `applyExtraRows`; the same ids, order, pages and counts must come out as when the screen works from its own full rows.
const OWNER_WORK = [
  () => ({ outreach: { status: 'sent', contacts: [{ name: 'Ann Recruiter', email: 'ann@recruiter.example' }] } }),
  () => ({ tailoredAssets: { resumeMd: '# private tailored cv' } }),
  () => ({ aiInsights: { summary: 'private insight' } }),
  () => ({ applicationTracking: { applied: true, interviewStage: 'Interview', followUpDate: '2026-10-01', recruiterEmail: 'r@recruiter.example', notes: 'private tracking note' } }),
  () => ({ applicationTracking: { applied: false, interviewStage: 'Rejected', followUpDate: '', notes: 'private' } }),
  () => ({ status: 'saved' }),
  () => ({ status: 'rejected' }),
  () => ({ keptByUser: true }),
]

function browserRowsFixture(seed) {
  const base = fixture(seed)
  const rand = rng(seed * 31 + 7)
  const p = picker(rand)
  const scoreFields = (row) => ({ matchScore: p.chance(0.8) ? p.int(20, 95) : null, matchLabel: 'Good', dataStatus: 'ok', priority: p.one(['P1', 'P2', 'P3']), applyRecommendation: p.one(['Apply', 'Maybe', 'Skip']), blockedBy: [], ...row })
  const rowOf = (jobId, extra) => scoreFields({
    jobId, title: p.one(TITLES), company: p.one(COMPANIES), location: p.one(LOCATIONS), site: p.one(SITES), provider: p.one(PROVIDERS), jobUrl: `https://z.example/${jobId}`,
    description: `${p.one(WORDS)} private-browser-ad ${jobId}`, isRemote: p.chance(0.5), datePosted: p.chance(0.6) ? iso(p.int(0, 30) * DAY) : null, firstSeen: iso(p.int(1, 50) * DAY),
    salaryMonthlyEur: p.chance(0.5) ? { min: p.int(1, 40) * 100, max: p.int(41, 90) * 100 } : undefined, eligibility: p.chance(0.5) ? { state: p.one(['authorized', 'needs_sponsorship', 'unknown']) } : undefined,
    roleClass: p.one(['target', 'adjacent', 'other']), applyDeadline: p.chance(0.4) ? new Date(NOW + p.int(-5, 20) * DAY).toISOString().slice(0, 10) : undefined, engineCoverage: p.chance(0.5) ? { status: 'not_evaluated' } : undefined, ...extra,
  })
  const synced = ['man-synced-1', 'man-synced-2'].map((id) => rowOf(id, { manualEntry: true, provider: 'manual', site: 'manual', createdAt: iso(3 * DAY), status: 'new' }))
  const unsynced = ['man-local-1', 'man-local-2', 'man-local-3'].map((id, i) => rowOf(id, {
    manualEntry: true, provider: 'manual', site: 'manual', createdAt: iso(2 * DAY), status: 'new', notes: `PRIVATE-NOTE-${id}`, extraLinks: [`https://private.example/${id}`], sourceUrl: `https://private.example/source/${id}`,
    ...(i === 0 ? { description: '', matchScore: null, matchLabel: 'Not read', dataStatus: 'not_read' } : {}),
  }))
  const offList = Array.from({ length: 6 }, (_, i) => rowOf(`off${i}`, { offList: true, ...p.one(OWNER_WORK)(), isClosed: p.chance(0.2) }))
  const withWork = base.stored.map((row) => (p.chance(0.3) ? { ...row, ...p.one(OWNER_WORK)(), ...(p.chance(0.3) ? p.one(OWNER_WORK)() : {}) } : row))
  const local = [...withWork, ...synced.map((row) => ({ ...row, ...(p.chance(0.5) ? p.one(OWNER_WORK)() : {}) })), ...unsynced, ...offList]
  const routeExtra = [...offList.slice(0, 3), ...unsynced.slice(1, 2), ...synced].map((row, i) => ({
    jobId: row.jobId, title: row.title, company: row.company, location: row.location, jobUrl: row.jobUrl, provider: row.provider, site: row.site, isRemote: row.isRemote,
    datePosted: row.datePosted, salary: null, expiresAt: null, firstSeen: row.firstSeen, lastSeen: iso(p.int(0, 30) * DAY), closedAt: null, absentSince: null, class: p.one(CLASSES), reason: `why ${i}`,
    reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null,
  }))
  const server = [...base.server, ...routeExtra]
  const serverStored = [...base.stored, ...synced] // what the server holds from its scored file: the scored rows and the hand-entered jobs it was given
  // what the browser sends: slim rows, and the ad's text only while a text search is on (it is 88% of a row's bytes and only a search reads it)
  const rowsFor = (withText) => JSON.parse(JSON.stringify(selectExtraRows(local, { withText })))
  const extraRows = rowsFor(false)
  const inputWith = (rows) => ({ stored: applyExtraRows(serverStored, rows), server, jobStateDoc: base.jobStateDoc, applications: base.applications })
  const slim = serverCopy(inputWith(extraRows))
  const withText = serverCopy(inputWith(rowsFor(true)))
  return {
    browser: { stored: local, server, jobStateDoc: base.jobStateDoc, applications: base.applications },
    serverFor: (query) => (normalizeTerms(query.filters.searchText).length ? withText : slim),
    serverInput: inputWith(extraRows),
    serverWithout: { stored: serverStored, server, jobStateDoc: base.jobStateDoc, applications: base.applications },
    extraRows,
  }
}

describe('the browser\'s own rows reach the server through the allowlist, and the list is the same', () => {
  it.each([101, 202, 303, 404])('seed %i: ids, order, every page and every count agree with the screen working from its full rows', (seed) => {
    const { browser, serverFor, extraRows } = browserRowsFixture(seed)
    expect(extraRows.length).toBeGreaterThan(10)
    checkParity(browser, serverFor, seed, 100)
  })

  it('the harness can tell: without the extra rows the same check fails', () => {
    const { browser, serverWithout } = browserRowsFixture(101)
    expect(() => checkParity(browser, serverCopy(serverWithout), 101, 100)).toThrow()
  })

  it('the ad\'s text goes only with a text search, and a search without it would not find the same ads', () => {
    const { browser, extraRows } = browserRowsFixture(303)
    expect(extraRows.some((row) => 'description' in row)).toBe(false)
    const withText = selectExtraRows(browser.stored, { withText: true })
    expect(withText.filter((row) => row.offList || row.manualEntry).every((row) => typeof row.description === 'string' || row.description === undefined)).toBe(true)
    expect(withText.some((row) => typeof row.description === 'string' && row.description.length > 0)).toBe(true)
    // the same search over the slim rows finds fewer of the browser's own ads: that is why the text is sent while a search is on
    const search = { mode: 'all', filters: { searchText: 'private-browser-ad' }, offset: 0, limit: 1000, reference: NOW }
    const stored = (rows) => applyExtraRows(importJobsFromFile({ jobs: [] }, null).jobs, rows)
    const found = (rows) => queryJobList({ stored: stored(rows), server: null, activeWindowDays: WINDOW, applications: browser.applications, jobStateDoc: browser.jobStateDoc, ...search }).total
    expect(found(withText)).toBeGreaterThan(found(extraRows))
  })

  it('sends only the browser-only rows in full, the others as owner state, and nothing for a row the owner has not worked on', () => {
    const { browser, extraRows } = browserRowsFixture(202)
    const byId = new Map(extraRows.map((row) => [row.jobId, row]))
    const worked = (row) => hasUserData(row)
    for (const row of browser.stored) {
      const sent = byId.get(row.jobId)
      if (row.offList || row.manualEntry) expect(sent?.title).toBe(row.title)
      else if (worked(row)) expect(Object.keys(sent)).not.toContain('title') // owner state only: the server's own ad fields stand
      else expect(sent).toBeUndefined()
    }
  })
})
