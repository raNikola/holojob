// The rules of notifications that would hurt the owner if broken: only counts leave the server, a new match is new until it was delivered, the count equals what
// the Jobs list shows, and a delivery that fails changes nothing but its own line. A fake fetch and a temp data folder; nothing is sent.
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearListIndex, handleJobsListRequest, listMatches } from '../../scripts/job-list.js'
import { createNotifyEngine } from '../../scripts/notify-engine.js'
import { handleNotificationsRequest } from '../../scripts/notifications-handler.js'
import { readConfig, readState, saveConfig } from '../../scripts/notify-store.js'
import { sendTelegram } from '../../scripts/notify-telegram.js'
import { createNotifyService, recentRuns, timedSchedules } from '../../scripts/notify-service.js'
import { DEFAULT_FIXED, notificationText, runEventText } from '../../src/modules/notifications/model.js'
import { cutOver } from './db/cutOver.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const DAY = 86400000
const iso = (ms) => new Date(NOW - ms).toISOString()
const SETTINGS = { minFitScore: 50, matchTarget: 3 }
const ENV = ['HOLOJOB_NOTIFICATIONS_FILE', 'HOLOJOB_NOTIFICATION_STATE_FILE']
let root
let previous

const ad = (id, i, over = {}) => ({
  jobId: id, title: `Secret Title ${id}`, company: `Secret Co ${id}`, location: 'Niš', site: 'linkedin', provider: 'jobspy', jobUrl: `https://x.example/${id}`, description: `Ad text ${id}. `.repeat(20),
  isRemote: id < 'd', matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok', jobopsScore: 90 - i * 5, datePosted: iso(DAY), firstSeen: iso(2 * DAY), ...over,
})
let ads
const routeRow = (row) => ({
  jobId: row.jobId, title: row.title, company: row.company, location: row.location, jobUrl: row.jobUrl, provider: row.provider, site: row.site, isRemote: row.isRemote, datePosted: row.datePosted,
  salary: null, expiresAt: null, firstSeen: row.firstSeen, lastSeen: iso(DAY), closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null,
})
const write = (rel, value) => {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
}
const spawnFn = () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: { filteredFile: 'ok', counts: {} }, rows: ads.map(routeRow) }))); child.emit('close', 0) })
  return child
}
const listOptions = () => ({ root, spawnFn, ensureView: async () => {}, readSettings: async () => ({ ...SETTINGS, activeWindowDays: 14 }), now: () => NOW })

beforeEach(() => {
  clearListIndex()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-notify-'))
  previous = ENV.map((name) => process.env[name])
  process.env.HOLOJOB_NOTIFICATIONS_FILE = path.join(root, 'data/config/notifications.json')
  process.env.HOLOJOB_NOTIFICATION_STATE_FILE = path.join(root, 'data/analytics/notification-state.json')
  ads = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ad(id, i))
  write('data/jobs/scored_jobs.json', { meta: { generatedAt: iso(0) }, jobs: ads })
  cutOver(root, 'scored_jobs')
})
afterEach(() => {
  ENV.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i] })
  fs.rmSync(root, { recursive: true, force: true })
})

/** One GET of the real list route: the ids the Jobs screen would show for these parameters. */
const routeIds = (mode, filters) => new Promise((resolve, reject) => {
  const res = { statusCode: 200, setHeader() {}, end: (text) => resolve(JSON.parse(text)) }
  const url = `/api/jobs/list?${new URLSearchParams({ mode, filters: JSON.stringify(filters), ids: '1' })}`
  handleJobsListRequest({ method: 'GET', url }, res, '/api/jobs/list', { ...listOptions(), readPageSize: async () => 50, readWindowDays: async () => 14 }).then(() => {}, reject)
})

const note = (over = {}) => ({
  name: 'Remote PM', enabled: true, onlyNew: true, channels: ['telegram'], when: { type: 'run' },
  content: { newMatches: true, totalMatches: true, waiting: true }, query: { mode: 'active', filters: { fitView: 'all', remoteOnly: true }, recent: false }, ...over,
})

describe('the count is the Jobs list itself', () => {
  it('answers the ids of the route for the same mode and filters', async () => {
    for (const [mode, filters] of [['active', { fitView: 'all', remoteOnly: true }], ['active', { fitView: 'recommended', salaryMode: 'untouched', searchText: ['title'] }], ['active', { fitView: 'all', location: ['nis'] }], ['all', { searchText: ['ad text c'] }]]) {
      const found = await listMatches({ mode, filters, recent: false }, listOptions())
      const listed = await routeIds(mode, filters)
      expect(found.ids).toEqual(listed.ids)
      expect(found.total).toBe(listed.total)
    }
  })
})

