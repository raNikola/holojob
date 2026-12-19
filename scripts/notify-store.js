/**
 * The files of notifications, configuration apart from runtime state (the scheduler addendum of SCHEDULE_NOTIFICATIONS_PLAN.md):
 *   data/config/notifications.json          what the owner set: the notifications and the two fixed types
 *   data/analytics/notification-state.json  what the engine did: comparison sets per notification and channel, announced runs, timer claims, last deliveries
 * Both private (600 in 700). A comparison set holds ad ids only.
 *
 * The state file: { version: 1, since: ISO|null, announced: [runId], timers: { <id>: {...} }, sets: { <id>:<channel>: { filterKey, ids: [jobId] } },
 * deliveries: { <channel>: [{ at: ISO 8601 string, kind: 'notification'|'run_event'|'follow_up'|'test', id: string|null,
 * outcome: 'sent'|'failed'|'nothing_new', reason: string|null }] } }, newest first. It is read through model.js `readNotificationState`.
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { parseListBody } from './job-list.js'
import { CHANNELS, DEFAULT_FIXED, MAX_NOTIFICATIONS, contentFields, fixedErrors, notificationErrors, readNotificationState } from '../src/modules/notifications/model.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ID = /^[0-9A-Za-z_-]{1,40}$/
const MAX_QUERY_CHARS = 8000

export const configPath = () => process.env.HOLOJOB_NOTIFICATIONS_FILE || path.join(ROOT, 'data/config/notifications.json')
export const statePath = () => process.env.HOLOJOB_NOTIFICATION_STATE_FILE || path.join(process.env.HOLOJOB_ANALYTICS_DIR || path.join(ROOT, 'data/analytics'), 'notification-state.json')

function readJson(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
}

/** The filter of a notification, checked by the list route's own parser: { mode, filters, recent }. Throws with the parser's message. */
export function cleanQuery(query) {
  if (!query || typeof query !== 'object' || JSON.stringify(query).length > MAX_QUERY_CHARS) throw new Error('The filter is missing or too long.')
  const parsed = parseListBody({ mode: query.mode, filters: query.filters, recent: query.recent })
  return { mode: parsed.mode, filters: parsed.filters, recent: parsed.recent }
}

function problemsOf(n) {
  const errors = notificationErrors(n)
  if (!errors.query) {
    try { cleanQuery(n.query) } catch (e) { errors.query = e.message }
  }
  return errors
}

function clean(n, id) {
  const when = n.when.type === 'run'
    ? { type: 'run' }
    : { type: 'schedule', startDate: n.when.startDate, time: n.when.time, zone: n.when.zone, repeat: n.when.repeat, ends: n.when.repeat.type === 'none' ? { type: 'never' } : n.when.ends }
  return {
    id, name: n.name.trim(), enabled: n.enabled, onlyNew: n.onlyNew, channels: CHANNELS.filter((c) => n.channels.includes(c)), when,
    content: Object.fromEntries(contentFields(when).map((field) => [field, n.content[field] === true])), query: cleanQuery(n.query),
  }
}

/** { notifications, fixed }. A hand-edited entry that fails validation is left out, never sent. */
export function readConfig() {
  const raw = readJson(configPath())
  const list = Array.isArray(raw?.notifications) ? raw.notifications : []
  const notifications = list.filter((n) => ID.test(String(n?.id ?? '')) && Object.keys(problemsOf(n)).length === 0).slice(0, MAX_NOTIFICATIONS)
  const fixed = { ...DEFAULT_FIXED, ...(raw?.fixed ?? {}) }
  return { notifications, fixed: Object.keys(fixedErrors(fixed)).length ? DEFAULT_FIXED : fixed }
}

/** Save both parts. { ok: true, notifications, fixed } or { ok: false, errors }. Nothing is written when anything is invalid. */
export function saveConfig({ notifications, fixed } = {}) {
  if (!Array.isArray(notifications) || notifications.length > MAX_NOTIFICATIONS) return { ok: false, errors: [{ index: -1, errors: { notifications: `At most ${MAX_NOTIFICATIONS} notifications.` } }] }
  const errors = notifications.map((n, index) => ({ index, errors: problemsOf(n) })).filter((p) => Object.keys(p.errors).length)
  const fixedProblems = fixedErrors(fixed)
  if (Object.keys(fixedProblems).length) errors.push({ index: -1, errors: fixedProblems })
  if (errors.length) return { ok: false, errors }
  const seen = new Set()
  const saved = notifications.map((n) => {
    let id = typeof n.id === 'string' && ID.test(n.id) && !seen.has(n.id) ? n.id : null
    if (!id) id = `n${randomBytes(5).toString('hex')}`
    seen.add(id)
    return clean(n, id)
  })
  const savedFixed = { runEvents: { enabled: fixed.runEvents.enabled }, followUpDue: { enabled: fixed.followUpDue.enabled, time: fixed.followUpDue.time, zone: fixed.followUpDue.zone } }
  writePrivate(configPath(), { version: 1, notifications: saved, fixed: savedFixed })
  return { ok: true, notifications: saved, fixed: savedFixed }
}

export function readState() {
  return readNotificationState(readJson(statePath()))
}

/** Read, change, write in one synchronous step: the one process has one writer at a time. */
export function updateState(change) {
  const state = readState()
  change(state)
  writePrivate(statePath(), state)
  return state
}
