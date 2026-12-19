/**
 * The scheduler's clock (docs/redesign/SCHEDULE_NOTIFICATIONS_PLAN.md): one timer in the server process that sleeps until the next occurrence of any
 * enabled schedule. No polling of the network or the disk; no cron. It owns no I/O: the clock, the timer, the stores and the start of a run are handed in,
 * so the tests drive it with a fake clock and no real timer.
 *
 * Rules (owner brief 2026-12-15):
 *  - An occurrence is claimed (id, time, count; written to disk) BEFORE its run is started. A claimed occurrence is never run again, so a restart cannot
 *    double a run; if the process dies between the claim and the start the run is missed, not doubled.
 *  - The search for the next occurrence starts at the later of "when the scheduler loaded" and the last claimed time: what fell while the server was down is
 *    not made up, and does not count towards "ends after N".
 *  - One sleep is at most `maxSleepMs`; on waking the next occurrence is recomputed from the wall clock. That is the guard for clock changes and resume.
 *    A timer that wakes more than `lateMs` after an occurrence (the machine slept) treats that occurrence as missed.
 *  - Several occurrences at one instant: the first starts, the others are recorded as skipped ("same time"); the order is the order of the schedules.
 */

import { nextOccurrence, seriesKey } from '../src/modules/schedule/recurrence.js'

export const MAX_SLEEP_MS = 60 * 60 * 1000
export const LATE_MS = 15 * 60 * 1000
const MAX_STEPS = 1000

/**
 * @param {object} deps
 * @param {() => number} [deps.now]
 * @param {(fn: Function, ms: number) => unknown} [deps.setTimer]
 * @param {(handle: unknown) => void} [deps.clearTimer]
 * @param {() => object[]} deps.readSchedules
 * @param {() => { schedules: Record<string, object> }} deps.readState
 * @param {(id: string, entry: object | null) => void} deps.writeStateEntry   throws when it cannot write: the occurrence is then not run
 * @param {(schedule: object, occurrence: { scheduledAt: string }) => Promise<{ outcome: 'started' | 'skipped', runId?: string, reason?: string }>} deps.startOccurrence
 * @param {(message: string) => void} [deps.log]
 * @param {boolean} [deps.oneAtATime] false: two occurrences of the same instant are both handed over (messages; runs share one lock, so for them it stays true)
 */
