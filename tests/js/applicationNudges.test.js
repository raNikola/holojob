import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as store from '../../scripts/application-store.js'
import { foldApplication } from '../../src/modules/applications/foldApplication.js'
import { buildBoard } from '../../src/modules/applications/boardModel.js'
import { dismissEvent, dismissGhostEvent, doneEvent, ghostEvent, doneLabel, dueNow, nextAction, nudges, reminderDays, snoozeEvent } from '../../src/modules/applications/nudges.js'
import { overlayTracking, trackingFromApplication } from '../../src/modules/applications/trackingView.js'
import { isFollowUpDue } from '../../src/modules/jobs/followUps.js'
import { DAY_SETTINGS, defaultSettings, settingsProblem } from '../../src/modules/applications/stageRegistry.js'
import { planSave, timeline } from '../../src/modules/applications/trackerController.js'
import { draftFrom } from '../../src/modules/applications/trackerController.js'
import { todayLocal } from '../../src/modules/applications/localDay.js'

// Derived next action (owner brief 2026-12-14; thresholds of plan section 5). Synthetic applications only.
const settings = defaultSettings()
// the registry of the owner's file: the fixed Interview stage is on the board
const withInterview = { ...settings, stages: { work: [...settings.stages.work, { key: 'interview', label: 'Interview', retired: false }] } }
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
  const interview = (date) => ({ type: 'stage_changed', date, data: { stage: 'interview' } })
  // a stage into an interview, with its time as the move route writes it (the time is its own event, never a field of stage_changed)
  const interviewed = (stageDate, at, extra = []) => [interview(stageDate), { type: 'interview_set', date: stageDate, data: { stage: 'interview', at } }, ...extra]
  const msg = (date) => ({ type: 'message_sent', date, data: { via: 'email' } })
  const R = (a, today) => rules(a, today, withInterview)

  it('before the interview time: no reminder of any kind, and the next action says when it is; it is listed but never counted', () => {
    const a = app('2026-11-01', interviewed('2026-12-01', '2026-12-20T14:30'))
    expect(R(a, '2026-12-14')).toEqual([])
    expect(R(a, '2026-12-20T14:29')).toEqual([])
    const next = nextAction(a, '2026-12-14T09:00', withInterview)
    expect(next).toMatchObject({ state: 'upcoming', rule: null, label: 'Interview on 2026-12-20 14:30' })
    const due = dueNow({ applications: { [a.id]: a } }, withInterview, '2026-12-14T09:00')
    expect(due.count).toBe(0)
    expect(due.soon.map((e) => e.label)).toEqual(['Interview on 2026-12-20 14:30'])
    expect(trackingFromApplication(a, withInterview, '2026-12-14T09:00').followUpDue).toBe(false)
    expect(nextAction(a, '2026-12-20T14:29', withInterview).state).toBe('upcoming')
    expect(nextAction(a, '2026-12-20T14:31', withInterview).state).toBe('waiting')
  })
  it('there is no thank-you or next-steps reminder any more, whatever the interview and the silence after it', () => {
    const a = app('2026-11-01', interviewed('2026-12-01', '2026-12-10T10:00'))
    for (const day of ['2026-12-11', '2026-12-13', '2026-12-17', '2026-12-25']) expect(R(a, day)).toEqual([])
    expect(R(a, '2027-01-10')).toEqual(['N2'])
  })
  it('N2 counts its silence from a past interview, not from the stage change booked weeks before', () => {
    const a = app('2026-10-01', interviewed('2026-10-05', '2026-12-10T10:00'))
    expect(R(a, '2026-12-14')).not.toContain('N2')
    expect(R(a, '2026-12-25')).not.toContain('N2')
    expect(R(a, '2027-01-10')).toContain('N2')
  })
  it('the ghost suggestion anchors to the interview-time event; a corrected time is a new cycle', () => {
    const base = app('2026-11-01', interviewed('2026-12-01', '2026-12-10T10:00'))
    const n2 = nudges(base, '2027-01-10', withInterview).find((x) => x.rule === 'N2')
    expect(n2.anchor).toBe(`${base.id}:3`) // the interview_set event, not the stage change
    const dismissed = { ...base, events: [...base.events, { id: `${base.id}:4`, seq: 4, type: 'nudge_dismissed', date: '2027-01-10', data: { rule: 'N2', anchor: n2.anchor } }] }
    expect(R(dismissed, '2027-01-11')).toEqual([])
    const corrected = { ...dismissed, events: [...dismissed.events,
      { id: `${base.id}:5`, seq: 5, type: 'interview_set', date: '2027-01-11', data: { stage: 'interview', at: '2026-12-11T10:00' } },
      { id: `${base.id}:6`, seq: 6, type: 'event_voided', date: '2027-01-11', data: { eventId: `${base.id}:3` } }] }
    expect(foldApplication(corrected).interviewAt).toBe('2026-12-11T10:00')
    expect(R(corrected, '2027-01-11')).toEqual(['N2'])
  })
  it('events of the removed rules (an N3 or N4 dismissal or snooze from before) still fold and show, and cannot be written again', async () => {
    const old = app('2026-12-01', [
      { type: 'stage_changed', date: '2026-12-02', data: { stage: 'interview' } },
      { type: 'nudge_dismissed', date: '2026-12-03', data: { rule: 'N3', anchor: 'x:2' } },
      { type: 'nudge_snoozed', date: '2026-12-03', data: { rule: 'N4', until: '2026-12-10' } }])
    expect(() => foldApplication(old)).not.toThrow()
    expect(rules(old, '2026-12-05', withInterview)).toEqual([])
    expect(timeline(old, withInterview).map((r) => r.title)).toEqual(expect.arrayContaining(['Reminder dismissed (not needed)', 'Reminder snoozed']))
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'n3-'))
    try {
      const created = await store.createApplication(root, { requestId: crypto.randomUUID(), posting: { title: 'PM', company: 'Acme', description: 'x' }, attempt: { channel: 'linkedin', appliedDate: '2026-12-01', cv: { kind: 'unknown' } } }, { now: () => new Date('2026-12-14T09:00:00.000Z') })
      const id = created.application.id
      for (const type of ['nudge_dismissed', 'nudge_snoozed']) {
        const data = type === 'nudge_dismissed' ? { rule: 'N3', anchor: `${id}:1` } : { rule: 'N4', until: '2026-12-20' }
        await expect(store.appendEvent(root, id, { type, data }, { now: () => new Date('2026-12-14T09:00:00.000Z') })).rejects.toThrow()
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  it('an interview time never counts as activity, and a move to a later stage drops the old time', () => {
    const a = app('2026-12-01', interviewed('2026-12-01', '2026-12-03T10:00'))
    expect(foldApplication(a).interviewAt).toBe('2026-12-03T10:00')
    const moved = { ...a, events: [...a.events, { id: `${a.id}:4`, seq: 4, type: 'stage_changed', date: '2026-12-05', data: { stage: 'offer' } }] }
    expect(foldApplication(moved)).toMatchObject({ interviewAt: null, interviewEventId: null })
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

describe('one activity set for N1 and N2 (owner decisions 2026-12-14)', () => {
  const stillN1 = (events) => rules(app('2026-12-01', events), '2026-12-14').includes('N1')
  it('a contact, a note, a CV record or a corrected applied date do not break it', () => {
    expect(stillN1([{ type: 'contact_added', date: '2026-12-05', data: { name: 'X' } }])).toBe(true)
    expect(stillN1([{ type: 'contact_added', date: '2026-12-05', data: { contactId: 'c1', name: 'X' } }, { type: 'contact_updated', date: '2026-12-06', data: { contactId: 'c1', email: 'x@y.example' } }])).toBe(true)
    expect(stillN1([{ type: 'note_added', date: '2026-12-05', data: { text: 'n' } }])).toBe(true)
    expect(stillN1([{ type: 'cv_recorded', date: '2026-12-05', data: { kind: 'external' } }])).toBe(true)
  })
  it('a message sent or received, a stage change and a manually set follow-up date do', () => {
    expect(stillN1([{ type: 'message_sent', date: '2026-12-05', data: { via: 'email' } }])).toBe(false)
    expect(stillN1([{ type: 'reply_received', date: '2026-12-05', data: { via: 'email' } }])).toBe(false)
    expect(stillN1([{ type: 'stage_changed', date: '2026-12-05', data: { stage: 'screen' } }])).toBe(false)
    expect(rules(app('2026-12-01', [{ type: 'follow_up_set', date: '2026-12-05', data: { dueDate: '2026-12-20' } }]), '2026-12-14')).toEqual([])
    expect(rules(app('2026-12-01', [{ type: 'follow_up_set', date: '2026-12-05', data: { dueDate: '2026-12-12' } }]), '2026-12-14')).toEqual(['N0'])
  })
})

describe('the same activity set resets the ghost check', () => {
  const noise = [
    { type: 'contact_added', date: '2026-12-10', data: { contactId: 'c1', name: 'X' } },
    { type: 'contact_updated', date: '2026-12-11', data: { contactId: 'c1', email: 'x@y.example' } },
    { type: 'note_added', date: '2026-12-12', data: { text: 'n' } },
    { type: 'cv_recorded', date: '2026-12-13', data: { kind: 'external' } },
  ]
  it('contact, note and CV changes never move the N2 clock ', () => {
    expect(rules(app('2026-11-10', noise), '2026-12-14')).toContain('N2')
    expect(rules(app('2026-11-10', [{ type: 'message_sent', date: '2026-12-10', data: { via: 'email' } }]), '2026-12-14')).not.toContain('N2')
    expect(rules(app('2026-11-10', [{ type: 'stage_changed', date: '2026-12-10', data: { stage: 'screen' } }]), '2026-12-14')).not.toContain('N2')
  })
})

describe('Sent versus Not needed', () => {
  it('Sent records the message, Not needed records no communication and moves no clock', () => {
    const a = app('2026-12-01')
    const entry = nextAction(a, '2026-12-14', settings)
    expect(doneLabel(entry)).toBe('Sent')
    expect(doneEvent(entry)).toEqual({ type: 'message_sent', data: { via: 'other' } })
    expect(dismissEvent(entry)).toEqual({ type: 'nudge_dismissed', data: { rule: 'N1', anchor: `${a.id}:1` } })
    // a dismissal is not activity and not a message
    const withDismissal = { ...a, events: [...a.events, { id: `${a.id}:2`, seq: 2, type: 'nudge_dismissed', date: '2026-12-14', data: { rule: 'N1', anchor: `${a.id}:1` } }] }
    const folded = foldApplication(withDismissal)
    expect(folded.lastActivityDate).toBe('2026-12-01')
    expect(withDismissal.events.some((e) => ['message_sent', 'reply_received'].includes(e.type))).toBe(false)
  })
  it('every rule can be dismissed, a deadline and the ghost suggestion included; N0 and N1 words differ', () => {
    expect(['N0', 'N1', 'N2', 'N5'].map((rule) => dismissEvent({ rule, anchor: 'x:1' })?.type)).toEqual(Array(4).fill('nudge_dismissed'))
    expect(doneLabel({ rule: 'N0' })).toBe('Done')
    expect(dismissEvent({ rule: 'N2', anchor: null })).toBeNull()
  })
})

describe('a dismissal is for one instance and stays', () => {
  const dismiss = (a, rule, anchor) => ({ type: 'nudge_dismissed', date: '2026-12-14', data: { rule, anchor } })
  it('hides that instance; the ghost suggestion then shows alone and can be dismissed too', () => {
    const base = app('2026-11-10')
    const anchor = `${base.id}:1`
    const one = app('2026-11-10', [dismiss(base, 'N1', anchor)], base.id)
    expect(nextAction(one, '2026-12-14', settings)).toMatchObject({ rule: 'N2', kind: 'suggestion' })
    const both = app('2026-11-10', [dismiss(base, 'N1', anchor), dismiss(base, 'N2', anchor)], base.id)
    expect(nudges(both, '2026-12-14', settings)).toEqual([])
    expect(nextAction(both, '2026-12-14', settings).state).toBe('waiting')
  })
  it('a new anchoring event starts a new cycle: a new follow-up date, a new message and later stages can remind again', () => {
    const id = 'app-0000000000000099'
    const setA = { type: 'follow_up_set', date: '2026-12-02', data: { dueDate: '2026-12-10' } }
    const first = app('2026-12-01', [setA, { type: 'nudge_dismissed', date: '2026-12-11', data: { rule: 'N0', anchor: `${id}:2` } }], id)
    expect(rules(first, '2026-12-14')).toEqual([])
    const again = app('2026-12-01', [...first.events.slice(1).map(({ id: _i, seq: _s, ...e }) => e), { type: 'follow_up_set', date: '2026-12-12', data: { dueDate: '2026-12-13' } }], id)
    expect(rules(again, '2026-12-14')).toEqual(['N0'])
  })
  it('never blocks other nudges of the application, and a closed one still gets none', () => {
    const id = 'app-0000000000000098'
    const dismissedN1 = app('2026-11-30', [{ type: 'nudge_dismissed', date: '2026-12-08', data: { rule: 'N1', anchor: `${id}:1` } }, { type: 'follow_up_set', date: '2026-12-09', data: { dueDate: '2026-12-10' } }], id)
    expect(rules(dismissedN1, '2026-12-14')).toEqual(['N0'])
    const closed = app('2026-11-30', [{ type: 'outcome_set', date: '2026-12-13', data: { outcome: 'rejected' } }])
    expect(nudges(closed, '2026-12-14', settings)).toEqual([])
  })
})

describe('dismissal persistence through the store (reload from disk)', () => {
  let root
  const at = new Date('2026-12-14T09:00:00.000Z')
  const now = () => at
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'dismiss-')) })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = () => path.join(root, 'data/applications/applications.json')
  const reload = (id) => JSON.parse(fs.readFileSync(file(), 'utf8')).applications[id]

  it('is an append-only event the server validates, and is still there after a reload; a new message starts a new cycle', async () => {
    const created = await store.createApplication(root, {
      requestId: crypto.randomUUID(), posting: { title: 'PM', company: 'Acme', description: 'x' },
      attempt: { channel: 'linkedin', appliedDate: '2026-11-20', cv: { kind: 'unknown' } },
    }, { now })
    const id = created.application.id
    const entry = nextAction(reload(id), '2026-12-14', settings)
    expect(entry).toMatchObject({ rule: 'N1', state: 'due' })
    const before = fs.readFileSync(file(), 'utf8')
    await expect(Promise.resolve().then(() => store.appendEvent(root, id, { type: 'nudge_dismissed', data: { rule: 'N1', anchor: 'nope:9' } }, { now }))).rejects.toThrow(/Unknown event/)
    expect(fs.readFileSync(file(), 'utf8')).toBe(before)
    await store.appendEvent(root, id, dismissEvent(entry), { now })
    const reloaded = reload(id)
    expect(reloaded.events.map((e) => e.type)).toEqual(['applied', 'nudge_dismissed'])
    expect(nudges(reloaded, '2026-12-14', settings).map((n) => n.rule)).not.toContain('N1')
    expect(nudges(reloaded, '2026-12-20', settings).map((n) => n.rule)).not.toContain('N1')
    // a message sent after it anchors a new cycle for the application: the dismissal does not block what comes next
    await store.appendEvent(root, id, { type: 'message_sent', date: '2026-12-14', data: { via: 'email' } }, { now })
    expect(nudges(reload(id), '2026-12-14', settings)).toEqual([])
    expect(nudges(reload(id), '2027-02-01', settings).map((n) => n.rule)).toContain('N2')
  })
})

