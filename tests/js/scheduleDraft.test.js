// The Scheduled runs panel's logic: the draft carries configuration only, the cost line never invents a number, the warnings.
import { describe, expect, it } from 'vitest'
import {
  blankSchedule, costWords, isIncluded, lastWords, MIN_COST_RUNS, nextRunLine, overlapWarnings, scheduleCost, toConfig, toggleAction, toggleWeekday, totalCost, withRepeat,
} from '../../src/modules/schedule/scheduleDraft.js'
import { validateSchedule } from '../../src/modules/schedule/recurrence.js'
import * as presetApi from '../../src/modules/schedule/scheduleDraft.js'

const NOW = Date.parse('2026-12-15T10:00:00Z')
const base = (over = {}) => ({ ...blankSchedule(NOW), id: 'a', ...over })
const history = (full = { runs: 5, averageUsd: 0.4 }, pending = { runs: 5, averageUsd: 0.1 }) => ({ full, pending })

describe('the draft', () => {
  it('a new schedule is valid as it stands: every day at 07:00 Belgrade, Full, free steps on', () => {
    const s = blankSchedule(NOW)
    expect(validateSchedule({ ...s, id: 'x' }).ok).toBe(true)
    expect(s).toMatchObject({ time: '07:00', zone: 'Europe/Belgrade', actions: ['full'], freeOnlyWhenBudgetUsed: true, startDate: '2026-12-15' })
  })
  it('toConfig keeps configuration and drops every runtime field, a client key included', () => {
    const noisy = { ...base(), _key: 'k', evaluated: 3, last: { outcome: 'started' }, next: 'x', lastAt: 'y', seriesKey: 'z' }
    expect(Object.keys(toConfig(noisy)).sort()).toEqual(['actions', 'enabled', 'ends', 'freeOnlyWhenBudgetUsed', 'id', 'name', 'repeat', 'startDate', 'time', 'zone'])
  })
  it('the repeat selector gives a week schedule the weekday of its start date, and "Does not repeat" clears the end', () => {
    const week = withRepeat(base({ startDate: '2026-12-16' }), 'week') // a Wednesday
    expect(week.repeat).toEqual({ type: 'repeat', every: 1, unit: 'week', weekdays: [3] })
    expect(validateSchedule(week).ok).toBe(true)
    expect(toggleWeekday(week, 3).repeat.weekdays).toEqual([])
    expect(validateSchedule(toggleWeekday(week, 3)).errors.weekdays).toBeTruthy()
    const once = withRepeat(base({ ends: { type: 'count', count: 3 } }), 'none')
    expect(once).toMatchObject({ repeat: { type: 'none' }, ends: { type: 'never' } })
  })
  it('Full is ticked with the other three included and greyed; unticking it leaves none, and one action is required', () => {
    const full = base()
    expect(['pending', 'expiry', 'score'].every((a) => isIncluded(full, a))).toBe(true)
    expect(toggleAction(full, 'pending')).toBe(full)
    const none = toggleAction(full, 'full')
    expect(none.actions).toEqual([])
    expect(validateSchedule(none).errors.actions).toBeTruthy()
    expect(toggleAction(toggleAction(none, 'expiry'), 'pending').actions).toEqual(['pending', 'expiry'])
  })
})