export function createScheduleRunner({
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, readSchedules, readState, writeStateEntry, startOccurrence,
  log = () => {}, maxSleepMs = MAX_SLEEP_MS, lateMs = LATE_MS, oneAtATime = true,
}) {
  let schedules = []
  let timer = null
  let ticking = false
  let stopped = true
  const cursors = new Map() // schedule id -> the instant the search for its next occurrence starts after
  const known = new Map() // schedule id -> the series and the switch the cursor was set for
  const states = new Map() // schedule id -> the persisted entry, kept in memory

  const stateOf = (s) => {
    const entry = states.get(s.id)
    return entry && entry.seriesKey === seriesKey(s) ? entry : null
  }
  const evaluatedOf = (s) => stateOf(s)?.evaluated ?? 0
  const nextFor = (s) => nextOccurrence(s, cursors.get(s.id), { evaluated: evaluatedOf(s) })

  function load() {
    const t = now()
    schedules = readSchedules()
    const persisted = readState().schedules
    states.clear()
    for (const [id, entry] of Object.entries(persisted)) states.set(id, entry)
    const ids = new Set(schedules.map((s) => s.id))
    for (const id of [...cursors.keys()]) if (!ids.has(id)) { cursors.delete(id); known.delete(id) }
    for (const s of schedules) {
      const mark = `${seriesKey(s)}|${s.enabled}`
      const lastAt = Date.parse(stateOf(s)?.lastAt ?? '') || 0
      // A new, changed or just re-enabled schedule looks ahead from now; an unchanged one keeps its cursor, so nothing is looked at twice.
      if (known.get(s.id) !== mark || !cursors.has(s.id)) cursors.set(s.id, Math.max(t, lastAt))
      else cursors.set(s.id, Math.max(cursors.get(s.id), lastAt))
      known.set(s.id, mark)
    }
  }

  function arm() {
    if (timer !== null) clearTimer(timer)
    timer = null
    if (stopped) return
    const t = now()
    let earliest = Infinity
    for (const s of schedules) {
      if (!s.enabled) continue
      const next = nextFor(s)
      if (next && next.at < earliest) earliest = next.at
    }
    if (earliest === Infinity) return
    timer = setTimer(() => { timer = null; tick() }, Math.min(Math.max(earliest - t, 0), maxSleepMs))
  }

  async function evaluate(s, occurrence, startedAt) {
    const scheduledAt = new Date(occurrence.at).toISOString()
    const entry = { seriesKey: seriesKey(s), evaluated: evaluatedOf(s) + 1, lastAt: scheduledAt, last: { scheduledAt, outcome: 'claimed', reason: null, runId: null } }
    try {
      writeStateEntry(s.id, entry) // the claim, before anything starts
    } catch (e) {
      log(`schedule ${s.id}: the occurrence could not be recorded, so it was not run (${e.message})`)
      return
    }
    states.set(s.id, entry)
    let result
    if (oneAtATime && startedAt.has(occurrence.at)) result = { outcome: 'skipped', reason: 'same_time' }
    else {
      try {
        result = await startOccurrence(s, { scheduledAt, at: occurrence.at })
      } catch (e) {
        log(`schedule ${s.id}: the run did not start (${e.message})`)
        result = { outcome: 'skipped', reason: 'not_started' }
      }
    }
    if (result.outcome === 'started') startedAt.add(occurrence.at)
    const done = { ...entry, last: { scheduledAt, outcome: result.outcome, reason: result.reason ?? null, runId: result.runId ?? null } }
    // The owner may have deleted or re-planned the schedule while the run was starting: its runtime state is then gone or belongs to another series, and is not written back.
    if (!schedules.some((x) => x.id === s.id && seriesKey(x) === entry.seriesKey)) return
    try {
      writeStateEntry(s.id, done)
      states.set(s.id, done)
    } catch (e) {
      log(`schedule ${s.id}: the outcome could not be recorded (${e.message})`)
    }
  }

  async function tick() {
    if (ticking || stopped) return
    ticking = true
    try {
      const t = now()
      const due = []
      for (const s of schedules) {
        if (!s.enabled) continue
        for (let step = 0; step < MAX_STEPS; step++) {
          const next = nextFor(s)
          if (!next || next.at > t) break
          cursors.set(s.id, next.at) // strictly after this one from now on, whatever happens to it
          if (t - next.at > lateMs) {
            log(`schedule ${s.id}: ${new Date(next.at).toISOString()} passed while the server was asleep or busy, so it was not run`) // missed: not evaluated, not counted
            continue
          }
          due.push({ s, occurrence: next, order: schedules.indexOf(s) })
          break // one evaluated occurrence per schedule per wake; the timer is re-armed at once for any other that is due
        }
      }
      due.sort((a, b) => a.occurrence.at - b.occurrence.at || a.order - b.order)
      const startedAt = new Set()
      for (const { s, occurrence } of due) await evaluate(s, occurrence, startedAt)
    } finally {
      ticking = false
      arm()
    }
  }

  return {
    /** Load the schedules and start the clock. Occurrences before now are never looked at. */
    start() {
      stopped = false
      load()
      arm()
    },
    /** After a save: re-read the schedules. An unchanged schedule keeps its place; a changed or re-enabled one looks ahead from now. */
    reload() {
      if (stopped) return
      load()
      arm()
    },
    stop() {
      stopped = true
      if (timer !== null) clearTimer(timer)
      timer = null
    },
    /** The next occurrence of a schedule as the scheduler sees it, or null (disabled, ended or one-time and past). For the tests and the status line. */
    nextOf(id) {
      const s = schedules.find((x) => x.id === id)
      return s && s.enabled ? nextFor(s) : null
    },
    /** Run what is due now, as the timer would. The tests call it after moving the fake clock. */
    tick,
  }
}
