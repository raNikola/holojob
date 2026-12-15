// The in-app notice for problem scheduled runs: counts only Failed, Partial and Skipped scheduled runs since the owner last opened Activity; the marker is runtime state on the server.
// Temp folders only (the paths come from the environment overrides); the real data folder is never touched.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleSchedulesRequest } from '../../scripts/schedules-handler.js'
import { noticeCounts } from '../../scripts/schedule-start.js'
import { readNoticeSeen, readState, reconcileState, readSchedules, saveSchedules, writeNoticeSeen, writeStateEntry } from '../../scripts/schedule-store.js'

let dir
let runs
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-notice-'))
  runs = path.join(dir, 'analytics', 'runs')
  fs.mkdirSync(runs, { recursive: true })
  process.env.HOLOJOB_SCHEDULES_FILE = path.join(dir, 'config', 'schedules.json')
  process.env.HOLOJOB_SCHEDULE_STATE_FILE = path.join(dir, 'analytics', 'schedule-state.json')
  process.env.HOLOJOB_ANALYTICS_DIR = path.join(dir, 'analytics')
})
afterEach(() => {
  delete process.env.HOLOJOB_SCHEDULES_FILE
  delete process.env.HOLOJOB_SCHEDULE_STATE_FILE
  delete process.env.HOLOJOB_ANALYTICS_DIR
  fs.rmSync(dir, { recursive: true, force: true })
})

let n = 0
/** One run record on disk. `at` is when it finished (ISO). */
function run({ trigger = 'scheduled', status, at }) {
  n += 1
  const stamp = at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  fs.writeFileSync(path.join(runs, `${stamp}-r${n}.json`), JSON.stringify({ runId: `r${n}`, trigger, status, startedAt: at, finishedAt: status === 'running' ? null : at, title: 'Secret Role at Acme' }))
}
const T = (hour) => `2026-12-15T${String(hour).padStart(2, '0')}:00:00.000Z`

function call(method, url, deps) {
  const req = Object.assign(Readable.from([]), { method, url, headers: {} })
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, writableEnded: false, setHeader(k, v) { this.headers[k] = v }, end(text) { this.writableEnded = true; resolve({ status: this.statusCode, body: JSON.parse(text) }) } }
    handleSchedulesRequest(req, res, deps).then((handled) => { if (!handled) resolve(null) })
  })
}
let clock = Date.parse(T(12))
const deps = () => ({ now: () => clock })

describe('what the notice counts', () => {
  it('only scheduled runs that ended Failed, Partial or Skipped after the marker; status and count, nothing else', () => {
    run({ status: 'failed', at: T(1) }) // before the marker
    run({ status: 'failed', at: T(6) })
    run({ status: 'interrupted', at: T(7) }) // counted as failed
    run({ status: 'partial', at: T(8) })
    run({ status: 'skipped', at: T(9) })
    run({ status: 'ok', at: T(10) })
    run({ status: 'waiting', at: T(10) })
    run({ status: 'cancelled', at: T(10) })
    run({ status: 'running', at: T(11) })
    run({ trigger: 'manual', status: 'failed', at: T(11) }) // a manual run is not this notice's business
    expect(noticeCounts(Date.parse(T(5)), runs)).toEqual({ count: 4, failed: 2, partial: 1, skipped: 1 })
    expect(noticeCounts(Date.parse(T(8)), runs)).toEqual({ count: 1, failed: 0, partial: 0, skipped: 1 }) // strictly after
    expect(noticeCounts(Date.parse(T(12)), runs)).toEqual({ count: 0, failed: 0, partial: 0, skipped: 0 })
    expect(Object.keys(noticeCounts(0, runs)).sort()).toEqual(['count', 'failed', 'partial', 'skipped'])
  })
  it('an empty or missing runs folder is zero', () => {
    expect(noticeCounts(0, path.join(dir, 'nowhere')).count).toBe(0)
  })
})

describe('GET and POST /api/schedules/notice', () => {
  it('the first look starts from now (no old run is announced), then counts new problems, and opening Activity clears it', async () => {
    run({ status: 'failed', at: T(3) }) // happened before anybody looked
    expect((await call('GET', '/api/schedules/notice', deps())).body).toEqual({ ok: true, count: 0, failed: 0, partial: 0, skipped: 0 })
    expect(readNoticeSeen()).toBe(T(12))
    run({ status: 'partial', at: T(13) })
    run({ status: 'skipped', at: T(14) })
    clock = Date.parse(T(15))
    expect((await call('GET', '/api/schedules/notice', deps())).body).toMatchObject({ count: 2, partial: 1, skipped: 1 })
    expect((await call('POST', '/api/schedules/notice/seen', deps())).body).toEqual({ ok: true })
    expect(readNoticeSeen()).toBe(T(15))
    expect((await call('GET', '/api/schedules/notice', deps())).body.count).toBe(0)
    run({ status: 'failed', at: T(16) })
    clock = Date.parse(T(17))
    expect((await call('GET', '/api/schedules/notice', deps())).body).toMatchObject({ count: 1, failed: 1 }) // only what came after the look
  })
  it('the marker is the same for every device because it is on the server; a second reader sees the first one\'s look', async () => {
    writeNoticeSeen(T(2))
    run({ status: 'failed', at: T(3) })
    expect((await call('GET', '/api/schedules/notice', deps())).body.count).toBe(1) // device A
    await call('POST', '/api/schedules/notice/seen', deps()) // device A opens Activity
    expect((await call('GET', '/api/schedules/notice', deps())).body.count).toBe(0) // device B asks afterwards
  })
  it('answers only the right methods', async () => {
    expect((await call('POST', '/api/schedules/notice', deps())).status).toBe(405)
    expect((await call('GET', '/api/schedules/notice/seen', deps())).status).toBe(405)
    expect(await call('GET', '/api/schedules/other', deps())).toBeNull()
  })
})

describe('where the marker lives', () => {
  it('in the runtime state, never in the configuration; a Save, a claim and a delete leave it alone', async () => {
    const saved = saveSchedules([{ name: '', enabled: true, startDate: '2026-12-16', time: '07:00', zone: 'Europe/Belgrade', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true }])
    expect(saved.ok).toBe(true)
    writeNoticeSeen(T(2))
    expect(JSON.stringify(readSchedules())).not.toMatch(/seenAt|notice/)
    expect(fs.readFileSync(process.env.HOLOJOB_SCHEDULES_FILE, 'utf-8')).not.toMatch(/seenAt|notice/)
    expect(JSON.parse(fs.readFileSync(process.env.HOLOJOB_SCHEDULE_STATE_FILE, 'utf-8')).notice).toEqual({ seenAt: T(2) })
    const id = saved.schedules[0].id
    writeStateEntry(id, { seriesKey: 'k', evaluated: 1, lastAt: T(1), last: null })
    expect(readNoticeSeen()).toBe(T(2))
    reconcileState([]) // the schedule is deleted
    expect(readState().schedules).toEqual({})
    expect(readNoticeSeen()).toBe(T(2))
    writeStateEntry(id, null)
    expect(readNoticeSeen()).toBe(T(2))
    expect(fs.statSync(process.env.HOLOJOB_SCHEDULE_STATE_FILE).mode & 0o777).toBe(0o600)
  })
})
