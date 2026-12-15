/**
 * Recurrence and time zones for scheduled runs (docs/redesign/SCHEDULE_NOTIFICATIONS_PLAN.md). Pure: no React, no storage, no clock of its own
 * (every function takes the instant it needs), no dependency (time zones through Intl). The Scheduler uses it today; Notifications will reuse it.
 *
 * A schedule:
 *   { id, name, enabled, startDate: 'YYYY-MM-DD', time: 'HH:MM' (15-minute steps), zone: IANA name,
 *     repeat: { type: 'none' } | { type: 'repeat', every: N, unit: 'day' | 'week' | 'month', weekdays: [0..6] (week only; 0 = Sunday) },
 *     ends: { type: 'never' } | { type: 'date', date: 'YYYY-MM-DD' (inclusive) } | { type: 'count', count: N },
 *     actions: ['full' | 'pending' | 'expiry' | 'score'], freeOnlyWhenBudgetUsed: boolean }
 *
 * Rules (owner brief 2026-12-15): the local time is kept in the chosen zone; a local time that does not exist (a clock change) is the moment
 * the clock jumps; a time that occurs twice is the first one; a month without the start date's day is skipped; weeks start on Monday.
 * "Ends after N occurrences" is NOT decided here: it counts the occurrences the app evaluated, which only the caller knows (`evaluated`).
 */

export const DEFAULT_ZONE = 'Europe/Belgrade'
export const ACTIONS = ['full', 'pending', 'expiry', 'score']
export const ACTION_LABELS = { full: 'Run full pipeline', pending: 'Process pending jobs', expiry: 'Check expired ads', score: 'Recalculate scores' }
export const UNITS = ['day', 'week', 'month']
export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const MAX_EVERY = 99
export const MAX_COUNT = 999
export const MAX_NAME = 80
export const NTH_VALUES = [1, 2, 3, 4, 'last']
export const NTH_LABELS = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', last: 'last' }
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_MS = 86400000
const MAX_CANDIDATES = 2000 // a guard against a loop, never reached by a valid schedule

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

// ---- civil dates as day numbers (days since 1970-01-01, no zone) ----

function parseDate(text) {
  const m = DATE_RE.exec(String(text ?? ''))
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const day = Date.UTC(y, mo - 1, d) / DAY_MS
  const back = new Date(day * DAY_MS)
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? { y, mo, d, day } : null
}

function dayToParts(day) {
  const dt = new Date(day * DAY_MS)
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() }
}

export function dayToDate(day) {
  const { y, mo, d } = dayToParts(day)
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

const dayOfWeek = (day) => new Date(day * DAY_MS).getUTCDay()
const daysInMonth = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate()
const floorDiv = (a, b) => Math.floor(a / b)

/** The day of month of the nth (1 to 4) or last weekday `weekday` (0 = Sunday) in a month, as a number. */
export function nthWeekdayOfMonth(y, mo, weekday, nth) {
  const dim = daysInMonth(y, mo)
  if (nth === 'last') {
    const lastWeekday = new Date(Date.UTC(y, mo - 1, dim)).getUTCDay()
    return dim - ((lastWeekday - weekday + 7) % 7)
  }
  const first = 1 + ((weekday - new Date(Date.UTC(y, mo - 1, 1)).getUTCDay() + 7) % 7)
  return first + 7 * (nth - 1)
}

/** Where a date falls in its month by weekday: { weekday, nth (1 to 5), isLast, day }, or null for a text that is no date. A 5th weekday is always also the last. */
export function weekdayPosition(date) {
  const d = parseDate(date)
  if (!d) return null
  const weekday = new Date(Date.UTC(d.y, d.mo - 1, d.d)).getUTCDay()
  return { weekday, nth: Math.ceil(d.d / 7), isLast: d.d + 7 > daysInMonth(d.y, d.mo), day: d.d }
}

// ---- time zones ----

const formatters = new Map()
function formatterFor(zone) {
  let f = formatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    formatters.set(zone, f)
  }
  return f
}

export function isValidZone(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return false
  try {
    formatterFor(zone)
    return true
  } catch {
    return false
  }
}

/** The zone's offset from UTC in ms at an instant (local wall time minus UTC). */
export function offsetAt(zone, utcMs) {
  const parts = Object.fromEntries(formatterFor(zone).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]))
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
  return asUtc - Math.floor(utcMs / 1000) * 1000
}

/** The local date and time ('YYYY-MM-DD', 'HH:MM') a zone shows at an instant. */
export function localParts(zone, utcMs) {
  const shifted = new Date(utcMs + offsetAt(zone, utcMs))
  const date = dayToDate(Math.floor(shifted.getTime() / DAY_MS))
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return { date, time: `${hh}:${mm}` }
}

