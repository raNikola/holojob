// The scheduler's clock: identity, no double run after a restart, no catch-up, skip rules. Fake clock and timers; nothing real sleeps and no file is touched.
import { describe, expect, it } from 'vitest'
import { createScheduleRunner } from '../../scripts/schedule-runner.js'

const sched = (over = {}) => ({
  id: 'a', name: '', enabled: true, startDate: '2026-12-01', time: '07:00', zone: 'UTC', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true, ...over,
})
const iso = (text) => Date.parse(text)
const flush = () => new Promise((resolve) => setImmediate(resolve))

/** A runner over an in-memory store, a clock the test moves and a list of timers it fires itself. `store` outlives a runner, as the disk does. */
function harness({ schedules = [sched()], start = '2026-12-15T00:00:00Z', store = { state: {} }, result = async () => ({ outcome: 'started', runId: 'r' }), writeFails = false, maxSleepMs } = {}) {
  const clock = { t: iso(start) }
  const timers = []
  const started = []
  const writes = []
  const logs = []
  const runner = createScheduleRunner({
    now: () => clock.t,
    setTimer: (fn, ms) => { const h = { at: clock.t + ms, fn, ms, live: true }; timers.push(h); return h },
    clearTimer: (h) => { h.live = false },
    readSchedules: () => schedules,
    readState: () => ({ schedules: structuredClone(store.state) }),
    writeStateEntry: (id, entry) => {
      if (writeFails) throw new Error('disk full')
      writes.push({ id, entry: structuredClone(entry), startedSoFar: started.length })
      if (entry === null) delete store.state[id]
      else store.state[id] = structuredClone(entry)
    },
    startOccurrence: async (s, occurrence) => { started.push({ id: s.id, scheduledAt: occurrence.scheduledAt }); return result(s, occurrence) },
    log: (m) => logs.push(m),
    ...(maxSleepMs ? { maxSleepMs } : {}),
  })
  /** Move the clock forward, firing every timer that falls due on the way, as the process would. */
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
  return { runner, clock, timers, started, writes, logs, store, advance, live: () => timers.filter((h) => h.live) }
}

describe('one run per occurrence', () => {
  it('starts a daily schedule at its time, and claims the occurrence before it starts the run', async () => {
    const h = harness()
    h.runner.start()
    await h.advance(7 * 3600000 + 1000) // 07:00:01 on the 15th
    expect(h.started).toEqual([{ id: 'a', scheduledAt: '2026-12-15T07:00:00.000Z' }])
    expect(h.writes[0].entry.last.outcome).toBe('claimed')
    expect(h.writes[0].startedSoFar).toBe(0)
    expect(h.store.state.a).toMatchObject({ evaluated: 1, lastAt: '2026-12-15T07:00:00.000Z', last: { outcome: 'started', runId: 'r' } })
    await h.advance(24 * 3600000)
    expect(h.started.map((s) => s.scheduledAt)).toEqual(['2026-12-15T07:00:00.000Z', '2026-12-16T07:00:00.000Z'])
  })

  it('never runs an evaluated occurrence again after a restart, even if the clock went back', async () => {
    const first = harness()
    first.runner.start()
    await first.advance(7 * 3600000 + 1000)
    expect(first.started).toHaveLength(1)
    // the server restarts a minute after the run, and again with the clock set back before the occurrence
    for (const when of ['2026-12-15T07:01:00Z', '2026-12-15T06:30:00Z']) {
      const second = harness({ store: first.store, start: when })
      second.runner.start()
      await second.advance(2 * 3600000)
      expect(second.started).toEqual([])
    }
  })

  it('a death between the claim and the start misses the run and does not double it', async () => {
    const store = { state: { a: { seriesKey: JSON.stringify(['2026-12-01', '07:00', 'UTC', 'repeat', 1, 'day', []]), evaluated: 1, lastAt: '2026-12-15T07:00:00.000Z', last: { scheduledAt: '2026-12-15T07:00:00.000Z', outcome: 'claimed', reason: null, runId: null } } } }
    const h = harness({ store, start: '2026-12-15T07:00:30Z' })
    h.runner.start()
    await h.advance(3600000)
    expect(h.started).toEqual([])
    await h.advance(24 * 3600000)
    expect(h.started.map((s) => s.scheduledAt)).toEqual(['2026-12-16T07:00:00.000Z'])
  })

  it('does not run an occurrence it could not record', async () => {
    const h = harness({ writeFails: true })
    h.runner.start()
    await h.advance(8 * 3600000)
    expect(h.started).toEqual([])
    expect(h.logs.join(' ')).toMatch(/could not be recorded, so it was not run/)
  })
})

