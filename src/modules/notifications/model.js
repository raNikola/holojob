/**
 * Notifications (docs/redesign/SCHEDULE_NOTIFICATIONS_PLAN.md, package 2): the shape of a notification and the words of a message. Pure: used by the server
 * (store, engine) and by the Settings screen.
 *
 * A message is built from numbers and the fixed words below, plus the notification's own name. No ad title, company, application, note or contact can reach it:
 * nothing else is read from what it is given.
 */

import { validateSchedule } from '../schedule/recurrence.js'
import { STATUS_LABELS } from '../activity/runView.js'

/** The delivery channels. E-mail and Web Push would be further entries, each with its own transport and comparison set. */
export const CHANNELS = ['telegram']
export const CHANNEL_LABELS = { telegram: 'Telegram' }
export const MAX_NOTIFICATIONS = 20
export const MAX_NAME = 80

export const COUNT_FIELDS = ['newMatches', 'totalMatches', 'waiting']
export const RUN_FIELDS = ['runStatus', 'runDuration', 'runCost'] // only for a notification sent when a run finishes
export const FIELD_LABELS = { newMatches: 'New matches', totalMatches: 'Total matches', waiting: 'Waiting for scoring', runStatus: 'Run status', runDuration: 'Run duration', runCost: 'Run cost' }
export const contentFields = (when) => (when?.type === 'run' ? [...COUNT_FIELDS, ...RUN_FIELDS] : COUNT_FIELDS)

/** The timing fields of a timed notification: a schedule's own, without what only a run schedule has. */
const TIMING_KEYS = ['startDate', 'time', 'zone', 'repeat', 'ends']
/** A timing as the schedule rules read it (recurrence.js validates and computes it; nothing of those rules is repeated here). */
export const asSchedule = (when, { id = '', enabled = true } = {}) => ({ id, enabled, ...Object.fromEntries(TIMING_KEYS.map((k) => [k, when?.[k]])), actions: ['score'], freeOnlyWhenBudgetUsed: false })

export const DEFAULT_FIXED = { runEvents: { enabled: false }, followUpDue: { enabled: false, time: '09:00', zone: 'Europe/Belgrade' } }

/** { <field>: text }. The filter (`query`) is checked by the server's own list parser, not here. */
export function notificationErrors(n) {
  const errors = {}
  if (!n || typeof n !== 'object') return { notification: 'A notification is required.' }
  const name = typeof n.name === 'string' ? n.name.trim() : ''
  if (!name || name.length > MAX_NAME || /\p{Cc}/u.test(name)) errors.name = `Give it a name of at most ${MAX_NAME} characters.`
  if (typeof n.enabled !== 'boolean') errors.enabled = 'Enabled must be on or off.'
  if (typeof n.onlyNew !== 'boolean') errors.onlyNew = 'Only new matches must be on or off.'
  if (!Array.isArray(n.channels) || n.channels.length === 0 || n.channels.some((c) => !CHANNELS.includes(c))) errors.channels = 'Choose at least one channel.'
  if (n.when?.type === 'schedule') Object.assign(errors, validateSchedule(asSchedule(n.when)).errors)
  else if (n.when?.type !== 'run') errors.when = 'Choose when it is sent.'
  if (!contentFields(n.when).some((field) => n.content?.[field] === true)) errors.content = 'Choose at least one number to send.'
  if (!n.query || typeof n.query !== 'object') errors.query = 'Choose a filter.'
  return errors
}

export function fixedErrors(fixed) {
  const errors = {}
  if (typeof fixed?.runEvents?.enabled !== 'boolean') errors.runEvents = 'Run events must be on or off.'
  const due = fixed?.followUpDue
  if (typeof due?.enabled !== 'boolean' || Object.keys(validateSchedule(asSchedule(followUpWhen(due))).errors).length) errors.followUpDue = 'Choose a time and a time zone for the follow-up message.'
  return errors
}

