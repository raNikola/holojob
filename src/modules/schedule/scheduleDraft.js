/**
 * The Scheduled runs panel's logic, without React: the draft (configuration only), the words of the table and the cost line.
 * The rules of a schedule are src/modules/schedule/recurrence.js, which the server uses too.
 */

import {
  ACTIONS, DEFAULT_ZONE, NTH_LABELS, WEEKDAY_NAMES, effectiveActions, nextOccurrence, occurrencesBetween, overlaps, runKind, runsPerMonth, scheduleTitle, seriesKey, weekdayPosition,
} from './recurrence.js'

export const CONFIG_KEYS = ['id', 'name', 'enabled', 'startDate', 'time', 'zone', 'repeat', 'ends', 'actions', 'freeOnlyWhenBudgetUsed']
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] // Monday first, as the scheduler counts weeks
export const WEEKDAYS = WEEK_ORDER.map((d) => ({ day: d, short: ['S', 'M', 'T', 'W', 'T', 'F', 'S'][d], long: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d] }))
/** Fewer finished runs of a kind than this and the cost line says "estimate not available" instead of a number. */
export const MIN_COST_RUNS = 3

/** The configuration of a schedule, nothing else: a runtime field (last run, next run, count) that rode along on a draft is never saved. */
export function toConfig(s) {
  return Object.fromEntries(CONFIG_KEYS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]))
}

