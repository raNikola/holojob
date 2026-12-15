import { describe, expect, it } from 'vitest'
import {
  SUMMARY_MAX, clipSummary, effectiveActions, summarizeRecurrence, localParts, localToInstant, nextOccurrence, occurrencesBetween, overlaps, runKind, runsPerMonth, scheduleTitle, seriesKey, validateSchedule,
} from '../../src/modules/schedule/recurrence.js'

const BASE = { id: 's1', name: '', enabled: true, startDate: '2026-12-01', time: '07:00', zone: 'Europe/Belgrade', repeat: { type: 'none' }, ends: { type: 'never' }, actions: ['full'], freeOnlyWhenBudgetUsed: true }
const make = (over) => ({ ...BASE, ...over })
const every = (n, unit, extra = {}) => ({ type: 'repeat', every: n, unit, ...extra })
const utc = (text) => Date.parse(text)
const iso = (ms) => new Date(ms).toISOString()
/** The local 'date time' strings of the next k occurrences after a UTC instant. */
function local(s, afterIso, k, opts) {
  const out = []
  let cursor = utc(afterIso)
  let evaluated = opts?.evaluated ?? 0
  for (let i = 0; i < k; i++) {
    const o = nextOccurrence(s, cursor, { evaluated })
    if (!o) break
    out.push(`${o.date} ${o.time}`)
    cursor = o.at
    evaluated += 1
  }
  return out
}

describe('does not repeat', () => {
  it('has one occurrence, at the start, and none once it is behind or evaluated', () => {
    const s = make({ startDate: '2026-12-20' })
    expect(local(s, '2026-12-15T00:00:00Z', 3)).toEqual(['2026-12-20 07:00'])
    expect(nextOccurrence(s, utc('2026-12-20T06:00:00Z'))).toBeNull() // 07:00 Belgrade is 06:00Z: strictly after
    expect(nextOccurrence(s, utc('2026-12-15T00:00:00Z'), { evaluated: 1 })).toBeNull()
  })
  it('a start already in the past has no next run', () => {
    expect(nextOccurrence(make({ startDate: '2026-12-01' }), utc('2026-12-15T00:00:00Z'))).toBeNull()
  })
})

describe('day', () => {
  it('every day and every 3 days from the start date', () => {
    expect(local(make({ repeat: every(1, 'day') }), '2026-12-15T10:00:00Z', 3)).toEqual(['2026-12-16 07:00', '2026-12-17 07:00', '2026-12-18 07:00'])
    expect(local(make({ repeat: every(3, 'day') }), '2026-12-15T10:00:00Z', 3)).toEqual(['2026-12-16 07:00', '2026-12-19 07:00', '2026-12-22 07:00'])
  })
  it('does not start before the start date', () => {
    expect(local(make({ startDate: '2027-01-10', repeat: every(2, 'day') }), '2026-12-15T10:00:00Z', 2)).toEqual(['2027-01-10 07:00', '2027-01-12 07:00'])
  })
  it('jumps far ahead without walking every day', () => {
    const s = make({ repeat: every(1, 'day') })
    expect(local(s, '2036-06-01T12:00:00Z', 1)).toEqual(['2036-06-02 07:00'])
  })
})

describe('week', () => {
  it('weekdays of the start week and later weeks, Monday-based', () => {
    // 2026-12-01 is a Tuesday. Mon+Wed every week: the Monday before the start is not an occurrence.
    const s = make({ repeat: every(1, 'week', { weekdays: [1, 3] }) })
    expect(local(s, '2026-11-30T00:00:00Z', 4)).toEqual(['2026-12-02 07:00', '2026-12-07 07:00', '2026-12-09 07:00', '2026-12-14 07:00'])
  })
  it('every 2 weeks uses the weeks of the start date', () => {
    const s = make({ repeat: every(2, 'week', { weekdays: [2] }) })
    expect(local(s, '2026-11-30T00:00:00Z', 3)).toEqual(['2026-12-01 07:00', '2026-12-15 07:00', '2026-12-29 07:00'])
  })
  it('Sunday belongs to the end of its Monday-based week', () => {
    const s = make({ startDate: '2026-12-07', repeat: every(2, 'week', { weekdays: [0] }) }) // Monday start, Sunday selected
    expect(local(s, '2026-12-06T00:00:00Z', 2)).toEqual(['2026-12-13 07:00', '2026-12-27 07:00'])
  })
})