/** Follow-up due has no time in the plan: once a day at the chosen time. */
export const followUpWhen = (due) => ({ startDate: '2026-01-01', time: due?.time, zone: due?.zone, repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' } })

const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : null)

// ---- reading what is stored or answered: a missing, null or unexpected field never throws ----

const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
const list = (value) => (Array.isArray(value) ? value : [])
const string = (value) => (typeof value === 'string' && value ? value : null)
const instant = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null)
const strings = (value) => list(value).filter((v) => typeof v === 'string')

/** { <channel>: [{ at, kind, id, outcome, reason }] }, newest first. `at` is an ISO 8601 string or null; every other field a string or null. */
export function readDeliveries(raw) {
  return Object.fromEntries(Object.entries(plain(raw)).map(([channel, entries]) => [channel, list(entries)
    .filter((d) => Object.keys(plain(d)).length)
    .map((d) => ({ at: instant(d.at), kind: string(d.kind), id: string(d.id), outcome: string(d.outcome), reason: string(d.reason) }))]))
}

/** The engine's state file, in shape. A part that cannot be read is empty, so the next write repairs the file. */
export function readNotificationState(raw) {
  const state = plain(raw)
  return {
    version: 1,
    since: instant(state.since),
    announced: strings(state.announced),
    timers: Object.fromEntries(Object.entries(plain(state.timers)).filter(([, entry]) => Object.keys(plain(entry)).length)),
    sets: Object.fromEntries(Object.entries(plain(state.sets)).filter(([, set]) => string(set?.filterKey)).map(([key, set]) => [key, { filterKey: set.filterKey, ids: strings(set.ids) }])),
    deliveries: readDeliveries(state.deliveries),
  }
}

/**
 * The answer of GET and PUT /api/notifications as the screen reads it, or null when it holds no configuration: the screen must not offer to save an empty
 * one over what it could not read.
 */
export function readNotificationsAnswer(data) {
  if (!Array.isArray(data?.notifications) || !data.fixed || typeof data.fixed !== 'object') return null
  const { runEvents, followUpDue } = data.fixed
  const fixed = { runEvents: { ...DEFAULT_FIXED.runEvents, ...plain(runEvents) }, followUpDue: { ...DEFAULT_FIXED.followUpDue, ...plain(followUpDue) } }
  const notifications = data.notifications.filter((n) => string(n?.id) && Object.keys(notificationErrors(n)).length === 0)
  return { notifications, fixed, deliveries: readDeliveries(data.deliveries), ready: plain(data.ready) }
}

function durationText(run) {
  const seconds = Math.round((Date.parse(run?.finishedAt ?? '') - Date.parse(run?.startedAt ?? '')) / 1000)
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`
}

/** The run lines of a record: its status word, duration and cost, when the record holds them. */
function runLines(run, wanted) {
  const usd = run?.paid?.spentUsd
  return [
    wanted.runStatus && Object.hasOwn(STATUS_LABELS, run?.status) ? `Run: ${STATUS_LABELS[run.status]}` : null,
    wanted.runDuration && durationText(run) ? `Duration: ${durationText(run)}` : null,
    wanted.runCost && Number.isFinite(usd) && usd >= 0 ? `Cost: $${usd.toFixed(2)}` : null,
  ].filter(Boolean)
}

/** The message of one notification. `counts` is { newMatches, totalMatches, waiting }; a number that is not known is left out. */
export function notificationText(notification, counts, run = null) {
  const wanted = notification.content ?? {}
  const lines = COUNT_FIELDS.filter((field) => wanted[field] && whole(counts?.[field]) !== null).map((field) => `${FIELD_LABELS[field]}: ${counts[field]}`)
  return [`Holojob: ${notification.name}`, ...lines, ...(run ? runLines(run, wanted) : [])].join('\n')
}

export const runEventText = (run) => ['Holojob: pipeline run', ...runLines(run, { runStatus: true, runDuration: true, runCost: true })].join('\n')
export const followUpText = (count) => `Holojob: follow-ups due: ${whole(count) ?? 0}`
export const TEST_TEXT = 'Holojob: test message.'
