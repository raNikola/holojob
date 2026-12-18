// Recommended through the REAL list route (owner brief 2026-12-11, work package "sources"): the window of Settings matchTarget ads plus the Saved and Keep ads, which take no
// place. A Saved ad outside the window must be shown and counted (N + 1); unsave leaves it; Applied goes to History and the window refills. Over a temp data dir.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearListIndex, handleJobsListRequest } from '../../scripts/job-list.js'
import { seedJobState } from './db/seedState.js'
import { cutOver, writeApplications, applicationsBytes } from './db/cutOver.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const DAY = 86400000
const iso = (ms) => new Date(NOW - ms).toISOString()
const TARGET = 3
const SETTINGS = { minFitScore: 50, matchTarget: TARGET }
let root

// Ads a..h, job-ops scores 90 down to 55: the window is the three best (a, b, c); d..h are open and outside it.
const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const scored = (id, i) => ({
  jobId: id, title: `Product Manager ${id}`, company: `Co ${id}`, location: 'Remote', site: 'linkedin', provider: 'jobspy', jobUrl: `https://x.example/${id}`, description: `Ad text ${id}. `.repeat(20),
  isRemote: true, matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok', jobopsScore: 90 - i * 5,
  datePosted: iso(DAY), firstSeen: iso(2 * DAY),
})
const routeRow = (row) => ({
  jobId: row.jobId, title: row.title, company: row.company, location: row.location, jobUrl: row.jobUrl, provider: row.provider, site: row.site, isRemote: true, datePosted: row.datePosted,
  salary: null, expiresAt: null, firstSeen: row.firstSeen, lastSeen: iso(DAY), closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null,
})
const ROWS = IDS.map(scored)

function write(rel, value) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
}
const state = (jobs) => seedJobState(root, { version: 1, updatedAt: iso(0), jobs: Object.fromEntries(Object.entries(jobs).map(([id, s]) => [`url:https://x.example/${id}`, { jobId: id, status: 'new', statusAt: iso(0), keep: false, ...s }])) })

beforeEach(() => {
  clearListIndex()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'recommended-route-'))
  write('data/jobs/scored_jobs.json', { meta: { generatedAt: iso(0) }, jobs: ROWS })
  cutOver(root, 'scored_jobs')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const spawnFn = () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: { filteredFile: 'ok', counts: {} }, rows: ROWS.map(routeRow) }))); child.emit('close', 0) })
  return child
}

/** One GET of the real route, the way the screen asks for the Recommended tab. */
function ask(params) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, setHeader() {}, end(text) { resolve(JSON.parse(text)) } }
    const url = `/api/jobs/list?${new URLSearchParams({ mode: 'active', filters: JSON.stringify({ fitView: 'recommended' }), ...params })}`
    handleJobsListRequest({ method: 'GET', url }, res, '/api/jobs/list', {
      root, spawnFn, ensureView: async () => {}, readPageSize: async () => 50, readWindowDays: async () => 14, readSettings: async () => SETTINGS, now: () => NOW,
    }).then(() => {}, reject)
  })
}
/**
 * The ids of the Recommended tab and every figure the screen shows for it: the tab badge (`counts.fit.recommended`), "Showing N of M" (`total` and `counts.viewTotal`),
 * the Analytics card (`counts.stats.recommended`) and the figures row (`counts.figures.active.recommended`). They must all say the same number.
 */
async function recommended() {
  clearListIndex()
  const list = await ask({ ids: '1' })
  const { counts, total } = await ask({})
  const figures = [counts.fit.recommended, counts.viewTotal, counts.stats.recommended, counts.figures.active.recommended]
  expect(new Set([...figures, total, list.total]).size).toBe(1)
  return { ids: [...list.ids].sort(), badge: counts.fit.recommended, total: list.total }
}

describe('Recommended through the list route', () => {
  it('holds the window of matchTarget ads and nothing else when no ad is Saved or Keep', async () => {
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c'], badge: TARGET, total: TARGET })
  })

  it('a Saved ad outside the window is shown on top of it (N + 1) and leaves when unsaved', async () => {
    state({ f: { status: 'saved' } })
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c', 'f'], badge: TARGET + 1, total: TARGET + 1 })
    state({ f: { status: 'new' } })
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c'], badge: TARGET, total: TARGET })
  })

  it('a Keep ad outside the window is shown on top of it (N + 1) and leaves when the Keep is taken off', async () => {
    state({ h: { keep: true } })
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c', 'h'], badge: TARGET + 1, total: TARGET + 1 })
    state({ h: { keep: false } })
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c'], badge: TARGET, total: TARGET })
  })

  it('a Saved ad inside the window takes no place: the window refills with the next ad', async () => {
    state({ a: { status: 'saved' } })
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c', 'd'], badge: TARGET + 1, total: TARGET + 1 })
  })

  it('an Applied ad leaves Recommended (it is in History) and the window refills', async () => {
    applications([{ id: 'app-0000000000000001', jobId: 'a' }])
    expect(await recommended()).toEqual({ ids: ['b', 'c', 'd'], badge: TARGET, total: TARGET })
  })
})

// A voided application protects nothing (owner decision 2026-12-11): only Saved and Keep stand outside the window; an Applied ad (a non-voided application) is in History only.
// Written over the real route's own store file, with the real fold deciding what is voided.
function applications(apps) {
  writeApplications(root, {
    version: 1,
    requests: {},
    applications: Object.fromEntries(apps.map(({ id, jobId, voided }) => [id, {
      id, schemaVersion: 1, createdAt: iso(DAY), posting: { jobId, title: `Product Manager ${jobId}`, company: `Co ${jobId}`, capturedAt: iso(DAY) },
      attempt: { channel: 'company_site', channelDetail: '', applicationUrl: '', appliedDate: '2026-11-18', cv: null },
      events: voided ? [{ id: `${id}-v`, seq: 1, type: 'application_voided', date: '2026-11-19', data: {} }] : [],
    }])),
  })
}

describe('a voided application in Recommended', () => {
  it('does not put an ad outside the window, nor take it out of the window', async () => {
    applications([{ id: 'app1', jobId: 'f', voided: true }, { id: 'app2', jobId: 'b', voided: true }])
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c'], badge: TARGET, total: TARGET })
  })

  it('an application that is not voided still sends the ad to History, while a voided one beside it does not', async () => {
    applications([{ id: 'app1', jobId: 'a', voided: false }, { id: 'app2', jobId: 'f', voided: true }])
    expect(await recommended()).toEqual({ ids: ['b', 'c', 'd'], badge: TARGET, total: TARGET })
  })

  it('a voided application plus Saved: the ad is outside the window because of Saved alone', async () => {
    applications([{ id: 'app1', jobId: 'f', voided: true }])
    state({ f: { status: 'saved' } })
    expect(await recommended()).toEqual({ ids: ['a', 'b', 'c', 'f'], badge: TARGET + 1, total: TARGET + 1 })
  })

  it('leaves the voided record untouched and the ad in History', async () => {
    applications([{ id: 'app1', jobId: 'f', voided: true }])
    const before = applicationsBytes(root)
    await recommended()
    expect(applicationsBytes(root)).toEqual(before)
    const history = await ask({ mode: 'all', ids: '1', filters: '{}' })
    expect(history.ids).toContain('f')
  })
})
