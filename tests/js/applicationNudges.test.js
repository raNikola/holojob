import { describe, expect, it } from 'vitest'
import { doneEvent, dueNow, nextAction, nudges, snoozeEvent } from '../../src/modules/applications/nudges.js'
import { overlayTracking, trackingFromApplication } from '../../src/modules/applications/trackingView.js'
import { isFollowUpDue } from '../../src/modules/jobs/followUps.js'
import { defaultSettings } from '../../src/modules/applications/stageRegistry.js'
import { todayLocal } from '../../src/modules/applications/localDay.js'

// Derived next action (owner brief 2026-12-14; thresholds of plan section 5). Synthetic applications only.
const settings = defaultSettings()
let n = 0
const app = (appliedDate, events = [], id = `app-${String(++n).padStart(16, '0')}`) => ({
  id,
  posting: { jobId: null, company: 'Acme', title: 'PM' },
  attempt: { appliedDate },
  events: [{ id: `${id}:1`, seq: 1, type: 'applied', date: appliedDate, data: {} }, ...events.map((e, i) => ({ id: `${id}:${i + 2}`, seq: i + 2, data: {}, ...e }))],
})
const rules = (a, today, s = settings) => nudges(a, today, s).map((x) => x.rule)

describe('N1 no reply', () => {
  it('fires on day 7 as due today and is overdue after; not before', () => {
    const a = app('2026-12-01')
    expect(rules(a, '2026-12-07')).toEqual([])
    expect(nextAction(a, '2026-12-08', settings)).toMatchObject({ state: 'due', rule: 'N1', label: 'Send follow-up', when: 'today' })
    expect(nextAction(a, '2026-12-11', settings)).toMatchObject({ rule: 'N1', when: 'overdue', daysOverdue: 3 })
  })
  it('stops when anything else happens (a message), and starts counting again from it', () => {
    const a = app('2026-12-01', [{ type: 'message_sent', date: '2026-12-10', data: { via: 'email' } }])
    expect(rules(a, '2026-12-14')).toEqual([])
  })
  it('never fires from an unknown date', () => {
    expect(rules(app(null), '2027-03-01')).toEqual([])
  })
})

describe('closed and switched off', () => {
  it('a closed application has no nudge and no next action, from its first day, whatever its column', () => {
    const a = app('2026-10-01', [{ type: 'outcome_set', date: '2026-12-14', data: { outcome: 'rejected' } }])
    expect(nudges(a, '2026-12-14', settings)).toEqual([])
    expect(nextAction(a, '2026-12-14', settings)).toBeNull()
  })
  it('a voided one neither', () => {
    expect(nextAction(app('2026-10-01', [{ type: 'application_voided', date: '2026-12-01', data: { reason: 'x' } }]), '2026-12-14', settings)).toBeNull()
  })
  it('with reminders off nothing is due, the state stays waiting, and turning it on shows the same nudge', () => {
    const a = app('2026-12-01')
    const off = { ...settings, followUpReminders: false }
    expect(nudges(a, '2026-12-14', off)).toEqual([])
    expect(nextAction(a, '2026-12-14', off)).toMatchObject({ state: 'waiting', label: 'Waiting for response' })
    expect(rules(a, '2026-12-14')).toEqual(['N1'])
  })
})

describe('explicit follow-up date (N0), snooze and done', () => {
  const set = (date) => [{ type: 'follow_up_set', date: '2026-12-02', data: { dueDate: date } }]
  it('overdue is a date before today, a date of today is separate, a future date is waiting', () => {
    expect(nextAction(app('2026-12-02', set('2026-12-13')), '2026-12-14', settings)).toMatchObject({ rule: 'N0', when: 'overdue' })
    expect(nextAction(app('2026-12-02', set('2026-12-14')), '2026-12-14', settings)).toMatchObject({ rule: 'N0', when: 'today' })
    expect(nextAction(app('2026-12-02', set('2026-12-20')), '2026-12-14', settings)).toMatchObject({ state: 'waiting', followUpDate: '2026-12-20' })
  })
  it('follow_up_done clears it; rescheduling is the snooze of N0', () => {
    const base = app('2026-12-12', set('2026-12-13'))
    const entry = nextAction(base, '2026-12-14', settings)
    expect(doneEvent(entry)).toEqual({ type: 'follow_up_done', data: {} })
    expect(snoozeEvent(entry, '2026-12-18', '2026-12-14')).toEqual({ type: 'follow_up_set', data: { dueDate: '2026-12-18' } })
    expect(snoozeEvent(entry, '2026-12-14', '2026-12-14')).toBeNull()
    expect(nextAction(app('2026-12-12', [...set('2026-12-13'), { type: 'follow_up_done', date: '2026-12-14' }]), '2026-12-14', settings).state).toBe('waiting')
  })
  it('a snooze hides a computed nudge until its day, without counting as activity', () => {
    const a = app('2026-12-01', [{ type: 'nudge_snoozed', date: '2026-12-10', data: { rule: 'N1', until: '2026-12-15' } }])
    expect(rules(a, '2026-12-14')).toEqual([])
    expect(rules(a, '2026-12-15')).toEqual(['N1'])
    expect(snoozeEvent({ rule: 'N1' }, '2026-12-15', '2026-12-10')).toEqual({ type: 'nudge_snoozed', data: { rule: 'N1', until: '2026-12-15' } })
  })
})