export const todayIn = (zone, now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

/** A new schedule: every day at 07:00 in the default zone, the full pipeline, free steps when the paid budget is used up. */
export function blankSchedule(now = Date.now()) {
  return {
    id: '', name: '', enabled: true, startDate: todayIn(DEFAULT_ZONE, now), time: '07:00', zone: DEFAULT_ZONE,
    repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true,
  }
}

const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay()

/** The repeat selector of the Custom form: 'none' or the unit. A change keeps what still applies and gives a week schedule the weekday of its start date. */
export function withRepeat(s, choice) {
  if (choice === 'none') return { ...s, repeat: { type: 'none' }, ends: { type: 'never' } }
  const every = s.repeat?.type === 'repeat' ? s.repeat.every : 1
  const repeat = { type: 'repeat', every, unit: choice }
  if (choice === 'week') repeat.weekdays = s.repeat?.weekdays?.length ? s.repeat.weekdays : [weekdayOf(s.startDate)]
  if (choice === 'month' && s.repeat?.on) repeat.on = s.repeat.on
  return { ...s, repeat }
}

/** What choosing "Custom..." opens with: repeat every 1 week on the weekday of the start date (Monday when there is no valid start date yet). The end is kept. */
export function customDefault(s) {
  const position = weekdayPosition(s.startDate)
  return { ...s, repeat: { type: 'repeat', every: 1, unit: 'week', weekdays: [position ? position.weekday : 1] } }
}

/** The month rule of the Custom form: 'day' (the start date's day of the month) or 'nth' (the nth or last weekday; defaults to the start date's own). */
export function withMonthRule(s, kind, { nth, weekday } = {}) {
  const { every } = s.repeat
  if (kind === 'day') return { ...s, repeat: { type: 'repeat', every, unit: 'month' } }
  const position = weekdayPosition(s.startDate)
  if (!position) return s
  return { ...s, repeat: { type: 'repeat', every, unit: 'month', on: { type: 'nth', nth: nth ?? (position.nth > 4 ? 'last' : position.nth), weekday: weekday ?? position.weekday } } }
}

// ---- the repeat dropdown (Google Calendar's), over the one recurrence model ----

const WORKDAYS = [1, 2, 3, 4, 5]
const WEEKDAY_SET = (days) => [...(days ?? [])].sort((a, b) => a - b).join(',')

/** The presets offered for a start date: [{ id, label }]. Labels follow the start date. "Monthly on the nth weekday" is not offered for a 5th weekday (only "last");
 *  "Monthly on the last weekday" only when the start date is the last such weekday of its month. */
export function presetOptions(startDate) {
  const p = weekdayPosition(startDate)
  if (!p) return [{ id: 'none', label: 'Does not repeat' }, { id: 'daily', label: 'Daily' }, { id: 'weekdays', label: 'Every weekday (Monday to Friday)' }, { id: 'custom', label: 'Custom...' }] // no date yet: only what needs none
  const name = WEEKDAY_NAMES[p.weekday]
  const options = [
    { id: 'none', label: 'Does not repeat' },
    { id: 'daily', label: 'Daily' },
    { id: 'weekly', label: `Weekly on ${name}` },
    { id: 'monthly-day', label: `Monthly on day ${p.day}` },
  ]
  if (p.nth <= 4) options.push({ id: 'monthly-nth', label: `Monthly on the ${NTH_LABELS[p.nth]} ${name}` })
  if (p.isLast) options.push({ id: 'monthly-last', label: `Monthly on the last ${name}` })
  options.push({ id: 'weekdays', label: 'Every weekday (Monday to Friday)' }, { id: 'custom', label: 'Custom...' })
  return options
}

/** Fills the same fields as Custom does. The end is kept for a repeating preset and cleared for "Does not repeat". */
export function applyPreset(s, id) {
  const p = weekdayPosition(s.startDate)
  if (!p && !['none', 'daily', 'weekdays'].includes(id)) return s
  const repeat = (extra) => ({ type: 'repeat', every: 1, ...extra })
  switch (id) {
    case 'none': return { ...s, repeat: { type: 'none' }, ends: { type: 'never' } }
    case 'daily': return { ...s, repeat: repeat({ unit: 'day' }) }
    case 'weekly': return { ...s, repeat: repeat({ unit: 'week', weekdays: [p.weekday] }) }
    case 'weekdays': return { ...s, repeat: repeat({ unit: 'week', weekdays: WORKDAYS }) }
    case 'monthly-day': return { ...s, repeat: repeat({ unit: 'month' }) }
    case 'monthly-nth': return { ...s, repeat: repeat({ unit: 'month', on: { type: 'nth', nth: p.nth > 4 ? 'last' : p.nth, weekday: p.weekday } }) }
    case 'monthly-last': return { ...s, repeat: repeat({ unit: 'month', on: { type: 'nth', nth: 'last', weekday: p.weekday } }) }
    default: return s
  }
}

/** Which preset a schedule's recurrence is, for the dropdown: 'custom' when none matches. */
export function presetOf(s) {
  const r = s.repeat
  if (!r || r.type === 'none') return 'none'
  const p = weekdayPosition(s.startDate)
  if (r.every !== 1) return 'custom'
  if (r.unit === 'day') return 'daily'
  if (!p) return r.unit === 'week' && WEEKDAY_SET(r.weekdays) === WEEKDAY_SET(WORKDAYS) ? 'weekdays' : 'custom'
  if (r.unit === 'week') {
    if (WEEKDAY_SET(r.weekdays) === WEEKDAY_SET(WORKDAYS)) return 'weekdays'
    return WEEKDAY_SET(r.weekdays) === String(p.weekday) ? 'weekly' : 'custom'
  }
  if (!r.on || r.on.type === 'day') return 'monthly-day'
  if (r.on.weekday !== p.weekday) return 'custom'
  if (r.on.nth === 'last') return p.isLast ? 'monthly-last' : 'custom'
  return r.on.nth === p.nth && p.nth <= 4 ? 'monthly-nth' : 'custom'
}

/** A new start date: a preset follows it (Weekly on the new weekday, Monthly on the new day), a Custom recurrence stays as it is. A preset the new date
 *  cannot offer (nth for a 5th weekday, last for a date that is not the last) becomes its sibling. */
export function withStartDate(s, date, { custom = false } = {}) {
  const before = custom ? 'custom' : presetOf(s)
  const moved = { ...s, startDate: date }
  if (before === 'custom' || !weekdayPosition(date)) return moved // the field is validated; a half-typed date changes nothing else
  const offered = presetOptions(date).map((o) => o.id)
  const wanted = before === 'monthly-nth' && !offered.includes('monthly-nth') ? 'monthly-last' : before === 'monthly-last' && !offered.includes('monthly-last') ? 'monthly-nth' : before
  return applyPreset(moved, offered.includes(wanted) ? wanted : 'daily')
}

export function toggleWeekday(s, day) {
  const days = s.repeat.weekdays ?? []
  const next = days.includes(day) ? days.filter((d) => d !== day) : [...days, day]
  return { ...s, repeat: { ...s.repeat, weekdays: next } }
}

/** Full includes the other three (shown ticked and greyed); the others stand alone. Unticking Full leaves nothing ticked. */
export function toggleAction(s, action) {
  const has = s.actions.includes(action)
  if (action === 'full') return { ...s, actions: has ? [] : ['full'] }
  if (s.actions.includes('full')) return s
  return { ...s, actions: has ? s.actions.filter((a) => a !== action) : ACTIONS.filter((a) => a === action || s.actions.includes(a)) }
}

export const isIncluded = (s, action) => s.actions.includes('full') && action !== 'full'

// ---- words of the table ----

const STATUS_WORDS = { ok: 'Completed', waiting: 'Completed', partial: 'Partial', failed: 'Failed', interrupted: 'Failed', skipped: 'Skipped', cancelled: 'Cancelled', running: 'Running' }

/** { text, tone } for the last occurrence: the run's own status when it has one, else the outcome the scheduler recorded. */
export function lastWords(last) {
  if (!last) return { text: 'Not run yet', tone: 'low' }
  const status = last.outcome === 'skipped' && !last.status ? 'skipped' : last.status
  const text = STATUS_WORDS[status] ?? (last.outcome === 'started' ? 'Started' : last.outcome === 'skipped' ? 'Skipped' : 'Not recorded')
  const tone = text === 'Completed' ? 'high' : text === 'Partial' || text === 'Cancelled' ? 'medium' : text === 'Failed' ? 'warn' : 'low'
  return { text, tone }
}

export function formatInZone(ms, zone) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms)
}

