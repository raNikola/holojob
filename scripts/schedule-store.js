/**
 * Where scheduled runs are kept (docs/redesign/SCHEDULE_NOTIFICATIONS_PLAN.md). Two files, so a Settings save and the scheduler never overwrite each other:
 *
 *   data/config/schedules.json          the definitions; written only by the Settings save (PUT /api/schedules)
 *   data/analytics/schedule-state.json  what the scheduler evaluated; written only by the scheduler
 *
 * Both are private (600, in 700 folders) and written whole and atomically. The paths can be moved with HOLOJOB_SCHEDULES_FILE and
 * HOLOJOB_SCHEDULE_STATE_FILE, which is what the tests do: no test touches the real data folder.
 *
 * State per schedule id: { seriesKey, evaluated, lastAt (the UTC time of the last occurrence the scheduler claimed), last: { scheduledAt, outcome, reason, runId } }.
 * The claim is written BEFORE the run starts; an occurrence whose time is at or before `lastAt` is never run again.
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { seriesKey, validateSchedule } from '../src/modules/schedule/recurrence.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const MAX_SCHEDULES = 20
const VERSION = 1
const ID = /^[0-9A-Za-z_-]{1,40}$/

export const schedulesPath = () => process.env.HOLOJOB_SCHEDULES_FILE || path.join(ROOT, 'data/config/schedules.json')
export const statePath = () => process.env.HOLOJOB_SCHEDULE_STATE_FILE || path.join(process.env.HOLOJOB_ANALYTICS_DIR || path.join(ROOT, 'data/analytics'), 'schedule-state.json')

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
}

/** The saved schedules that are still valid. A hand-edited entry that fails validation is left out, never run. */
export function readSchedules() {
  const raw = readJson(schedulesPath())
  const list = Array.isArray(raw?.schedules) ? raw.schedules : []
  return list.filter((s) => ID.test(String(s?.id ?? '')) && validateSchedule(s).ok).slice(0, MAX_SCHEDULES)
}

/** What a draft keeps: only the known fields, in a fixed shape. */
function clean(s, id) {
  const repeat = s.repeat?.type === 'repeat'
    ? { type: 'repeat', every: s.repeat.every, unit: s.repeat.unit, ...(s.repeat.unit === 'week' ? { weekdays: [...s.repeat.weekdays].sort((a, b) => a - b) } : {}), ...(s.repeat.unit === 'month' && s.repeat.on?.type === 'nth' ? { on: { type: 'nth', nth: s.repeat.on.nth, weekday: s.repeat.on.weekday } } : {}) }
    : { type: 'none' }
  const ends = repeat.type === 'none' ? { type: 'never' } : s.ends.type === 'date' ? { type: 'date', date: s.ends.date } : s.ends.type === 'count' ? { type: 'count', count: s.ends.count } : { type: 'never' }
  return {
    id, name: typeof s.name === 'string' ? s.name.trim() : '', enabled: s.enabled, startDate: s.startDate, time: s.time, zone: s.zone, repeat, ends,
    actions: [...s.actions], freeOnlyWhenBudgetUsed: s.freeOnlyWhenBudgetUsed,
  }
}

/**
 * Save the whole list. { ok: true, schedules } or { ok: false, errors: [{ index, errors }] }. A schedule without a usable id (missing, malformed or a
 * duplicate) gets one. Nothing is written when any entry is invalid.
 */
export function saveSchedules(list) {
  if (!Array.isArray(list) || list.length > MAX_SCHEDULES) return { ok: false, errors: [{ index: -1, errors: { schedules: `At most ${MAX_SCHEDULES} schedules.` } }] }
  const problems = list.map((s, index) => ({ index, errors: validateSchedule(s).errors })).filter((p) => Object.keys(p.errors).length)
  if (problems.length) return { ok: false, errors: problems }
  const seen = new Set()
  const saved = list.map((s) => {
    let id = typeof s.id === 'string' && ID.test(s.id) && !seen.has(s.id) ? s.id : null
    if (!id) id = `s${randomBytes(5).toString('hex')}`
    seen.add(id)
    return clean(s, id)
  })
  writePrivate(schedulesPath(), { version: VERSION, schedules: saved })
  return { ok: true, schedules: saved }
}

// ---- occurrence state ----

export function readState() {
  const raw = readJson(statePath())
  return raw && typeof raw === 'object' && raw.schedules && typeof raw.schedules === 'object' ? raw : { version: VERSION, schedules: {} }
}

/** Replace one schedule's entry (or remove it with null). Written at once: this is the claim that stops a double run. */
export function writeStateEntry(id, entry) {
  const state = readState()
  const schedules = { ...state.schedules }
  if (entry === null) delete schedules[id]
  else schedules[id] = entry
  writePrivate(statePath(), { ...state, version: VERSION, schedules })
}

// ---- the in-app notice's "seen" marker ----
// One time stamp in the runtime state, never in the configuration and never in the browser: the same on every device. The notice counts problem runs finished after it.

/** When the owner last looked at Activity (ISO), or null when it was never set. */
export function readNoticeSeen() {
  const at = readState().notice?.seenAt
  return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null
}

export function writeNoticeSeen(iso) {
  const state = readState()
  writePrivate(statePath(), { ...state, version: VERSION, notice: { seenAt: iso } })
}

/**
 * After a save: a schedule that was removed loses its runtime state. One whose series changed (start, time, zone or repeat rule) starts counting again
 * (`evaluated` 0) but keeps the last evaluated time, so an occurrence that was already evaluated is never run again whatever the new rule says.
 * A name, an end or an action change keeps everything. The browser's copy never reaches this state: a save carries configuration only.
 */
export function reconcileState(schedules) {
  const state = readState()
  const keep = {}
  let changed = false
  for (const s of schedules) {
    const old = state.schedules[s.id]
    if (!old) continue
    if (old.seriesKey === seriesKey(s)) keep[s.id] = old
    else {
      keep[s.id] = { ...old, seriesKey: seriesKey(s), evaluated: 0 }
      changed = true
    }
  }
  if (Object.keys(state.schedules).some((id) => !keep[id])) changed = true // a removed schedule
  if (changed) writePrivate(statePath(), { ...state, version: VERSION, schedules: keep })
}