describe('month', () => {
  it('uses the day of the start date', () => {
    expect(local(make({ startDate: '2026-12-15', repeat: every(1, 'month') }), '2026-12-16T00:00:00Z', 3)).toEqual(['2027-01-15 07:00', '2027-02-15 07:00', '2027-03-15 07:00'])
  })
  it('skips a month without that day (the 31st)', () => {
    expect(local(make({ startDate: '2026-12-31', repeat: every(1, 'month') }), '2026-12-31T12:00:00Z', 4)).toEqual(['2027-01-31 07:00', '2027-03-31 07:00', '2027-05-31 07:00', '2027-07-31 07:00'])
  })
  it('the 29th of February happens only in leap years', () => {
    expect(local(make({ startDate: '2027-12-29', repeat: every(1, 'month') }), '2028-01-30T00:00:00Z', 2)).toEqual(['2028-02-29 07:00', '2028-03-29 07:00'])
  })
  it('every 2 months counts from the start month', () => {
    expect(local(make({ startDate: '2026-12-10', repeat: every(2, 'month') }), '2026-12-11T00:00:00Z', 3)).toEqual(['2027-02-10 07:00', '2027-04-10 07:00', '2027-06-10 07:00'])
  })
})

describe('ends', () => {
  it('on a date, inclusive, in the schedule zone', () => {
    const s = make({ repeat: every(1, 'day'), ends: { type: 'date', date: '2026-12-18' } })
    expect(local(s, '2026-12-15T10:00:00Z', 10)).toEqual(['2026-12-16 07:00', '2026-12-17 07:00', '2026-12-18 07:00'])
  })
  it('after N occurrences counts the evaluated ones, not the calendar', () => {
    const s = make({ repeat: every(1, 'day'), ends: { type: 'count', count: 3 } })
    expect(local(s, '2026-12-15T10:00:00Z', 10)).toEqual(['2026-12-16 07:00', '2026-12-17 07:00', '2026-12-18 07:00'])
    // two were evaluated before a restart; days of downtime in between do not count
    expect(local(s, '2026-12-25T10:00:00Z', 10, { evaluated: 2 })).toEqual(['2026-12-26 07:00'])
    expect(nextOccurrence(s, utc('2026-12-25T10:00:00Z'), { evaluated: 3 })).toBeNull()
  })
})

describe('time zones and clock changes', () => {
  it('keeps the local time across the change (summer and winter offsets)', () => {
    const s = make({ startDate: '2026-03-27', repeat: every(1, 'day') })
    const winter = nextOccurrence(s, utc('2026-03-27T12:00:00Z'))
    const summer = nextOccurrence(s, utc('2026-03-29T12:00:00Z'))
    expect(iso(winter.at)).toBe('2026-03-28T06:00:00.000Z') // +01:00
    expect(iso(summer.at)).toBe('2026-03-30T05:00:00.000Z') // +02:00
  })
  it('a local time that does not exist runs when the clock jumps', () => {
    // 2026-03-29 02:30 Belgrade does not exist: the clock goes from 02:00 to 03:00 at 01:00Z
    expect(iso(localToInstant('2026-03-29', '02:30', 'Europe/Belgrade'))).toBe('2026-03-29T01:00:00.000Z')
    const s = make({ startDate: '2026-03-28', time: '02:30', repeat: every(1, 'day') })
    const o = nextOccurrence(s, utc('2026-03-28T12:00:00Z'))
    expect(iso(o.at)).toBe('2026-03-29T01:00:00.000Z')
    expect(o.time).toBe('03:00')
  })
  it('a local time that occurs twice runs once, the first time', () => {
    // 2026-10-25 02:30 Belgrade happens at 00:30Z (+02:00) and at 01:30Z (+01:00)
    expect(iso(localToInstant('2026-10-25', '02:30', 'Europe/Belgrade'))).toBe('2026-10-25T00:30:00.000Z')
    const s = make({ startDate: '2026-10-24', time: '02:30', repeat: every(1, 'day') })
    const first = nextOccurrence(s, utc('2026-10-24T12:00:00Z'))
    expect(iso(first.at)).toBe('2026-10-25T00:30:00.000Z')
    const next = nextOccurrence(s, first.at)
    expect(next.date).toBe('2026-10-26') // not the second 02:30 of the 25th
  })
  it('works in a zone with a half-hour offset and a zone without clock changes', () => {
    expect(iso(localToInstant('2026-12-15', '09:00', 'Asia/Kolkata'))).toBe('2026-12-15T03:30:00.000Z')
    expect(iso(localToInstant('2026-07-15', '09:00', 'UTC'))).toBe('2026-07-15T09:00:00.000Z')
    expect(localParts('America/New_York', utc('2026-07-01T16:00:00Z'))).toEqual({ date: '2026-07-01', time: '12:00' })
  })
  it('the date an end or a start names is the date in the schedule zone, not in UTC', () => {
    // 00:15 Belgrade on the 16th is still the 15th in UTC
    const s = make({ startDate: '2026-12-16', time: '00:15' })
    expect(iso(nextOccurrence(s, utc('2026-12-15T00:00:00Z')).at)).toBe('2026-12-15T23:15:00.000Z')
  })
})