describe('the table words', () => {
  it('names the last run by its own status, else by the outcome the scheduler recorded', () => {
    expect(lastWords(null).text).toBe('Not run yet')
    expect(lastWords({ outcome: 'started', status: 'ok' })).toEqual({ text: 'Completed', tone: 'high' })
    expect(lastWords({ outcome: 'started', status: 'waiting' }).text).toBe('Completed')
    expect(lastWords({ outcome: 'started', status: 'partial' }).text).toBe('Partial')
    expect(lastWords({ outcome: 'started', status: 'failed' }).text).toBe('Failed')
    expect(lastWords({ outcome: 'started', status: 'interrupted' }).text).toBe('Failed')
    expect(lastWords({ outcome: 'started', status: 'skipped' }).text).toBe('Skipped')
    expect(lastWords({ outcome: 'skipped', reason: 'same_time' }).text).toBe('Skipped')
    expect(lastWords({ outcome: 'started' }).text).toBe('Started')
  })
  it('the next-run line says why there is none', () => {
    expect(nextRunLine(base(), null, NOW)).toMatch(/^Next run: .*2026.*\(Europe\/Belgrade\)\.$/)
    expect(nextRunLine(base({ enabled: false }), null, NOW)).toMatch(/paused/)
    expect(nextRunLine(base({ startDate: '2026-12-01', repeat: { type: 'none' } }), null, NOW)).toMatch(/start is in the past/)
    expect(nextRunLine(base({ repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'date', date: '2026-12-15' } }), null, NOW)).toMatch(/has ended/)
  })
  it('the next run follows the last evaluated occurrence of the same series', () => {
    const s = base()
    const runtime = { seriesKey: JSON.stringify([s.startDate, s.time, s.zone, 'repeat', 1, 'day', []]), evaluated: 1, lastAt: '2026-12-20T06:00:00.000Z' }
    expect(nextRunLine(s, runtime, NOW)).toMatch(/21 Dec 2026/)
  })
})

describe('the cost line', () => {
  it('is the runs a month times the average of the last finished runs of the same kind, Full and Pending apart', () => {
    const full = scheduleCost(base(), history(), NOW)
    expect(full.available).toBe(true)
    expect(full.usd).toBeCloseTo(30.4375 * 0.4, 4)
    const pending = scheduleCost(base({ actions: ['pending', 'expiry'], repeat: { type: 'repeat', every: 1, unit: 'week', weekdays: [1] } }), history(), NOW)
    expect(pending.usd).toBeCloseTo((30.4375 / 7) * 0.1, 4)
    expect(pending.kind).toBe('pending')
    expect(costWords(full)).toMatch(/^Estimated cost: about \$12\.\d\d a month .* the average of the last runs\)\.$/)
  })
  it('says "estimate not available" with too little history, and never a number', () => {
    for (const h of [history({ runs: MIN_COST_RUNS - 1, averageUsd: 0.4 }), history({ runs: 0, averageUsd: null }), null, {}]) {
      const cost = scheduleCost(base(), h, NOW)
      expect(cost).toMatchObject({ available: false, usd: null })
      expect(costWords(cost)).toMatch(/^Cost estimate not available/)
    }
  })
  it('expiry and recalculate cost nothing and always have an estimate', () => {
    for (const actions of [['expiry'], ['score'], ['expiry', 'score']]) {
      const cost = scheduleCost(base({ actions }), null, NOW)
      expect(cost).toMatchObject({ available: true, usd: 0 })
      expect(costWords(cost)).toMatch(/free/)
    }
  })
  it('a paused schedule costs nothing, and one that has ended costs nothing', () => {
    expect(scheduleCost(base({ enabled: false }), history(), NOW).usd).toBe(0)
    expect(scheduleCost(base({ ends: { type: 'date', date: '2026-12-10' }, startDate: '2026-12-01' }), history(), NOW).usd).toBe(0)
  })
  it('the total warns above the monthly limit, says when it is only part, and allows saving over budget (it is a warning, not a block)', () => {
    const list = [base({ id: 'a' }), base({ id: 'b', time: '19:00' })]
    const total = totalCost(list, history(), 20, NOW)
    expect(total.usd).toBeCloseTo(2 * 30.4375 * 0.4, 3)
    expect(total.overLimit).toBe(true)
    expect(total.partial).toBe(false)
    expect(totalCost(list, history(), 100, NOW).overLimit).toBe(false)
    expect(totalCost(list, history(), null, NOW).overLimit).toBe(false) // no limit known: no warning
    const unknown = totalCost([base(), base({ id: 'c', actions: ['expiry'] })], null, 20, NOW)
    expect(unknown).toMatchObject({ usd: 0, partial: true, overLimit: false })
  })
})