describe('the thresholds are settings (owner decision 2026-12-14)', () => {
  it('default to 7 / 30 / 2, and a settings file without the keys reads the defaults and is valid', () => {
    expect(reminderDays({})).toEqual({ noReply: 7, ghost: 30, deadline: 2 })
    expect(reminderDays(defaultSettings())).toEqual(reminderDays({}))
    const old = defaultSettings()
    for (const key of Object.keys(DAY_SETTINGS)) delete old[key]
    expect(settingsProblem(old)).toBeNull()
    expect(reminderDays(old).ghost).toBe(30)
    expect(settingsProblem({ ...defaultSettings(), reminderGhostDays: 0 })).toMatch(/reminderGhostDays/)
  })
  it('nudges() reads them: the ghost suggestion waits for 30 days by default and follows a changed value', () => {
    const a = app('2026-11-10') // 34 days on 2026-12-14
    const young = app('2026-11-24') // 20 days
    expect(rules(a, '2026-12-14')).toContain('N2')
    expect(rules(young, '2026-12-14')).not.toContain('N2')
    expect(rules(young, '2026-12-14', { ...settings, reminderGhostDays: 20 })).toContain('N2')
  })
  it('the server saves a valid value, refuses the rest, and logs the change', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'days-'))
    try {
      const at = () => new Date('2026-12-14T09:00:00.000Z')
      for (const [key, bad] of [['reminderGhostDays', 366], ['reminderNoReplyDays', 3], ['reminderThankYouDays', 1], ['reminderDeadlineDays', 5], ['reminderNextStepsDays', 7], ['closedAfterDays', 1.5], ['reminderDeadlineDays', 31], ['reminderGhostDays', null], ['reminderRuleN9', 3]]) {
        await expect(Promise.resolve().then(() => store.changeSettings(root, { [key]: bad }, { now: at }))).rejects.toThrow()
      }
      const saved = await store.changeSettings(root, { reminderGhostDays: 45, closedAfterDays: 0 }, { now: at })
      expect(saved.settings).toMatchObject({ reminderGhostDays: 45, closedAfterDays: 0 })
      expect(saved.settings.changes.map((c) => [c.key, c.old, c.new])).toEqual([['closedAfterDays', 7, 0], ['reminderGhostDays', 30, 45]])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the two settings only (owner decision 2026-12-14)', () => {
  it('exactly closed days and ghost days are settings; no reply 7 and the deadline warning 2 are fixed', () => {
    expect(Object.keys(DAY_SETTINGS)).toEqual(['closedAfterDays', 'reminderGhostDays'])
    expect(reminderDays(settings)).toEqual({ noReply: 7, ghost: 30, deadline: 2 })
  })
  it('keys of the removed settings in a file are ignored: valid, not read, and not stripped by a later save', async () => {
    const old = { ...defaultSettings(), reminderNoReplyDays: 3, reminderDeadlineDays: 999, reminderThankYouDays: -4, reminderNextStepsDays: 'x' }
    expect(settingsProblem(old)).toBeNull()
    expect(reminderDays(old)).toEqual({ noReply: 7, ghost: 30, deadline: 2 })
    expect(rules(app('2026-12-10'), '2026-12-14', old)).toEqual([]) // 4 days: the old 3 does not apply
    expect(rules(app('2026-12-07'), '2026-12-14', old)).toEqual(['N1']) // 7 days: the fixed number
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oldkeys-'))
    try {
      const file = path.join(root, 'data/applications/settings.json')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(old), { mode: 0o600 })
      const before = fs.readFileSync(file, 'utf8')
      expect(store.readSettings(root).settings.reminderNoReplyDays).toBe(3) // reading does not rewrite
      expect(fs.readFileSync(file, 'utf8')).toBe(before)
      const saved = await store.changeSettings(root, { reminderGhostDays: 40 }, { now: () => new Date('2026-12-14T09:00:00.000Z') })
      expect(saved.settings).toMatchObject({ reminderGhostDays: 40, reminderNoReplyDays: 3, reminderThankYouDays: -4 })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the ghost suggestion is a button, never automatic (owner decision 2026-12-14)', () => {
  let root
  const at = new Date('2026-12-14T09:00:00.000Z')
  const now = () => at
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-')) })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = () => path.join(root, 'data/applications/applications.json')
  const reload = (id) => JSON.parse(fs.readFileSync(file(), 'utf8')).applications[id]

  it('shows after the threshold, writes nothing by itself, and writes Ghosted only on the click; then Closed follows the days setting', async () => {
    const { application } = await store.createApplication(root, {
      requestId: crypto.randomUUID(), posting: { title: 'PM', company: 'Acme', description: 'x' },
      attempt: { channel: 'linkedin', appliedDate: '2026-11-01', cv: { kind: 'unknown' } },
    }, { now })
    const id = application.id
    const entry = nextAction(reload(id), '2026-12-14', settings)
    expect(entry).toMatchObject({ rule: 'N1', ghostCheck: expect.any(String), ghostAnchor: `${id}:1` })
    // looking at it, over and over, writes nothing
    for (let i = 0; i < 3; i += 1) { nextAction(reload(id), '2026-12-14', settings); dueNow({ applications: { [id]: reload(id) } }, settings, '2026-12-14') }
    const before = fs.readFileSync(file(), 'utf8')
    expect(foldApplication(reload(id)).outcome).toBeNull()
    expect(ghostEvent()).toEqual({ type: 'outcome_set', data: { outcome: 'ghosted' } })
    expect(dismissGhostEvent(entry)).toEqual({ type: 'nudge_dismissed', data: { rule: 'N2', anchor: `${id}:1` } })
    expect(fs.readFileSync(file(), 'utf8')).toBe(before)
    // the click
    await store.appendEvent(root, id, ghostEvent(), { now })
    const folded = foldApplication(reload(id))
    expect(folded).toMatchObject({ outcome: 'ghosted', outcomeDate: '2026-12-14' })
    expect(nextAction(reload(id), '2026-12-14', settings)).toBeNull()
    const board = (day) => buildBoard({ applications: { [id]: reload(id) } }, settings, day)
    expect(board('2026-12-20').columns.find((c) => c.key === 'ghosted').cards).toHaveLength(1)
    expect(board('2026-12-21').closedList.map((c) => c.outcome)).toEqual(['ghosted'])
  })

  it('the ghost line can be dismissed on its own, and then does not come back for that silence', () => {
    const base = app('2026-11-01')
    const entry = nextAction(base, '2026-12-14', settings)
    const dismissed = { ...base, events: [...base.events, { id: `${base.id}:2`, seq: 2, type: 'nudge_dismissed', date: '2026-12-14', data: dismissGhostEvent(entry).data }] }
    expect(nextAction(dismissed, '2026-12-14', settings)).toMatchObject({ rule: 'N1' })
    expect(nextAction(dismissed, '2026-12-14', settings).ghostCheck).toBeUndefined()
  })
})

describe('the Job Details form and the interview time', () => {
  it('a stage move into an interview stage needs the time; an edit adds the new event first, then voids the old', () => {
    const a = app('2026-12-01')
    const draft = { ...draftFrom(a, settings), stage: 'interview', interviewAt: '' }
    expect(() => planSave(a, draft, withInterview)).toThrow(/interview date and time/)
    expect(planSave(a, { ...draft, interviewAt: '2026-12-10T10:00' }, withInterview)).toEqual([{ kind: 'move', body: { toStage: 'interview', interviewAt: '2026-12-10T10:00' } }])
    const inTech = app('2026-12-01', [
      { type: 'stage_changed', date: '2026-12-02', data: { stage: 'interview' } },
      { type: 'interview_set', date: '2026-12-02', data: { stage: 'interview', at: '2026-12-10T10:00' } }])
    const edit = planSave(inTech, { ...draftFrom(inTech, withInterview), interviewAt: '2026-12-11T11:00' }, withInterview)
    expect(edit.map((c) => c.event.type)).toEqual(['interview_set', 'event_voided'])
    expect(edit[1].event.data.eventId).toBe(`${inTech.id}:3`)
    expect(planSave(inTech, draftFrom(inTech, withInterview), withInterview)).toEqual([])
  })
})