describe('actions', () => {
  it('Full includes the other three; the others stand alone', () => {
    expect(effectiveActions(['full'])).toEqual(['full', 'pending', 'expiry', 'score'])
    expect(effectiveActions(['expiry', 'pending'])).toEqual(['pending', 'expiry'])
  })
  it('every combination starts exactly one run', () => {
    expect(runKind(['full'])).toBe('full')
    expect(runKind(['full', 'score'])).toBe('full')
    expect(runKind(['pending', 'expiry'])).toBe('pending')
    expect(runKind(['pending', 'score'])).toBe('pending')
    expect(runKind(['expiry', 'score'])).toBe('expiry')
    expect(runKind(['expiry'])).toBe('expiry')
    expect(runKind(['score'])).toBe('score')
    expect(runKind([])).toBeNull()
  })
})

describe('validation', () => {
  it('accepts a good schedule and names each bad field', () => {
    expect(validateSchedule(make({})).ok).toBe(true)
    const bad = validateSchedule(make({ time: '07:10', zone: 'Mars/Base', startDate: '2026-02-30', actions: [], repeat: every(0, 'year') }))
    expect(Object.keys(bad.errors).sort()).toEqual(['actions', 'every', 'ends', 'startDate', 'time', 'unit', 'zone'].filter((k) => k !== 'ends').sort())
  })
  it('a week schedule needs a weekday; an end date cannot precede the start', () => {
    expect(validateSchedule(make({ repeat: every(1, 'week', { weekdays: [] }) })).errors.weekdays).toBeTruthy()
    expect(validateSchedule(make({ repeat: every(1, 'week', { weekdays: [1] }) })).ok).toBe(true)
    expect(validateSchedule(make({ repeat: every(1, 'day'), ends: { type: 'date', date: '2026-11-01' } })).errors.ends).toBeTruthy()
    expect(validateSchedule(make({ repeat: every(1, 'day'), ends: { type: 'count', count: 0 } })).errors.ends).toBeTruthy()
  })
  it('time steps are quarter hours', () => {
    for (const t of ['00:00', '07:15', '23:45']) expect(validateSchedule(make({ time: t })).ok).toBe(true)
    for (const t of ['07:05', '24:00', '7:00']) expect(validateSchedule(make({ time: t })).errors.time).toBeTruthy()
  })
})