describe('the overlap warning', () => {
  it('names two enabled schedules at the same moment, also a new one with no id yet', () => {
    const list = [base({ id: 'a' }), { ...base({ id: '' }), repeat: { type: 'repeat', every: 2, unit: 'day' } }, base({ id: 'c', time: '07:15' })]
    const found = overlapWarnings(list, NOW)
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((o) => o.ids.includes('a') && o.ids.includes('new1') && !o.ids.includes('c'))).toBe(true)
    expect(overlapWarnings([base({ id: 'a' }), base({ id: 'b', enabled: false })], NOW)).toEqual([])
  })
})

describe('the repeat dropdown presets', () => {
  const { presetOptions, applyPreset, presetOf, withStartDate, withMonthRule } = presetApi
  const ids = (date) => presetOptions(date).map((o) => o.id)
  it('offers Google Calendar\'s list with labels from the start date', () => {
    expect(presetOptions('2026-12-16').map((o) => o.label)).toEqual([
      'Does not repeat', 'Daily', 'Weekly on Wednesday', 'Monthly on day 16', 'Monthly on the third Wednesday', 'Every weekday (Monday to Friday)', 'Custom...',
    ])
  })
  it('offers "last" only when the start date is the last such weekday, and only "last" for a 5th weekday', () => {
    expect(ids('2026-12-23')).toContain('monthly-nth') // 4th Wednesday, and not the last one (30th is)
    expect(ids('2026-12-23')).not.toContain('monthly-last')
    expect(ids('2026-12-30')).toEqual(['none', 'daily', 'weekly', 'monthly-day', 'monthly-last', 'weekdays', 'custom']) // the 5th Wednesday
    expect(presetOptions('2026-12-30').find((o) => o.id === 'monthly-last').label).toBe('Monthly on the last Wednesday')
    expect(ids('2026-12-25')).toEqual(['none', 'daily', 'weekly', 'monthly-day', 'monthly-nth', 'monthly-last', 'weekdays', 'custom']) // the 4th and the last Friday
  })
  it('every preset fills the same model as Custom and is recognised again', () => {
    const s = base({ startDate: '2026-12-16' })
    for (const id of ['none', 'daily', 'weekly', 'monthly-day', 'monthly-nth', 'weekdays']) {
      const filled = applyPreset(s, id)
      expect(validateSchedule(filled).ok).toBe(true)
      expect(presetOf(filled)).toBe(id)
    }
    expect(applyPreset(s, 'weekly').repeat).toEqual({ type: 'repeat', every: 1, unit: 'week', weekdays: [3] })
    expect(applyPreset(s, 'weekdays').repeat.weekdays).toEqual([1, 2, 3, 4, 5])
    expect(applyPreset(s, 'monthly-nth').repeat).toEqual({ type: 'repeat', every: 1, unit: 'month', on: { type: 'nth', nth: 3, weekday: 3 } })
    const last = base({ startDate: '2026-12-30' })
    expect(presetOf(applyPreset(last, 'monthly-last'))).toBe('monthly-last')
    expect(applyPreset(last, 'monthly-nth')).toEqual(applyPreset(last, 'monthly-last')) // a 5th weekday has only "last"
  })
  it('a recurrence that is no preset is Custom: every 2 days, Wednesday + Friday + Sunday, a monthly rule on another weekday', () => {
    const s = base({ startDate: '2026-12-16' })
    expect(presetOf({ ...s, repeat: { type: 'repeat', every: 2, unit: 'day' } })).toBe('custom')
    expect(presetOf({ ...s, repeat: { type: 'repeat', every: 1, unit: 'week', weekdays: [3, 5, 0] } })).toBe('custom')
    expect(presetOf({ ...s, repeat: { type: 'repeat', every: 1, unit: 'month', on: { type: 'nth', nth: 2, weekday: 1 } } })).toBe('custom')
    expect(validateSchedule({ ...s, repeat: { type: 'repeat', every: 1, unit: 'week', weekdays: [3, 5, 0] } }).ok).toBe(true)
  })
  it('a preset follows the start date; a Custom recurrence does not; a preset the new date cannot offer becomes its sibling', () => {
    const weekly = applyPreset(base({ startDate: '2026-12-16' }), 'weekly')
    expect(withStartDate(weekly, '2026-12-17').repeat.weekdays).toEqual([4])
    expect(withStartDate(weekly, '2026-12-17', { custom: true }).repeat.weekdays).toEqual([3])
    const nth = applyPreset(base({ startDate: '2026-12-16' }), 'monthly-nth')
    expect(withStartDate(nth, '2026-12-30').repeat.on).toEqual({ type: 'nth', nth: 'last', weekday: 3 })
    const last = applyPreset(base({ startDate: '2026-12-30' }), 'monthly-last')
    expect(withStartDate(last, '2026-12-09').repeat.on).toEqual({ type: 'nth', nth: 2, weekday: 3 })
    expect(withStartDate(applyPreset(base(), 'none'), '2027-01-01').repeat.type).toBe('none')
  })
  it('the Custom month choice: on day N, or on the nth or last weekday (default: the start date\'s own)', () => {
    const monthly = withRepeat(base({ startDate: '2026-12-16' }), 'month')
    expect(withMonthRule(monthly, 'nth').repeat.on).toEqual({ type: 'nth', nth: 3, weekday: 3 })
    expect(withMonthRule(monthly, 'nth', { nth: 'last', weekday: 5 }).repeat.on).toEqual({ type: 'nth', nth: 'last', weekday: 5 })
    expect(withMonthRule(withMonthRule(monthly, 'nth'), 'day').repeat).toEqual({ type: 'repeat', every: 1, unit: 'month' })
    expect(withRepeat(withMonthRule(monthly, 'nth'), 'week').repeat.on).toBeUndefined() // leaving month drops the rule
  })
  it('a cleared or half-typed start date does not break the presets; the date field is what reports it', () => {
    const s = base({ startDate: '2026-12-16' })
    expect(presetOptions('').map((o) => o.id)).toEqual(['none', 'daily', 'weekdays', 'custom'])
    expect(withStartDate(applyPreset(s, 'weekly'), '').repeat.weekdays).toEqual([3])
    expect(applyPreset({ ...s, startDate: '' }, 'weekly')).toEqual({ ...s, startDate: '' })
    expect(validateSchedule({ ...s, startDate: '' }).errors.startDate).toBeTruthy()
  })
  it('Custom opens as every 1 week on the weekday of the start date, whatever the schedule was, and keeps its end', () => {
    const { customDefault } = presetApi
    const daily = base({ startDate: '2026-12-17', ends: { type: 'count', count: 4 } })
    expect(customDefault(daily).repeat).toEqual({ type: 'repeat', every: 1, unit: 'week', weekdays: [4] })
    expect(customDefault(daily).ends).toEqual({ type: 'count', count: 4 })
    expect(customDefault({ ...daily, repeat: { type: 'none' } }).repeat.weekdays).toEqual([4])
    expect(customDefault({ ...daily, startDate: '' }).repeat.weekdays).toEqual([1]) // no date yet: Monday, and the date field reports the rest
    expect(validateSchedule(customDefault(daily)).ok).toBe(true)
  })
})

describe('the compact date of the table', () => {
  it('reads "Wed 16 Dec, 07:00" in the schedule\'s own zone', () => {
    expect(presetApi.formatCompact(Date.parse('2026-12-16T06:00:00Z'), 'Europe/Belgrade')).toBe('Wed 16 Dec, 07:00')
    expect(presetApi.formatCompact(Date.parse('2026-12-16T06:00:00Z'), 'America/New_York')).toBe('Wed 16 Dec, 01:00')
  })
})
