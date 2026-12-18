// GET /api/source-analytics (owner brief 2026-12-14): the period is checked, the list's own Recommended window reaches the figures, and the window the route gives is the list's
// window without the Saved and Keep ads. The route runs for real over a temp data dir (the all-ads Python step is a fake child process, as in jobsListRoute.test.js).
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearListIndex, recommendedWindowMembers } from '../../scripts/job-list.js'
import { handleSourceAnalyticsRequest, setAnalyticsRunner, setWindowReader } from '../../scripts/source-analytics-handler.js'
import { seedJobState } from './db/seedState.js'
import { cutOver } from './db/cutOver.js'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const iso = (ms) => new Date(NOW - ms).toISOString()
let root

const scored = ['a', 'b', 'c', 'd'].map((id, i) => ({
  jobId: id, title: `Senior Product Manager ${id}`, company: `Co ${id}`, location: 'Remote', site: 'linkedin', provider: 'jobspy', jobUrl: `https://x.example/${id}`, description: 'ad text '.repeat(20),
  isRemote: true, matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok', datePosted: iso(3600000), firstSeen: iso(3600000),
  llmFacts: { _fingerprint: id }, jobopsScore: 90 - i, jobopsCurrent: true, qualification: 'matched', matchPercent: 92,
}))
const server = scored.map((r) => ({ jobId: r.jobId, title: r.title, company: r.company, location: r.location, jobUrl: r.jobUrl, provider: 'jobspy', site: 'linkedin', isRemote: true, datePosted: r.datePosted,
  salary: null, expiresAt: null, firstSeen: r.firstSeen, lastSeen: iso(1000), closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null }))
const write = (rel, value) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(value)) }
const spawnFn = () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: {}, rows: server }))); child.emit('close', 0) })
  return child
}

beforeEach(() => {
  clearListIndex()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-analytics-'))
  write('data/jobs/scored_jobs.json', { meta: { generatedAt: iso(0) }, jobs: scored })
  cutOver(root, 'scored_jobs')
})
afterEach(() => { setAnalyticsRunner(); setWindowReader(); fs.rmSync(root, { recursive: true, force: true }) })

function get(url) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { resolve({ status: this.statusCode, json: JSON.parse(text) }) } }
    handleSourceAnalyticsRequest({ method: 'GET', url }, res)
  })
}

describe('the source analytics route', () => {
  it('passes the period and the window to the figures, and refuses a period it does not offer', async () => {
    const seen = []
    setAnalyticsRunner(async (options) => { seen.push(options); return { ok: true, sources: [] } })
    setWindowReader(async () => ['a', 'b'])
    expect((await get('/api/source-analytics?days=7')).status).toBe(200)
    expect((await get('/api/source-analytics')).status).toBe(200)
    expect((await get('/api/source-analytics?days=all')).status).toBe(200)
    expect(seen).toEqual([{ days: 7, windowJobIds: ['a', 'b'] }, { days: null, windowJobIds: ['a', 'b'] }, { days: null, windowJobIds: ['a', 'b'] }])
    const bad = await get('/api/source-analytics?days=13')
    expect(bad.status).toBe(400)
    expect(seen).toHaveLength(3)
  })

  it('the window it reports is the list\'s own: a Dismissed ad has left it and the next ad fills it; Saved ads are not in it', async () => {
    const readSettings = async () => ({ minFitScore: 70, matchTarget: 2, activeWindowDays: 14 })
    const options = { root, spawnFn, ensureView: async () => {}, readSettings, now: () => NOW }
    expect(await recommendedWindowMembers(options)).toEqual(['a', 'b'])
    const key = `url:${scored[0].jobUrl}`
    seedJobState(root, { version: 1, updatedAt: iso(0), jobs: { [key]: { jobId: 'a', status: 'rejected', statusAt: iso(0), keep: false } } })
    clearListIndex()
    expect(await recommendedWindowMembers(options)).toEqual(['b', 'c'])
    seedJobState(root, { version: 1, updatedAt: iso(0), jobs: { [`url:${scored[1].jobUrl}`]: { jobId: 'b', status: 'saved', statusAt: iso(0), keep: false } } })
    clearListIndex()
    expect(await recommendedWindowMembers(options)).toEqual(['a', 'c']) // b is Saved: always shown, takes no place
  })

  it('says nothing is known when the list cannot be read, so the column is empty and never zero', async () => {
    expect(await recommendedWindowMembers({ root, spawnFn: () => { throw new Error('no python') }, ensureView: async () => {}, readSettings: async () => ({}), now: () => NOW })).toBeNull()
  })
})