describe('overlap and estimates', () => {
  it('names two schedules due at the same moment, not near ones', () => {
    const a = make({ id: 'a', repeat: every(1, 'day') })
    const b = make({ id: 'b', repeat: every(2, 'day') })
    const c = make({ id: 'c', time: '07:15', repeat: every(1, 'day') })
    const found = overlaps([a, b, c], utc('2026-12-15T00:00:00Z'), { days: 5 })
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((o) => o.ids.includes('a') && o.ids.includes('b') && !o.ids.includes('c'))).toBe(true)
    expect(overlaps([a, { ...b, enabled: false }], utc('2026-12-15T00:00:00Z'), { days: 5 })).toEqual([])
  })
  it('runs per month, from the rule', () => {
    const now = utc('2026-12-15T00:00:00Z')
    expect(runsPerMonth(make({ repeat: every(1, 'day') }), now)).toBeCloseTo(30.4375, 3)
    expect(runsPerMonth(make({ repeat: every(2, 'week', { weekdays: [1, 4] }) }), now)).toBeCloseTo((2 * 30.4375) / 14, 3)
    expect(runsPerMonth(make({ repeat: every(3, 'month') }), now)).toBeCloseTo(1 / 3, 5)
    expect(runsPerMonth(make({ repeat: every(1, 'day'), ends: { type: 'date', date: '2026-12-10' } }), now)).toBe(0)
    expect(occurrencesBetween(make({ repeat: every(1, 'day') }), now, now + 3 * 86400000)).toHaveLength(3)
  })
})

describe('words', () => {
  it('describes a schedule and titles it by name, else by its actions', () => {
    expect(scheduleTitle(make({ actions: ['pending', 'expiry'] }))).toBe('Process pending jobs + Check expired ads')
    expect(scheduleTitle(make({ name: ' Morning ', actions: ['full'] }))).toBe('Morning')
  })
  it('a new series starts when the time or recurrence changes, not the name or the end', () => {
    const a = make({ repeat: every(1, 'day') })
    expect(seriesKey(a)).toBe(seriesKey(make({ repeat: every(1, 'day'), name: 'x', ends: { type: 'count', count: 4 } })))
    expect(seriesKey(a)).not.toBe(seriesKey(make({ repeat: every(1, 'day'), time: '08:00' })))
  })
})

describe('monthly on the nth or last weekday', () => {
  const nth = (n, weekday, extra = {}) => make({ repeat: every(1, 'month', { on: { type: 'nth', nth: n, weekday } }), ...extra })
  it('the third Wednesday: 2026-12-16, then January and February', () => {
    expect(local(nth(3, 3, { startDate: '2026-12-16' }), '2026-12-01T00:00:00Z', 3)).toEqual(['2026-12-16 07:00', '2027-01-20 07:00', '2027-02-17 07:00'])
  })
  it('the first and the fourth weekday of a month', () => {
    expect(local(nth(1, 1, { startDate: '2026-12-01' }), '2026-12-01T10:00:00Z', 3)).toEqual(['2026-12-07 07:00', '2027-01-04 07:00', '2027-02-01 07:00'])
    expect(local(nth(4, 5, { startDate: '2026-12-01' }), '2026-12-01T00:00:00Z', 2)).toEqual(['2026-12-25 07:00', '2027-01-22 07:00'])
  })
  it('the last Friday follows the length of each month, a leap February included', () => {
    expect(local(nth('last', 5, { startDate: '2027-12-31' }), '2027-12-01T00:00:00Z', 3)).toEqual(['2027-12-31 07:00', '2028-01-28 07:00', '2028-02-25 07:00'])
    expect(local(nth('last', 2, { startDate: '2028-01-25' }), '2028-01-01T00:00:00Z', 3)).toEqual(['2028-01-25 07:00', '2028-02-29 07:00', '2028-03-28 07:00'])
  })
  it('in the start month a rule day before the start date is not an occurrence', () => {
    expect(local(nth(1, 1, { startDate: '2026-12-10' }), '2026-12-01T00:00:00Z', 2)).toEqual(['2027-01-04 07:00', '2027-02-01 07:00'])
  })
  it('every 2 months, with "ends after N" and "on date"', () => {
    const s = make({ startDate: '2026-12-16', repeat: every(2, 'month', { on: { type: 'nth', nth: 3, weekday: 3 } }), ends: { type: 'count', count: 2 } })
    expect(local(s, '2026-12-01T00:00:00Z', 5)).toEqual(['2026-12-16 07:00', '2027-02-17 07:00'])
    const d = make({ startDate: '2026-12-16', repeat: every(1, 'month', { on: { type: 'nth', nth: 3, weekday: 3 } }), ends: { type: 'date', date: '2027-01-20' } })
    expect(local(d, '2026-12-01T00:00:00Z', 5)).toEqual(['2026-12-16 07:00', '2027-01-20 07:00'])
  })
  it('the month-day rule still skips a month without the day', () => {
    expect(local(make({ startDate: '2027-01-31', repeat: every(1, 'month') }), '2027-01-01T00:00:00Z', 3)).toEqual(['2027-01-31 07:00', '2027-03-31 07:00', '2027-05-31 07:00'])
  })
  it('keeps the wall time through a clock change (last Sunday of March 2027 is the change day, 02:30 does not exist)', () => {
    const s = nth('last', 0, { startDate: '2027-03-28', time: '02:30', zone: 'Europe/Belgrade' })
    expect(iso(nextOccurrence(s, utc('2027-03-01T00:00:00Z')).at)).toBe('2027-03-28T01:00:00.000Z') // the first moment after the gap: 03:00 local
    expect(local(nth('last', 0, { startDate: '2027-03-28', time: '07:00' }), '2027-03-01T00:00:00Z', 2)).toEqual(['2027-03-28 07:00', '2027-04-25 07:00'])
  })
  it('is part of the series identity and the summary text', () => {
    expect(seriesKey(nth(3, 3))).not.toBe(seriesKey(nth(2, 3)))
    expect(seriesKey(nth(3, 3))).not.toBe(seriesKey(make({ repeat: every(1, 'month') })))
    expect(summarizeRecurrence(nth(3, 3))).toBe('Monthly on the third Wed at 07:00')
    expect(summarizeRecurrence(nth('last', 5), { full: true })).toBe('Monthly on the last Friday at 07:00 (Europe/Belgrade)')
  })
  it('is validated: only a month repeat has a rule, and the rule must be well formed', () => {
    const ok = (repeat) => validateSchedule(make({ repeat, ends: { type: 'never' } }))
    expect(ok(every(1, 'month', { on: { type: 'nth', nth: 'last', weekday: 6 } })).ok).toBe(true)
    expect(ok(every(1, 'month', { on: { type: 'nth', nth: 5, weekday: 6 } })).errors.on).toBeTruthy()
    expect(ok(every(1, 'month', { on: { type: 'nth', nth: 2, weekday: 7 } })).errors.on).toBeTruthy()
    expect(ok(every(1, 'week', { weekdays: [1], on: { type: 'day' } })).errors.on).toBeTruthy()
  })
})