describe('only counts leave', () => {
  it('builds the text from numbers and fixed words, whatever the record and the filter hold', () => {
    const run = { status: 'partial', startedAt: iso(250000), finishedAt: iso(0), paid: { spentUsd: 0.1234 }, issues: [{ title: 'Secret Title', company: 'Secret Co' }], protected: { ads: [{ title: 'Secret Title' }] } }
    const n = note({ content: { newMatches: true, totalMatches: true, waiting: true, runStatus: true, runDuration: true, runCost: true }, query: { mode: 'active', filters: { searchText: ['secret term'], company: ['Secret Co'] } } })
    expect(notificationText(n, { newMatches: 2, totalMatches: 7, waiting: 1, ids: ['a'] }, run)).toBe('Holojob: Remote PM\nNew matches: 2\nTotal matches: 7\nWaiting for scoring: 1\nRun: Partial\nDuration: 4 min 10 s\nCost: $0.12')
    expect(runEventText(run)).toBe('Holojob: pipeline run\nRun: Partial\nDuration: 4 min 10 s\nCost: $0.12')
  })
})

describe('new matches', () => {
  const bodies = []
  let status
  beforeEach(() => { bodies.length = 0; status = 200 })
  const engine = () => createNotifyEngine({
    matches: (query) => listMatches(query, listOptions()), now: () => NOW,
    send: { telegram: (text) => sendTelegram(text, { credential: () => ({ botToken: '1:x', chatId: '2' }), fetchImpl: async (_url, init) => { bodies.push(JSON.parse(init.body).text); return { ok: status === 200, status } } }) },
  })
  const run = (over) => ({ runId: 'r', status: 'ok', startedAt: iso(1000), finishedAt: new Date(NOW + 1000).toISOString(), ...over })

  it('counts an ad as new until it was delivered, says nothing when there is nothing new, and starts over when the filter changes', async () => {
    expect(saveConfig({ notifications: [note()], fixed: DEFAULT_FIXED }).ok).toBe(true)
    const e = engine()
    e.lookAtRuns([]) // the first look: only what finishes from now on
    status = 500
    await e.lookAtRuns([run({ runId: 'r1' })])
    status = 200
    await e.lookAtRuns([run({ runId: 'r2' })])
    await e.lookAtRuns([run({ runId: 'r2' }), run({ runId: 'r3' })])
    expect(bodies.map((t) => t.split('\n')[1])).toEqual(['New matches: 3', 'New matches: 3'])
    expect(readState().deliveries.telegram.map((d) => d.outcome)).toEqual(['nothing_new', 'sent', 'failed'])
    const [saved] = readConfig().notifications
    saveConfig({ notifications: [{ ...saved, query: { mode: 'active', filters: { fitView: 'all' } } }], fixed: DEFAULT_FIXED })
    await e.lookAtRuns([run({ runId: 'r4' })])
    expect(bodies.at(-1)).toContain('New matches: 5')
  })

  it('never announces what finished before the first look, a skipped run only as a run event', async () => {
    saveConfig({ notifications: [note({ onlyNew: false })], fixed: { ...DEFAULT_FIXED, runEvents: { enabled: true } } })
    const e = engine()
    await e.lookAtRuns([run({ runId: 'old', finishedAt: iso(DAY) })])
    await e.lookAtRuns([run({ runId: 'old', finishedAt: iso(DAY) })])
    expect(bodies).toEqual([])
    await e.lookAtRuns([run({ runId: 'skip', status: 'skipped', finishedAt: '2026-11-20T12:00:01+00:00' })])
    expect(bodies.map((t) => t.split('\n')[0])).toEqual(['Holojob: pipeline run'])
  })

  it('a delivery that hangs holds neither the caller of the look nor the run records', async () => {
    saveConfig({ notifications: [note()], fixed: DEFAULT_FIXED })
    const e = createNotifyEngine({ matches: async () => ({ ids: ['a'], total: 1, waiting: 0 }), send: { telegram: () => new Promise(() => {}) }, now: () => NOW })
    e.lookAtRuns([])
    const record = run({ runId: 'r1' })
    const before = JSON.stringify(record)
    expect(e.lookAtRuns([record])).toBeInstanceOf(Promise) // returned at once
    expect(JSON.stringify(record)).toBe(before)
    expect(readState().sets).toEqual({})
  })
})

