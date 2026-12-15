// Configuration and runtime state are kept apart (owner addendum 2026-12-15): a Save carries configuration only, the scheduler owns the runtime state, and a
// Save, a stale browser draft, an edit or a delete never loses, reverts or repeats what the scheduler evaluated. Real store files in a temp folder, a fake clock.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createScheduleRunner } from '../../scripts/schedule-runner.js'
import { handleSchedulesRequest } from '../../scripts/schedules-handler.js'
import { readSchedules, readState, reconcileState, saveSchedules, statePath, writeStateEntry } from '../../scripts/schedule-store.js'

let dir
const draft = (over = {}) => ({ id: 'a', name: '', enabled: true, startDate: '2026-12-01', time: '07:00', zone: 'UTC', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true, ...over })
const iso = (text) => Date.parse(text)
const flush = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-state-'))
  process.env.HOLOJOB_SCHEDULES_FILE = path.join(dir, 'config', 'schedules.json')
  process.env.HOLOJOB_SCHEDULE_STATE_FILE = path.join(dir, 'analytics', 'schedule-state.json')
})
afterEach(() => {
  delete process.env.HOLOJOB_SCHEDULES_FILE
  delete process.env.HOLOJOB_SCHEDULE_STATE_FILE
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The real scheduler over the real store files; `startOccurrence` is the test's (it may wait on a gate). */
function rig(start, startOccurrence, maxSleepMs) {
  const clock = { t: iso(start) }
  const timers = []
  const started = []
  const runner = createScheduleRunner({
    now: () => clock.t,
    setTimer: (fn, ms) => { const h = { at: clock.t + ms, fn, live: true }; timers.push(h); return h },
    clearTimer: (h) => { h.live = false },
    readSchedules, readState, writeStateEntry,
    startOccurrence: async (s, o) => { started.push(o.scheduledAt); return startOccurrence(s, o, started.length) },
    ...(maxSleepMs ? { maxSleepMs } : {}),
  })
  async function advance(ms) {
    const target = clock.t + ms
    for (;;) {
      const due = timers.filter((h) => h.live && h.at <= target).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      due.live = false
      clock.t = Math.max(clock.t, due.at)
      due.fn()
      await flush()
    }
    clock.t = target
  }
  return { runner, clock, started, advance }
}
const okRun = async (s, o, n) => ({ outcome: 'started', runId: `run${n}` })
const HOUR = 3600000

/** A Save, as the route does it. */
function save(list) {
  const result = saveSchedules(list)
  reconcileState(result.schedules)
  return result
}

describe('a Save while the scheduler is evaluating', () => {
  it('does not lose or revert the occurrence: it is started once and its outcome is kept', async () => {
    save([draft()])
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const h = rig('2026-12-15T06:00:00Z', async (s, o, n) => { await gate; return { outcome: 'started', runId: `run${n}` } })
    h.runner.start()
    await h.advance(HOUR + 1000) // 07:00:01: the occurrence is claimed and its run is starting
    expect(readState().schedules.a.last.outcome).toBe('claimed')
    save([draft({ name: 'Renamed in the meantime', ends: { type: 'count', count: 9 } })]) // the owner saves a name and an end while the run starts
    h.runner.reload()
    release()
    await flush()
    expect(readState().schedules.a).toMatchObject({ evaluated: 1, lastAt: '2026-12-15T07:00:00.000Z', last: { outcome: 'started', runId: 'run1' } })
    await h.advance(HOUR)
    expect(h.started).toEqual(['2026-12-15T07:00:00.000Z']) // not run again
    expect(readSchedules()[0].name).toBe('Renamed in the meantime')
  })

  it('a schedule deleted while its run is starting leaves no runtime state behind', async () => {
    save([draft()])
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const h = rig('2026-12-15T06:00:00Z', async () => { await gate; return { outcome: 'started', runId: 'run1' } })
    h.runner.start()
    await h.advance(HOUR + 1000)
    save([])
    h.runner.reload()
    release()
    await flush()
    expect(readState().schedules).toEqual({})
    await h.advance(48 * HOUR)
    expect(h.started).toHaveLength(1)
  })
})

describe('what a browser sends never reaches the runtime state', () => {
  function put(body) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'PUT', url: '/api/schedules', headers: { 'content-type': 'application/json' } })
    return new Promise((resolve) => {
      const res = { statusCode: 200, headers: {}, writableEnded: false, setHeader() {}, end(text) { this.writableEnded = true; resolve({ status: this.statusCode, body: JSON.parse(text) }) } }
      handleSchedulesRequest(req, res, { service: { reload() {} }, now: () => iso('2026-12-15T08:00:00Z') })
    })
  }

  it('a stale draft saved after a run, with old runtime fields in it, changes none of them', async () => {
    save([draft()])
    const h = rig('2026-12-15T06:00:00Z', okRun)
    h.runner.start()
    await h.advance(HOUR + 1000)
    const before = fs.readFileSync(statePath(), 'utf-8')
    const stale = { ...draft({ name: 'From a stale tab' }), evaluated: 0, lastAt: '2020-01-01T00:00:00.000Z', last: null, next: '2026-12-15T07:00:00.000Z', seriesKey: 'x', state: { evaluated: 0 } }
    const answer = await put({ schedules: [stale], state: { a: { evaluated: 0, last: null } }, evaluated: 0 })
    expect(answer.status).toBe(200)
    expect(fs.readFileSync(statePath(), 'utf-8')).toBe(before)
    expect(readSchedules()[0]).not.toHaveProperty('evaluated')
    expect(readSchedules()[0]).not.toHaveProperty('last')
    expect(readSchedules()[0].name).toBe('From a stale tab')
  })

  it('the configuration file holds no runtime field and the state file holds no configuration', async () => {
    save([draft()])
    const h = rig('2026-12-15T06:00:00Z', okRun)
    h.runner.start()
    await h.advance(HOUR + 1000)
    expect(Object.keys(readSchedules()[0]).sort()).toEqual(['actions', 'enabled', 'ends', 'freeOnlyWhenBudgetUsed', 'id', 'name', 'repeat', 'startDate', 'time', 'zone'])
    expect(Object.keys(readState().schedules.a).sort()).toEqual(['evaluated', 'last', 'lastAt', 'seriesKey'])
  })
})