/**
 * The instant of a local date and time in a zone. Two moments: the first one (a clock change back repeats a time). None: the moment the
 * clock jumps (a clock change forward skips a time), found by bisection to the minute.
 */
export function localToInstant(date, time, zone) {
  const d = parseDate(date)
  const t = TIME_RE.exec(String(time))
  if (!d || !t) throw new Error('bad local time')
  const local = Date.UTC(d.y, d.mo - 1, d.d, Number(t[1]), Number(t[2]))
  const before = offsetAt(zone, local - DAY_MS)
  const after = offsetAt(zone, local + DAY_MS)
  const valid = [...new Set([before, after])].map((off) => local - off).filter((utc) => offsetAt(zone, utc) === local - utc)
  if (valid.length) return Math.min(...valid)
  // A gap: `lo` shows a wall time before the jump, `hi` one after it. Find the first minute that already has the new offset.
  let lo = local - after
  let hi = local - before
  if (lo > hi) [lo, hi] = [hi, lo]
  const newOffset = offsetAt(zone, hi)
  while (hi - lo > 60000) {
    const mid = lo + 60000 * Math.max(1, Math.floor((hi - lo) / 120000))
    if (offsetAt(zone, mid) === newOffset) hi = mid
    else lo = mid
  }
  return hi
}

// ---- validation ----

/** { ok, errors: { field: message } } for a schedule draft. The form and the server use this one function. */
export function validateSchedule(s) {
  const errors = {}
  if (!s || typeof s !== 'object') return { ok: false, errors: { schedule: 'A schedule is required.' } }
  if (s.name !== undefined && s.name !== null && (typeof s.name !== 'string' || s.name.length > MAX_NAME)) errors.name = `The name is at most ${MAX_NAME} characters.`
  if (typeof s.enabled !== 'boolean') errors.enabled = 'Enabled must be on or off.'
  if (!parseDate(s.startDate)) errors.startDate = 'Choose a start date.'
  const t = TIME_RE.exec(String(s.time ?? ''))
  if (!t) errors.time = 'Choose a time.'
  else if (Number(t[2]) % 15 !== 0) errors.time = 'The time is in 15-minute steps.'
  if (!isValidZone(s.zone)) errors.zone = 'Choose a time zone.'
  const r = s.repeat
  if (!r || (r.type !== 'none' && r.type !== 'repeat')) errors.repeat = 'Choose how the schedule repeats.'
  else if (r.type === 'repeat') {
    if (!Number.isInteger(r.every) || r.every < 1 || r.every > MAX_EVERY) errors.every = `Repeat every 1 to ${MAX_EVERY}.`
    if (!UNITS.includes(r.unit)) errors.unit = 'Choose day, week or month.'
    if (r.on !== undefined && r.unit !== 'month') errors.on = 'The monthly rule belongs to a monthly repeat.'
    else if (r.on !== undefined && !(r.on?.type === 'day' || (r.on?.type === 'nth' && NTH_VALUES.includes(r.on.nth) && Number.isInteger(r.on.weekday) && r.on.weekday >= 0 && r.on.weekday <= 6))) errors.on = 'Choose the day of the month or a weekday of the month.'
    if (r.unit === 'week') {
      const days = r.weekdays
      if (!Array.isArray(days) || days.length === 0 || days.some((x) => !Number.isInteger(x) || x < 0 || x > 6) || new Set(days).size !== days.length) errors.weekdays = 'Choose at least one weekday.'
    }
  }
  const e = s.ends
  if (r?.type === 'repeat') {
    if (!e || !['never', 'date', 'count'].includes(e.type)) errors.ends = 'Choose when the schedule ends.'
    else if (e.type === 'date' && !parseDate(e.date)) errors.ends = 'Choose an end date.'
    else if (e.type === 'date' && parseDate(s.startDate) && parseDate(e.date).day < parseDate(s.startDate).day) errors.ends = 'The end date is before the start date.'
    else if (e.type === 'count' && (!Number.isInteger(e.count) || e.count < 1 || e.count > MAX_COUNT)) errors.ends = `Ends after 1 to ${MAX_COUNT} occurrences.`
  }
  if (!Array.isArray(s.actions) || s.actions.length === 0 || s.actions.some((a) => !ACTIONS.includes(a)) || new Set(s.actions).size !== s.actions.length) errors.actions = 'Choose at least one action.'
  if (typeof s.freeOnlyWhenBudgetUsed !== 'boolean') errors.freeOnlyWhenBudgetUsed = 'The free-steps option must be on or off.'
  return { ok: Object.keys(errors).length === 0, errors }
}

/** The actions a schedule really does: Full includes the other three. */
export function effectiveActions(actions) {
  const set = new Set(actions ?? [])
  return set.has('full') ? [...ACTIONS] : ACTIONS.filter((a) => set.has(a))
}