/** "Wed 16 Dec, 07:00": the compact date of the table, in the schedule's own zone. */
export function formatCompact(ms, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map((p) => [p.type, p.value]))
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}`
}

/** The next occurrence of a draft as the scheduler would see it: after now and after the last evaluated one of the same series. */
export function nextFor(s, runtime, now = Date.now()) {
  if (!s.enabled) return null
  const same = runtime && runtime.seriesKey === seriesKey(s)
  const evaluated = same ? runtime.evaluated : 0
  const lastAt = Date.parse(runtime?.lastAt ?? '') || 0
  return nextOccurrence(s, Math.max(now, lastAt), { evaluated })
}

/** The line under the form. */
export function nextRunLine(s, runtime, now = Date.now()) {
  if (!s.enabled) return 'Next run: none while the schedule is paused.'
  const next = nextFor(s, runtime, now)
  if (next) return `Next run: ${formatInZone(next.at, s.zone)} (${s.zone}).`
  if (s.repeat.type === 'none') return 'Next run: none. The start is in the past, so this schedule would never run.'
  return 'Next run: none. The schedule has ended.'
}

/** The same moment for two enabled schedules: [{ at, ids }], a warning at save, never a block. A draft without an id is named new0, new1... */
export function overlapWarnings(list, now = Date.now(), evaluatedById = {}) {
  const named = list.map((s, i) => ({ ...s, id: s.id || `new${i}` }))
  return overlaps(named, now, { evaluatedOf: (s) => evaluatedById[s.id] ?? 0 })
}

// ---- the cost line ----

/**
 * What a schedule is expected to cost in an average month: runs per month x the average paid cost of the last finished runs of the same kind (Full and
 * Pending apart). Expiry and Recalculate cost nothing. With fewer than MIN_COST_RUNS finished runs of the kind there is no number: never an invented one.
 * `costHistory`: { full: { runs, averageUsd }, pending: { runs, averageUsd } }.
 */
export function scheduleCost(s, costHistory, now = Date.now(), evaluated = 0) {
  const kind = runKind(s.actions)
  const perMonth = s.enabled ? runsPerMonth(s, now, { evaluated }) : 0
  if (kind === 'expiry' || kind === 'score') return { available: true, usd: 0, perMonth, kind }
  const history = costHistory?.[kind]
  if (!history || history.runs < MIN_COST_RUNS || !Number.isFinite(history.averageUsd)) return { available: false, usd: null, perMonth, kind, runs: history?.runs ?? 0 }
  return { available: true, usd: perMonth * history.averageUsd, perMonth, kind, averageUsd: history.averageUsd }
}

export function costWords(cost) {
  if (!cost.available) return 'Cost estimate not available (not enough finished runs of this kind yet).'
  if (cost.usd === 0) return 'Estimated cost: free (no paid step).'
  return `Estimated cost: about $${cost.usd.toFixed(2)} a month (${cost.perMonth.toFixed(1)} runs x $${cost.averageUsd.toFixed(2)}, the average of the last runs).`
}

/** The sum over every enabled schedule, and whether it passes the monthly limit. `usd` is what is known; `partial` says some schedule has no estimate. */
export function totalCost(list, costHistory, monthlyLimitUsd, now = Date.now(), evaluatedOf = () => 0) {
  const costs = list.filter((s) => s.enabled).map((s) => scheduleCost(s, costHistory, now, evaluatedOf(s)))
  const usd = costs.reduce((sum, c) => sum + (c.available ? c.usd : 0), 0)
  const partial = costs.some((c) => !c.available)
  const limit = Number.isFinite(monthlyLimitUsd) && monthlyLimitUsd > 0 ? monthlyLimitUsd : null
  return { usd, partial, limit, overLimit: limit !== null && usd > limit, count: costs.length }
}

export { scheduleTitle, effectiveActions, occurrencesBetween }