describe('the run records', () => {
  it('are read as the pipeline writes them: status, duration and cost reach the message', async () => {
    saveConfig({ notifications: [note({ onlyNew: false, content: { totalMatches: true, runStatus: true, runDuration: true, runCost: true } })], fixed: { ...DEFAULT_FIXED, runEvents: { enabled: true } } })
    const bodies = []
    const e = createNotifyEngine({ matches: async () => ({ ids: ['a'], total: 1, waiting: 0 }), send: { telegram: async (text) => { bodies.push(text); return { ok: true } } } })
    await e.lookAtRuns([])
    await new Promise((resolve) => setTimeout(resolve, 5))
    const code = 'from job_discovery import run_log\n' +
      'r = run_log.new_record("0123456789ab", "manual")\n' +
      'run_log.finish(r, exit_ok=True, sources_expected=False)\n' +
      'r["paid"] = {"spentUsd": 0.1234}\n' +
      'run_log.save(r)\n'
    const analytics = path.join(root, 'data/analytics')
    execFileSync('python3', ['-c', code], { env: { ...process.env, PYTHONPATH: path.resolve('python'), PYTHONDONTWRITEBYTECODE: '1', HOLOJOB_ANALYTICS_DIR: analytics } })
    const records = recentRuns(path.join(analytics, 'runs'))
    expect(records).toHaveLength(1)
    await e.lookAtRuns([null, ...records]) // a record file that holds only "null" must not stop the rest
    expect(bodies).toEqual([
      expect.stringMatching(/^Holojob: pipeline run\nRun: OK\nDuration: \d+ s\nCost: \$0\.12$/),
      expect.stringMatching(/^Holojob: Remote PM\nTotal matches: 1\nRun: OK\nDuration: \d+ s\nCost: \$0\.12$/),
    ])
  })
})

describe('the timed ones', () => {
  it('are read by the scheduler\'s clock, and two due at the same minute are both sent', async () => {
    const when = { type: 'schedule', startDate: '2026-11-20', time: '12:15', zone: 'UTC', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' } }
    saveConfig({ notifications: [note({ name: 'one', when }), note({ name: 'two', when })], fixed: DEFAULT_FIXED })
    expect(timedSchedules().map((s) => s.enabled)).toEqual([true, true, false])
    const sent = []
    const { createScheduleRunner } = await import('../../scripts/schedule-runner.js')
    let clock = NOW
    let wake
    const runner = createScheduleRunner({
      now: () => clock, setTimer: (fn) => { wake = fn; return 1 }, clearTimer: () => {}, readSchedules: () => timedSchedules(), readState: () => ({ schedules: {} }), writeStateEntry: () => {},
      startOccurrence: async (s) => { sent.push(s.id); return { outcome: 'started' } }, oneAtATime: false,
    })
    runner.start()
    clock = Date.parse('2026-11-20T12:15:00Z')
    wake()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    expect(sent).toHaveLength(2)
    runner.stop()
    expect(typeof createNotifyService).toBe('function')
  })
})

describe('the routes', () => {
  const call = (method, url, body, deps) => new Promise((resolve) => {
    const req = new EventEmitter()
    Object.assign(req, { method, url, headers: {}, setEncoding() {}, resume() {} })
    const res = { statusCode: 200, setHeader() {}, end(text) { resolve({ status: this.statusCode, body: JSON.parse(text) }) } }
    handleNotificationsRequest(req, res, deps)
    setImmediate(() => { if (body) req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end') })
  })

  it('refuses a filter the list itself would refuse, writes nothing then, and previews two numbers', async () => {
    const service = { reload() {}, engine: {} }
    const bad = await call('PUT', '/api/notifications', { notifications: [note({ query: { mode: 'active', filters: { nonsense: 1 } } })], fixed: DEFAULT_FIXED }, { service })
    expect(bad.status).toBe(400)
    expect(readConfig().notifications).toEqual([])
    const preview = await call('POST', '/api/notifications/preview', { query: note().query }, { service, matches: async () => ({ ids: ['a'], total: 1, waiting: 0 }) })
    expect(preview.body).toEqual({ ok: true, total: 1, waiting: 0 })
  })
})