/**
 * The one run a set of actions starts. Never two: a second start would meet the first one's lock.
 * full -> the full pipeline; pending (alone, or with expiry / recalculate) -> Process pending, which runs the expiry check first and ends in scoring;
 * expiry (alone, or with recalculate) -> Check expired ads, which ends in the free scoring; recalculate alone -> local scoring.
 */
export function runKind(actions) {
  const set = new Set(actions ?? [])
  if (set.has('full')) return 'full'
  if (set.has('pending')) return 'pending'
  if (set.has('expiry')) return 'expiry'
  if (set.has('score')) return 'score'
  return null
}

/** Changing any of these starts a new series: the count of evaluated occurrences starts again. */
export function seriesKey(s) {
  const key = [s.startDate, s.time, s.zone, s.repeat?.type, s.repeat?.every ?? null, s.repeat?.unit ?? null, [...(s.repeat?.weekdays ?? [])].sort()]
  if (s.repeat?.on?.type === 'nth') key.push([s.repeat.on.nth, s.repeat.on.weekday]) // only the new monthly rule adds a part: a schedule saved before it keeps its key and its count
  return JSON.stringify(key)
}

// ---- occurrences ----

/** Local days (ascending, each at or after the start day) of a schedule, beginning near `fromDay`. A generator: the caller stops it. */
function* localDays(s, fromDay) {
  const start = parseDate(s.startDate)
  if (s.repeat.type === 'none') {
    yield start.day
    return
  }
  const { every, unit } = s.repeat
  if (unit === 'day') {
    for (let k = Math.max(0, floorDiv(fromDay - start.day, every) - 1); ; k++) yield start.day + k * every
  } else if (unit === 'week') {
    const anchor = start.day - ((dayOfWeek(start.day) + 6) % 7) // the Monday of the start week
    const offsets = [...s.repeat.weekdays].map((w) => (w + 6) % 7).sort((a, b) => a - b)
    for (let w = Math.max(0, floorDiv(fromDay - anchor, 7) - every); ; w++) {
      if (w % every !== 0) continue
      for (const o of offsets) {
        const day = anchor + w * 7 + o
        if (day >= start.day) yield day
      }
    }
  } else {
    const startIndex = start.y * 12 + (start.mo - 1)
    const from = dayToParts(Math.max(fromDay, start.day))
    for (let k = Math.max(0, floorDiv(from.y * 12 + (from.mo - 1) - startIndex, every) - 1); ; k++) {
      const index = startIndex + k * every
      const y = floorDiv(index, 12)
      const mo = (index % 12) + 1
      if (s.repeat.on?.type === 'nth') {
        const d = nthWeekdayOfMonth(y, mo, s.repeat.on.weekday, s.repeat.on.nth)
        const day = Date.UTC(y, mo - 1, d) / DAY_MS
        if (day >= start.day) yield day // in the start month the rule's day may be before the start date
      } else if (start.d <= daysInMonth(y, mo)) yield Date.UTC(y, mo - 1, start.d) / DAY_MS // a month without the day is skipped
    }
  }
}

/**
 * The first occurrence strictly after `afterMs`: { at (UTC ms), date, time } or null when the schedule has no more.
 * `evaluated` is how many occurrences the app has evaluated so far (for "ends after N"). A disabled schedule still has occurrences:
 * whether to look at them is the caller's decision.
 */
export function nextOccurrence(s, afterMs, { evaluated = 0 } = {}) {
  if (s.ends?.type === 'count' && s.repeat?.type === 'repeat' && evaluated >= s.ends.count) return null
  if (s.repeat.type === 'none' && evaluated >= 1) return null
  const endDay = s.ends?.type === 'date' && s.repeat.type === 'repeat' ? parseDate(s.ends.date).day : Infinity
  const fromDay = Math.floor((afterMs + offsetAt(s.zone, afterMs)) / DAY_MS) - 1
  let seen = 0
  for (const day of localDays(s, fromDay)) {
    if (day > endDay || ++seen > MAX_CANDIDATES) return null
    const date = dayToDate(day)
    const at = localToInstant(date, s.time, s.zone)
    if (at > afterMs) return { at, date, time: localParts(s.zone, at).time }
  }
  return null
}

/** Up to `limit` occurrences in (afterMs, untilMs], for warnings and previews. Ignores "ends after N" counts already used up beyond `evaluated`. */
export function occurrencesBetween(s, afterMs, untilMs, { evaluated = 0, limit = 400 } = {}) {
  const out = []
  let cursor = afterMs
  let counted = evaluated
  while (out.length < limit) {
    const next = nextOccurrence(s, cursor, { evaluated: counted })
    if (!next || next.at > untilMs) break
    out.push(next)
    cursor = next.at
    counted += 1
  }
  return out
}