describe('interview rules and the ghost suggestion', () => {
  const tech = (date) => ({ type: 'stage_changed', date, data: { stage: 'tech' } })
  it('N3 thank-you on the day of an interview stage and the next, until a message', () => {
    const a = app('2026-12-01', [tech('2026-12-10')])
    expect(rules(a, '2026-12-11')).toEqual(['N3'])
    expect(rules(a, '2026-12-12')).toEqual([])
    expect(rules(app('2026-12-01', [tech('2026-12-10'), { type: 'message_sent', date: '2026-12-10', data: { via: 'email' } }]), '2026-12-10')).toEqual([])
  })
  it('N4 after 7 quiet days in an interview stage', () => {
    expect(rules(app('2026-12-01', [tech('2026-12-03')]), '2026-12-10')).toEqual(['N4'])
  })
  it('N2 after 21 days only suggests: it rides on the follow-up entry, is its own entry only when nothing above fires, writes nothing', () => {
    const a = app('2026-11-10')
    expect(nextAction(a, '2026-12-14', settings)).toMatchObject({ rule: 'N1', kind: 'task', ghostCheck: expect.stringContaining('days') })
    const snoozed = app('2026-11-10', [{ type: 'nudge_snoozed', date: '2026-12-13', data: { rule: 'N1', until: '2026-12-20' } }])
    expect(nextAction(snoozed, '2026-12-14', settings)).toMatchObject({ rule: 'N2', kind: 'suggestion' })
    expect(doneEvent({ rule: 'N2' })).toBeNull()
    const due = dueNow({ applications: { [snoozed.id]: snoozed } }, settings, '2026-12-14')
    expect(due.count).toBe(0)
    expect(due.suggestions).toHaveLength(1)
  })
  it('N5 deadline from two days before until a later stage follows', () => {
    const deadline = { type: 'assignment_due', date: '2026-12-05', data: { dueDate: '2026-12-16' } }
    expect(rules(app('2026-12-05', [{ type: 'stage_changed', date: '2026-12-05', data: { stage: 'screen' } }, deadline]), '2026-12-13')).toEqual([])
    const a = app('2026-12-05', [{ type: 'stage_changed', date: '2026-12-05', data: { stage: 'screen' } }, deadline])
    expect(nextAction(a, '2026-12-14', settings)).toMatchObject({ rule: 'N5', when: 'soon' })
    const moved = app('2026-12-05', [...a.events.slice(1).map(({ id, seq, ...e }) => e), { type: 'stage_changed', date: '2026-12-15', data: { stage: 'tech' } }])
    expect(rules(moved, '2026-12-18')).not.toContain('N5')
  })
})

describe('one count', () => {
  it('Due now counts overdue and due-today tasks; the old tracking shape and the legacy check read the same answer', () => {
    const overdue = app('2026-12-01')
    const fresh = app('2026-12-13')
    const store = { applications: { [overdue.id]: overdue, [fresh.id]: fresh } }
    expect(dueNow(store, settings, '2026-12-14').count).toBe(1)
    expect(isFollowUpDue(trackingFromApplication(overdue, settings, '2026-12-14'))).toBe(true)
    expect(isFollowUpDue(trackingFromApplication(fresh, settings, '2026-12-14'))).toBe(false)
  })
  it('a Jobs row is overlaid from the store, so the badge counts an N1 follow-up that has no follow-up date', () => {
    const linked = { ...app('2026-11-01'), posting: { jobId: 'a1b2c3d4e5f60718', company: 'Acme', title: 'PM' } }
    const [row] = overlayTracking([{ jobId: 'a1b2c3d4e5f60718', status: 'new' }], { applications: { [linked.id]: linked } }, settings)
    expect(row.applicationTracking.followUpDate).toBe('')
    expect(isFollowUpDue(row.applicationTracking)).toBe(true)
  })
})

describe('the day', () => {
  it('is the local calendar day, not the UTC one', () => {
    expect(todayLocal(new Date(2026, 11, 14, 0, 30))).toBe('2026-12-14')
    expect(todayLocal(new Date(2026, 11, 14, 23, 59))).toBe('2026-12-14')
  })
})