describe('weeks with several weekdays', () => {
  it('every 1 week on Wednesday, Friday and Sunday, Monday-first weeks', () => {
    const s = make({ startDate: '2026-12-16', repeat: every(1, 'week', { weekdays: [3, 5, 0] }) })
    expect(local(s, '2026-12-01T00:00:00Z', 6)).toEqual(['2026-12-16 07:00', '2026-12-18 07:00', '2026-12-20 07:00', '2026-12-23 07:00', '2026-12-25 07:00', '2026-12-27 07:00'])
  })
})

describe('the one summary text of a recurrence', () => {
  const at = (over) => make({ time: '03:30', startDate: '2026-12-16', ...over })
  it('N = 1 reads Daily, Weekly on, Monthly on; never "Every week" or "Every month"', () => {
    expect(summarizeRecurrence(at({ repeat: every(1, 'day') }))).toBe('Daily at 03:30')
    expect(summarizeRecurrence(at({ repeat: every(1, 'week', { weekdays: [3] }) }))).toBe('Weekly on Wed at 03:30')
    expect(summarizeRecurrence(at({ repeat: every(1, 'month') }))).toBe('Monthly on day 16 at 03:30')
    for (const unit of ['day', 'week', 'month']) {
      const text = summarizeRecurrence(at({ repeat: every(1, unit, unit === 'week' ? { weekdays: [1] } : {}) }), { full: true })
      expect(text).not.toMatch(/^Every (day|week|month)/)
    }
  })
  it('Monday to Friday reads "Every weekday" (the five names only in a longer rule)', () => {
    const wk = (weekdays, n = 1, extra = {}) => at({ repeat: every(n, 'week', { weekdays }), time: '07:00', ...extra })
    expect(summarizeRecurrence(wk([5, 4, 3, 2, 1]))).toBe('Every weekday at 07:00')
    expect(summarizeRecurrence(wk([1, 2, 3, 4, 5]), { full: true })).toBe('Every weekday (Monday to Friday) at 07:00 (Europe/Belgrade)')
    expect(summarizeRecurrence(wk([1, 2, 3, 4, 5], 1, { ends: { type: 'count', count: 4 } }))).toBe('Every weekday at 07:00, 4 times')
    expect(summarizeRecurrence(wk([1, 2, 3, 4, 5]), { time: false })).toBe('Every weekday')
    expect(summarizeRecurrence(wk([1, 2, 3, 4, 5, 6]))).toBe('Weekly on Mon, Tue, Wed, Thu, Fri, Sat at 07:00')
    expect(summarizeRecurrence(wk([1, 2, 3, 4], 1))).toBe('Weekly on Mon, Tue, Wed, Thu at 07:00')
    expect(summarizeRecurrence(wk([1, 2, 3, 4, 5], 2))).toBe('Every 2 weeks on Mon, Tue, Wed, Thu, Fri at 07:00')
  })
  it('N > 1 reads Every N days, weeks, months', () => {
    expect(summarizeRecurrence(at({ repeat: every(3, 'day') }))).toBe('Every 3 days at 03:30')
    expect(summarizeRecurrence(at({ repeat: every(2, 'week', { weekdays: [4, 1] }), time: '07:00' }))).toBe('Every 2 weeks on Mon, Thu at 07:00')
    expect(summarizeRecurrence(at({ repeat: every(3, 'month') }))).toBe('Every 3 months on day 16 at 03:30')
    expect(summarizeRecurrence(at({ repeat: every(2, 'month', { on: { type: 'nth', nth: 'last', weekday: 5 } }) }))).toBe('Every 2 months on the last Fri at 03:30')
  })
  it('short form: abbreviated weekdays, Monday first, no time zone; the examples of the owner', () => {
    expect(summarizeRecurrence(at({ repeat: every(1, 'week', { weekdays: [0, 5, 3] }), ends: { type: 'count', count: 10 } }))).toBe('Weekly on Wed, Fri, Sun at 03:30, 10 times')
    expect(summarizeRecurrence(at({ repeat: every(1, 'month', { on: { type: 'nth', nth: 3, weekday: 3 } }), time: '07:00', ends: { type: 'date', date: '2027-03-16' } }))).toBe('Monthly on the third Wed at 07:00, until 16 Mar 2027')
  })
  it('full form: weekday names and the time zone', () => {
    expect(summarizeRecurrence(at({ repeat: every(1, 'week', { weekdays: [0, 5, 3] }), ends: { type: 'count', count: 10 } }), { full: true })).toBe('Weekly on Wednesday, Friday, Sunday at 03:30 (Europe/Belgrade), 10 times')
  })
  it('without the time (the Repeat dropdown), and one occurrence, one time, and a one-time schedule', () => {
    expect(summarizeRecurrence(at({ repeat: every(1, 'week', { weekdays: [0, 5, 3] }), ends: { type: 'count', count: 10 } }), { time: false })).toBe('Weekly on Wed, Fri, Sun, 10 times')
    expect(summarizeRecurrence(at({ repeat: every(1, 'day'), ends: { type: 'count', count: 1 } }))).toBe('Daily at 03:30, 1 time')
    expect(summarizeRecurrence(at({ repeat: { type: 'none' }, startDate: '2026-12-20' }))).toBe('Once on 20 Dec 2026 at 03:30')
    expect(summarizeRecurrence(at({ repeat: { type: 'none' }, startDate: '2026-12-20' }), { full: true })).toBe('Once on 20 Dec 2026 at 03:30 (Europe/Belgrade)')
  })
  it('the 40-character rule: 39 and 40 are shown whole, 41 is cut to 37 characters plus "..." (exactly 40)', () => {
    expect(SUMMARY_MAX).toBe(40)
    for (const length of [0, 39, 40]) expect(clipSummary('x'.repeat(length))).toBe('x'.repeat(length))
    const cut = clipSummary('abcdefghij'.repeat(4) + 'k') // 41
    expect(cut).toHaveLength(40)
    expect(cut).toBe(`${'abcdefghij'.repeat(3)}abcdefg...`)
    expect(clipSummary('y'.repeat(300))).toHaveLength(40)
  })
})