describe('what happened while the server was down', () => {
  it('is not made up and does not count towards "ends after N"', async () => {
    const s = sched({ ends: { type: 'count', count: 3 } })
    const store = { state: { a: { seriesKey: JSON.stringify([s.startDate, s.time, s.zone, 'repeat', 1, 'day', []]), evaluated: 2, lastAt: '2026-12-10T07:00:00.000Z', last: { scheduledAt: '2026-12-10T07:00:00.000Z', outcome: 'started', reason: null, runId: 'r' } } } }
    const h = harness({ schedules: [s], store, start: '2026-12-15T09:00:00Z' }) // five days down
    h.runner.start()
    await h.advance(23 * 3600000)
    expect(h.started.map((x) => x.scheduledAt)).toEqual(['2026-12-16T07:00:00.000Z']) // the third and last evaluated occurrence
    await h.advance(5 * 24 * 3600000)
    expect(h.started).toHaveLength(1)
    expect(h.live()).toHaveLength(0) // nothing left to wait for
  })

  it('an occurrence the timer wakes up for much too late (the machine slept) is missed, not run and not counted', async () => {
    const h = harness()
    h.runner.start()
    h.clock.t = iso('2026-12-15T09:00:00Z') // jump over 07:00 without any timer firing in between
    h.timers[0].live = false
    h.timers[0].fn()
    await flush()
    expect(h.started).toEqual([])
    expect(h.logs.join(' ')).toMatch(/was not run/)
    expect(h.store.state.a).toBeUndefined()
    await h.advance(24 * 3600000)
    expect(h.started.map((x) => x.scheduledAt)).toEqual(['2026-12-16T07:00:00.000Z'])
  })
})

describe('the timer', () => {
  it('sleeps at most an hour, so a monthly schedule never overflows the timer and a clock change is seen on waking', () => {
    const h = harness({ schedules: [sched({ startDate: '2027-03-31', repeat: { type: 'repeat', every: 1, unit: 'month' } })] })
    h.runner.start()
    expect(h.live()).toHaveLength(1)
    expect(h.live()[0].ms).toBe(3600000)
    expect(h.live()[0].ms).toBeLessThan(2 ** 31 - 1)
  })
  it('wakes early after the clock was set back: nothing starts, the timer is set again', async () => {
    const h = harness()
    h.runner.start()
    h.clock.t = iso('2026-12-14T00:00:00Z')
    h.timers[0].live = false // it fired
    h.timers[0].fn()
    await flush()
    expect(h.started).toEqual([])
    expect(h.live()).toHaveLength(1)
  })
  it('has no timer when nothing is enabled, and one is set again after a save', async () => {
    const list = [sched({ enabled: false })]
    const h = harness({ schedules: list })
    h.runner.start()
    expect(h.live()).toHaveLength(0)
    list[0] = { ...list[0], enabled: true }
    h.runner.reload()
    expect(h.live()).toHaveLength(1)
  })
  it('a schedule that was paused does not catch up on what it missed when it is switched on', async () => {
    const list = [sched({ enabled: false })]
    const h = harness({ schedules: list })
    h.runner.start()
    await h.advance(3 * 24 * 3600000)
    list[0] = { ...list[0], enabled: true }
    h.runner.reload()
    await h.advance(1000)
    expect(h.started).toEqual([])
    await h.advance(24 * 3600000)
    expect(h.started).toHaveLength(1)
  })
})

describe('skips', () => {
  it('two schedules at the same moment: one starts, the other is recorded as skipped, and both count', async () => {
    const h = harness({ schedules: [sched({ id: 'a' }), sched({ id: 'b' })] })
    h.runner.start()
    await h.advance(7 * 3600000 + 1000)
    expect(h.started).toEqual([{ id: 'a', scheduledAt: '2026-12-15T07:00:00.000Z' }])
    expect(h.store.state.a.last.outcome).toBe('started')
    expect(h.store.state.b).toMatchObject({ evaluated: 1, last: { outcome: 'skipped', reason: 'same_time' } })
  })
  it('a skip the starter reports is recorded with its reason, and the next occurrence is still looked at', async () => {
    let busy = true
    const h = harness({ result: async () => (busy ? { outcome: 'skipped', reason: 'manual_active', runId: 'sk' } : { outcome: 'started', runId: 'r2' }) })
    h.runner.start()
    await h.advance(7 * 3600000 + 1000)
    expect(h.store.state.a).toMatchObject({ evaluated: 1, last: { outcome: 'skipped', reason: 'manual_active', runId: 'sk' } })
    busy = false
    await h.advance(24 * 3600000)
    expect(h.store.state.a).toMatchObject({ evaluated: 2, last: { outcome: 'started', runId: 'r2' } })
  })
  it('a starter that throws is a skip with a reason, never a lost occurrence or a retry', async () => {
    const h = harness({ result: async () => { throw new Error('boom') } })
    h.runner.start()
    await h.advance(7 * 3600000 + 1000)
    expect(h.started).toHaveLength(1)
    expect(h.store.state.a.last).toMatchObject({ outcome: 'skipped', reason: 'not_started' })
    await h.advance(3600000)
    expect(h.started).toHaveLength(1)
  })
  it('a scheduled run that the owner cancelled is not started again: the occurrence is already evaluated', async () => {
    const h = harness()
    h.runner.start()
    await h.advance(7 * 3600000 + 1000)
    await h.advance(20 * 3600000) // the run was cancelled meanwhile; nothing in the clock looks at runs
    expect(h.started).toHaveLength(1)
  })
})

describe('a one-time schedule', () => {
  it('runs once and then has nothing left', async () => {
    const h = harness({ schedules: [sched({ startDate: '2026-12-16', repeat: { type: 'none' }, ends: { type: 'never' } })] })
    h.runner.start()
    await h.advance(3 * 24 * 3600000)
    expect(h.started.map((s) => s.scheduledAt)).toEqual(['2026-12-16T07:00:00.000Z'])
    expect(h.live()).toHaveLength(0)
  })
})
