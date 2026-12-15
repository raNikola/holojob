// The Scheduled runs routes and their stores, over temp files only (the paths come from the environment overrides; the real data folder is never touched).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeState, handleSchedulesRequest } from '../../scripts/schedules-handler.js'
import { readSchedules, readState, reconcileState, saveSchedules, writeStateEntry } from '../../scripts/schedule-store.js'
import { seriesKey } from '../../src/modules/schedule/recurrence.js'

let dir
const draft = (over = {}) => ({ name: '', enabled: true, startDate: '2026-12-16', time: '07:00', zone: 'Europe/Belgrade', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true, ...over })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-schedules-'))
  process.env.HOLOJOB_SCHEDULES_FILE = path.join(dir, 'config', 'schedules.json')
  process.env.HOLOJOB_SCHEDULE_STATE_FILE = path.join(dir, 'analytics', 'schedule-state.json')
})
afterEach(() => {
  delete process.env.HOLOJOB_SCHEDULES_FILE
  delete process.env.HOLOJOB_SCHEDULE_STATE_FILE
  fs.rmSync(dir, { recursive: true, force: true })
})

function call(method, body, deps) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: '/api/schedules', headers: { 'content-type': 'application/json' } })
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, writableEnded: false, setHeader(k, v) { this.headers[k] = v }, end(text) { this.writableEnded = true; resolve({ status: this.statusCode, body: text ? JSON.parse(text) : null }) } }
    handleSchedulesRequest(req, res, deps).then((handled) => { if (!handled) resolve(null) })
  })
}
const service = () => { const s = { reloads: 0, reload() { s.reloads += 1 } }; return s }
const NOW = Date.parse('2026-12-15T10:00:00Z')

describe('saving', () => {
  it('writes the whole list privately, gives new schedules ids, keeps the shape fixed and tells the clock to re-read', async () => {
    const svc = service()
    const answer = await call('PUT', { schedules: [draft({ name: ' Morning ', junk: 1 }), draft({ time: '19:30', repeat: { type: 'repeat', every: 1, unit: 'week', weekdays: [5, 1] } })] }, { service: svc, now: () => NOW })
    expect(answer.status).toBe(200)
    expect(answer.body.schedules.map((s) => s.name)).toEqual(['Morning', ''])
    expect(answer.body.schedules[1].repeat.weekdays).toEqual([1, 5])
    expect(new Set(answer.body.schedules.map((s) => s.id)).size).toBe(2)
    expect(answer.body.schedules[0]).not.toHaveProperty('junk')
    expect(readSchedules()).toEqual(answer.body.schedules)
    expect(fs.statSync(process.env.HOLOJOB_SCHEDULES_FILE).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(process.env.HOLOJOB_SCHEDULES_FILE)).mode & 0o777).toBe(0o700)
    expect(svc.reloads).toBe(1)
  })
  it('refuses a bad draft with the entry and the fields, writes nothing, and does not touch the clock', async () => {
    const svc = service()
    const answer = await call('PUT', { schedules: [draft(), draft({ time: '07:10', actions: [] })] }, { service: svc })
    expect(answer.status).toBe(422)
    expect(answer.body.errors).toEqual([{ index: 1, errors: { time: expect.any(String), actions: expect.any(String) } }])
    expect(fs.existsSync(process.env.HOLOJOB_SCHEDULES_FILE)).toBe(false)
    expect(svc.reloads).toBe(0)
  })
  it('warns, without refusing, when two schedules fall at the same moment', async () => {
    const answer = await call('PUT', { schedules: [draft({ id: 'one' }), draft({ id: 'two', repeat: { type: 'repeat', every: 2, unit: 'day' } }), draft({ id: 'three', time: '07:15' })] }, { service: service(), now: () => NOW })
    expect(answer.status).toBe(200)
    expect(answer.body.overlaps.length).toBeGreaterThan(0)
    expect(answer.body.overlaps.every((o) => o.ids.includes('one') && o.ids.includes('two') && !o.ids.includes('three'))).toBe(true)
  })
  it('does not list a hand-edited entry that is no longer valid, so it can never run', () => {
    fs.mkdirSync(path.dirname(process.env.HOLOJOB_SCHEDULES_FILE), { recursive: true })
    fs.writeFileSync(process.env.HOLOJOB_SCHEDULES_FILE, JSON.stringify({ schedules: [{ ...draft(), id: 'ok' }, { ...draft({ time: '07:07' }), id: 'bad' }, { ...draft(), id: 'bad id!' }] }))
    expect(readSchedules().map((s) => s.id)).toEqual(['ok'])
  })
  it('only GET and PUT', async () => {
    expect((await call('POST', {})).status).toBe(405)
  })
})

describe('what an edit does to the count of evaluated occurrences', () => {
  it('keeps it when only the name, the end or the actions change, restarts it (but keeps the last evaluated time) when the time or the recurrence changes, and drops a removed schedule', () => {
    const [a, b, c] = saveSchedules([draft({ id: 'a' }), draft({ id: 'b' }), draft({ id: 'c' })]).schedules
    for (const s of [a, b, c]) writeStateEntry(s.id, { seriesKey: seriesKey(s), evaluated: 4, lastAt: '2026-12-15T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'started', reason: null, runId: 'r' } })
    const edited = saveSchedules([{ ...a, name: 'Renamed', ends: { type: 'count', count: 9 }, actions: ['expiry'] }, { ...b, time: '08:00' }]).schedules
    reconcileState(edited)
    expect(Object.keys(readState().schedules).sort()).toEqual(['a', 'b'])
    expect(readState().schedules.a.evaluated).toBe(4)
    expect(readState().schedules.b).toMatchObject({ evaluated: 0, lastAt: '2026-12-15T06:00:00.000Z', seriesKey: seriesKey(edited[1]) })
  })
})

describe('reading', () => {
  it('shows per schedule the count, the next run (none when paused or ended) and the last run with its status', async () => {
    const saved = saveSchedules([draft({ id: 'a' }), draft({ id: 'b', enabled: false }), draft({ id: 'c', startDate: '2026-12-01', repeat: { type: 'none' } })]).schedules
    writeStateEntry('a', { seriesKey: seriesKey(saved[0]), evaluated: 2, lastAt: '2026-12-15T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'started', reason: null, runId: 'run9' } })
    const answer = await call('GET', undefined, { now: () => NOW, costs: () => ({ full: { runs: 0, averageUsd: null }, pending: { runs: 0, averageUsd: null } }), statusOf: (id) => (id === 'run9' ? { status: 'partial', skipReason: null } : null) })
    expect(answer.status).toBe(200)
    expect(answer.body.state.a).toEqual({ evaluated: 2, seriesKey: seriesKey(saved[0]), lastAt: '2026-12-15T06:00:00.000Z', next: '2026-12-16T06:00:00.000Z', last: { scheduledAt: '2026-12-15T06:00:00.000Z', outcome: 'started', reason: null, runId: 'run9', status: 'partial', skipReason: null } })
    expect(answer.body.state.b.next).toBeNull()
    expect(answer.body.state.c.next).toBeNull() // a one-time schedule whose start is behind
    expect(answer.body.costHistory.full.runs).toBe(0)
  })
  it('the next run is after the last claimed occurrence even when the clock is behind it', () => {
    const s = readSchedules()
    expect(s).toEqual([])
    const [one] = saveSchedules([draft({ id: 'a' })]).schedules
    const state = { schedules: { a: { evaluated: 1, lastAt: '2026-12-20T06:00:00.000Z' } } }
    expect(describeState([one], state, NOW, () => null).a.next).toBe('2026-12-21T06:00:00.000Z')
  })
})