describe('an edit after an evaluated occurrence', () => {
  it('recomputes the next run from the new configuration and never repeats an evaluated occurrence', async () => {
    save([draft()])
    const h = rig('2026-12-15T06:00:00Z', okRun)
    h.runner.start()
    await h.advance(HOUR + 30000) // ran at 07:00
    expect(h.started).toEqual(['2026-12-15T07:00:00.000Z'])
    save([draft({ startDate: '2026-12-10' })]) // a new series (the start date changed): the count restarts, the last evaluated time stays
    expect(readState().schedules.a).toMatchObject({ evaluated: 0, lastAt: '2026-12-15T07:00:00.000Z' })
    h.runner.reload()
    await h.advance(HOUR)
    expect(h.started).toEqual(['2026-12-15T07:00:00.000Z']) // 07:00 today is not run again
    save([draft({ time: '15:00' })])
    h.runner.reload()
    await h.advance(34 * HOUR)
    expect(h.started).toEqual(['2026-12-15T07:00:00.000Z', '2026-12-15T15:00:00.000Z', '2026-12-16T15:00:00.000Z'])
  })

  it('an edit that puts the clock before an evaluated occurrence still does not run it again', async () => {
    save([draft()])
    const h = rig('2026-12-15T06:00:00Z', okRun)
    h.runner.start()
    await h.advance(HOUR + 30000)
    h.clock.t = iso('2026-12-15T06:30:00Z') // the clock was set back
    save([draft({ startDate: '2026-12-02' })])
    h.runner.reload()
    await h.advance(2 * HOUR)
    expect(h.started).toEqual(['2026-12-15T07:00:00.000Z'])
  })
})

describe('delete', () => {
  it('removes the runtime state with the schedule, and a schedule saved again under that id starts from nothing', async () => {
    save([draft(), draft({ id: 'b', time: '09:00' })])
    const h = rig('2026-12-15T06:00:00Z', okRun)
    h.runner.start()
    await h.advance(4 * HOUR)
    expect(Object.keys(readState().schedules).sort()).toEqual(['a', 'b'])
    save([draft({ id: 'b', time: '09:00' })])
    expect(Object.keys(readState().schedules)).toEqual(['b'])
  })
})

describe('the runtime state stays small', () => {
  it('holds one fixed-size entry per schedule however many occurrences were evaluated', async () => {
    save([draft(), draft({ id: 'b', time: '07:15', actions: ['score'] })])
    const h = rig('2026-12-15T06:00:00Z', okRun, 12 * HOUR)
    h.runner.start()
    await h.advance(5 * 24 * HOUR)
    const small = fs.statSync(statePath()).size
    const keysSmall = Object.keys(readState().schedules.a).sort()
    await h.advance(400 * 24 * HOUR) // some 400 more simulated occurrences per schedule
    const big = fs.statSync(statePath()).size
    expect(readState().schedules.a.evaluated).toBeGreaterThan(400)
    expect(Object.keys(readState().schedules)).toEqual(['a', 'b'])
    expect(Object.keys(readState().schedules.a).sort()).toEqual(keysSmall)
    expect(Object.keys(readState().schedules.a.last).sort()).toEqual(['outcome', 'reason', 'runId', 'scheduledAt'])
    expect(big - small).toBeLessThan(40) // only the digits of the counters and the run reference grow
  })
})