/** Two enabled schedules due at the same moment in the next `days` days: [{ at, ids: [...] }]. Not an error: the second is skipped at run time. */
export function overlaps(schedules, nowMs, { days = 60, evaluatedOf = () => 0 } = {}) {
  const byInstant = new Map()
  for (const s of schedules.filter((x) => x.enabled)) {
    for (const o of occurrencesBetween(s, nowMs, nowMs + days * DAY_MS, { evaluated: evaluatedOf(s), limit: 200 })) {
      byInstant.set(o.at, [...(byInstant.get(o.at) ?? []), s.id])
    }
  }
  return [...byInstant].filter(([, ids]) => ids.length > 1).sort((a, b) => a[0] - b[0]).map(([at, ids]) => ({ at, ids }))
}

/** How many runs a schedule makes in an average month (30.44 days), for the cost line. Null for a one-time schedule that is not upcoming. */
export function runsPerMonth(s, nowMs, { evaluated = 0 } = {}) {
  const monthMs = 30.4375 * DAY_MS
  if (s.repeat.type === 'none') return occurrencesBetween(s, nowMs, nowMs + monthMs, { evaluated }).length
  if (!nextOccurrence(s, nowMs, { evaluated })) return 0
  const { every, unit, weekdays } = s.repeat
  const perUnit = unit === 'day' ? 30.4375 / every : unit === 'week' ? ((weekdays?.length ?? 0) * 30.4375) / (7 * every) : 1 / every
  if (s.ends?.type === 'count') return Math.min(perUnit, Math.max(0, s.ends.count - evaluated))
  return perUnit
}

// ---- words ----

/** The most characters of a recurrence summary shown in a box, the dots included. One constant for the Repeat dropdown and the table. */
export const SUMMARY_MAX = 40
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const longDate = (text) => {
  const d = parseDate(text)
  return d ? `${d.d} ${MONTHS[d.mo - 1]} ${d.y}` : String(text ?? '')
}

/**
 * The one sentence for a recurrence. N = 1 reads "Daily", "Weekly on ...", "Monthly on ..."; N > 1 reads "Every 2 weeks on ...", "Every 3 months on ...".
 * Short form (the default): weekdays abbreviated, Monday first, no time zone ("Weekly on Wed, Fri, Sun at 03:30, 10 times").
 * Full form (`full`): weekday names and the time zone ("... on Wednesday, Friday, Sunday at 03:30 (Europe/Belgrade), 10 times"), for the tooltip.
 * `time: false` leaves out "at HH:MM" (the Repeat dropdown has no time). The same function serves the table and the dropdown.
 */
export function summarizeRecurrence(s, { full = false, time = true } = {}) {
  const at = time ? ` at ${s.time}${full ? ` (${s.zone})` : ''}` : ''
  if (s.repeat.type === 'none') return `Once on ${longDate(s.startDate)}${at}`
  const { every, unit, weekdays } = s.repeat
  const names = (day) => (full ? WEEKDAY_NAMES[day] : WEEKDAY_LABELS[day])
  const days = [...(weekdays ?? [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(names).join(', ')
  let base
  if (unit === 'day') base = every === 1 ? 'Daily' : `Every ${every} days`
  else if (unit === 'week' && every === 1 && days && [...weekdays].sort().join() === '1,2,3,4,5') base = full ? 'Every weekday (Monday to Friday)' : 'Every weekday'
  else if (unit === 'week') base = `${every === 1 ? 'Weekly' : `Every ${every} weeks`} on ${days}`
  else {
    const on = s.repeat.on?.type === 'nth' ? `the ${NTH_LABELS[s.repeat.on.nth]} ${names(s.repeat.on.weekday)}` : `day ${parseDate(s.startDate)?.d ?? ''}`.trim()
    base = `${every === 1 ? 'Monthly' : `Every ${every} months`} on ${on}`
  }
  const end = s.ends?.type === 'date' ? `, until ${longDate(s.ends.date)}` : s.ends?.type === 'count' ? `, ${s.ends.count} ${s.ends.count === 1 ? 'time' : 'times'}` : ''
  return `${base}${at}${end}`
}

/** A summary of up to SUMMARY_MAX characters whole; a longer one cut to its first SUMMARY_MAX - 3 characters plus "..." (exactly SUMMARY_MAX). */
export function clipSummary(text, max = SUMMARY_MAX) {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`
}

/** The name the owner gave, else the actions in words. */
export function scheduleTitle(s) {
  if (s.name && s.name.trim()) return s.name.trim()
  const kind = runKind(s.actions)
  const set = new Set(s.actions)
  const names = kind === 'full' ? [ACTION_LABELS.full] : ACTIONS.filter((a) => set.has(a)).map((a) => ACTION_LABELS[a])
  return names.join(' + ')
}
