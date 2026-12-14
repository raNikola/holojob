/**
 * The next action of an application, derived from its history (docs/redesign/TRACKER_PLAN.md section 5; rules N0-N5 and their
 * thresholds are the owner's decision of 2026-10-28). Pure: no I/O, no clock (`today` is passed in), no events written. There is no
 * stored "next action" and no manual override: it is recomputed from the events every time, so it cannot drift from them.
 *
 * - `nudges()` is every rule that fires now; `nextAction()` is the one the application shows.
 * - "Waiting for response" is a state, never a task.
 * - A closed (an outcome is set) or voided application has no nudge and no next action, whichever board column it still shows in.
 * - Nothing here ever sets an outcome: the ghost rule (N2) only suggests.
 */

import { FIRST_STAGE } from './applicationEnums.js'
import { addDays, daysBetween, foldApplication, liveEvents } from './foldApplication.js'
import { daySetting, workStages } from './stageRegistry.js'

/**
 * The calendar-day thresholds, read from the tracker settings (Settings > Applications; the plan's numbers are only the defaults, and a
 * settings file without the keys reads them): no reply after applying, silence before the ghost suggestion, the thank-you after an
 * interview, next steps after an interview, and how many days before a deadline it is warned about.
 */
export function reminderDays(settings) {
  return {
    noReply: daySetting(settings, 'reminderNoReplyDays'),
    ghost: daySetting(settings, 'reminderGhostDays'),
    thankYou: daySetting(settings, 'reminderThankYouDays'),
    nextSteps: daySetting(settings, 'reminderNextStepsDays'),
    deadline: daySetting(settings, 'reminderDeadlineDays'),
  }
}

/**
 * The order a nudge is picked in when several fire: the plan's (owner, 2026-10-28). N1 and N4 keep firing while nothing happens, so
 * the 21-day ghost check (N2) would never be shown on its own; `nextAction` therefore adds it to the entry as `ghostCheck` (a
 * second line, no second task), and N2 is the entry itself only when nothing above it fires (e.g. N1 snoozed).
 */
export const NUDGE_PRIORITY = ['N0', 'N5', 'N3', 'N4', 'N1', 'N2']

export const NUDGE_LABELS = {
  N0: 'Follow-up due',
  N1: 'Send follow-up',
  N2: 'Consider marking as ghosted',
  N3: 'Send a thank-you',
  N4: 'Ask about next steps',
}

/** Rules whose nudge is a suggestion to think about, not a task: it is listed apart and is not in the Due now count. */
const SUGGESTIONS = new Set(['N2'])

function nudge(rule, label, dueDate, today, detail = '', anchor = null) {
  const late = daysBetween(dueDate, today)
  return {
    rule,
    kind: SUGGESTIONS.has(rule) ? 'suggestion' : 'task',
    label,
    detail,
    anchor,
    dueDate,
    // overdue = the due date is before today; today is its own group; soon only for a deadline not yet reached (N5)
    when: late > 0 ? 'overdue' : late === 0 ? 'today' : 'soon',
    daysOverdue: Math.max(late, 0),
  }
}

/**
 * The activity that counts for the "no reply" (N1), ghost (N2) and next-steps (N4) reminders, one set for all three (owner decision
 * 2026-12-14): a message sent or received, a stage change (an interview is one), an outcome change, and a manually set follow-up date
 * (N0 takes over from there). Adding or editing a contact or a note, a recorded CV, a corrected applied date, an interview time, a
 * snooze and a dismissal never count.
 */
export const ACTIVITY_EVENTS = ['message_sent', 'reply_received', 'stage_changed', 'outcome_set', 'outcome_cleared', 'follow_up_set']

/**
 * What happened in the history that the folded state does not keep: message dates, whether N1 was broken, deadlines, and the ids of the
 * events each nudge hangs on (its `anchor`: a dismissal names it, so a new anchoring event starts a new cycle).
 */
function replay(app, settings) {
  const order = [FIRST_STAGE, ...workStages(settings).map((s) => s.key)]
  const rank = (key) => order.indexOf(key)
  let stage = FIRST_STAGE
  const r = { lastMessage: null, n1Broken: false, deadlines: [], appliedEventId: null, followUpEventId: null, stageEventId: null, lastActivity: null }
  for (const event of liveEvents(app)) {
    const data = event.data ?? {}
    if (event.type === 'applied') r.appliedEventId = event.id
    if (event.type === 'stage_changed') {
      for (const d of r.deadlines) if (rank(data.stage) > d.rank) d.passed = true
      stage = data.stage
      r.stageEventId = event.id
    }
    if (event.type === 'message_sent' && event.date && (!r.lastMessage || event.date > r.lastMessage)) r.lastMessage = event.date
    if (event.type === 'follow_up_set') r.followUpEventId = event.id
    if (event.type === 'follow_up_done') r.followUpEventId = null
    if (event.type === 'assignment_due') r.deadlines.push({ kind: 'assignment', dueDate: data.dueDate, rank: rank(stage), passed: false, eventId: event.id })
    if (event.type === 'offer_deadline') r.deadlines.push({ kind: 'offer', dueDate: data.dueDate, rank: rank(stage), passed: false, eventId: event.id })
    if (ACTIVITY_EVENTS.includes(event.type)) {
      r.n1Broken = true
      if (event.date && (!r.lastActivity || event.date >= r.lastActivity.date)) r.lastActivity = { date: event.date, id: event.id }
    }
  }
  return r
}

/** Every nudge that fires for `app` on `today`, in `NUDGE_PRIORITY` order; none when it is closed, voided or reminders are off. */
export function nudges(app, today, settings, folded = foldApplication(app)) {
  if (folded.voided || folded.outcome || settings?.followUpReminders === false) return []
  const { lastMessage, n1Broken, deadlines, appliedEventId, followUpEventId, stageEventId, lastActivity } = replay(app, settings)
  const days = reminderDays(settings)
  const interview = new Set(workStages(settings).filter((s) => s.interview).map((s) => s.key))
  const found = []

  // N0 explicit follow-up date: wins over the computed ones. Only a date that is set and not done.
  if (folded.followUpDate && folded.followUpDate <= today) found.push(nudge('N0', NUDGE_LABELS.N0, folded.followUpDate, today, '', followUpEventId))

  // N5 deadlines: from two days before, until a later stage or an outcome follows. The latest deadline of each kind counts.
  for (const kind of ['assignment', 'offer']) {
    const d = deadlines.filter((x) => x.kind === kind).pop()
    if (d && !d.passed && daysBetween(today, d.dueDate) <= days.deadline) {
      found.push(nudge('N5', `${kind === 'assignment' ? 'Assignment due' : 'Offer deadline'} ${d.dueDate}`, d.dueDate, today, '', d.eventId))
    }
  }

  // the last activity (`ACTIVITY_EVENTS`, not the folded one, which also counts contacts) and the event it is; the application itself when nothing came after it
  const last = [lastActivity?.date, folded.appliedDate].filter(Boolean).sort().pop() ?? null
  const lastId = lastActivity && lastActivity.date >= (folded.appliedDate ?? '') ? lastActivity.id : appliedEventId

  // N3 thank-you: in an interview stage, no message since the stage was entered, on that day and the next
  if (interview.has(folded.stage) && folded.stageSince && today <= addDays(folded.stageSince, days.thankYou)
    && !(lastMessage && lastMessage >= folded.stageSince)) {
    found.push(nudge('N3', NUDGE_LABELS.N3, folded.stageSince, today, '', stageEventId))
  }

  if (last) {
    // N2 ghost check: nothing at all for 21 days, in any open stage. A suggestion only.
    const ghostOn = addDays(last, days.ghost)
    if (today >= ghostOn) found.push(nudge('N2', NUDGE_LABELS.N2, ghostOn, today, `No activity for ${daysBetween(last, today)} days`, lastId))
    // N4 stalled after an interview
    const stalledOn = addDays(last, days.nextSteps)
    if (interview.has(folded.stage) && today >= stalledOn) found.push(nudge('N4', NUDGE_LABELS.N4, stalledOn, today, `No activity for ${daysBetween(last, today)} days`, lastId))
  }

  // N1 no reply: nothing in `ACTIVITY_EVENTS` has happened since applying (a migrated record without a date never fires it)
  if (!n1Broken && folded.appliedDate && folded.stage === FIRST_STAGE) {
    const noReplyOn = addDays(folded.appliedDate, days.noReply)
    if (today >= noReplyOn) found.push(nudge('N1', NUDGE_LABELS.N1, noReplyOn, today, `No reply in ${daysBetween(folded.appliedDate, today)} days`, appliedEventId))
  }

  const snoozed = (rule) => (folded.snoozed?.[rule] ?? '') > today
  // a dismissal is for one nudge instance: the rule on the event it hangs on. A new anchoring event is a new instance.
  const dismissed = (n) => (folded.dismissed ?? []).some((d) => d.rule === n.rule && d.anchor === n.anchor)
  return found
    .filter((n) => !snoozed(n.rule) && !dismissed(n))
    .sort((a, b) => NUDGE_PRIORITY.indexOf(a.rule) - NUDGE_PRIORITY.indexOf(b.rule))
}

/**
 * The one thing to do next, or the state of waiting. `null` for a closed or voided application.
 * `{ state: 'due', ...nudge }` for the highest nudge; otherwise `{ state: 'waiting', label: 'Waiting for response', ... }`, muted,
 * never counted or listed as a task (`followUpDate` says when an explicit follow-up is planned).
 */
export function nextAction(app, today, settings, folded = foldApplication(app)) {
  if (folded.voided || folded.outcome) return null
  const found = nudges(app, today, settings, folded)
  const [first] = found
  if (first) {
    const ghost = found.find((n) => n.rule === 'N2')
    return { state: 'due', ...first, ...(ghost && first.rule !== 'N2' ? { ghostCheck: ghost.detail, ghostAnchor: ghost.anchor } : {}) }
  }
  return { state: 'waiting', label: 'Waiting for response', followUpDate: folded.followUpDate ?? null }
}

const BY_WHEN = { overdue: 0, today: 1, soon: 2 }

/**
 * The Board's "Due now" list: one entry per open application whose next action is due. `overdue` (due date before today) and `today`
 * are the tasks; `suggestions` (N2) and `soon` (a deadline within two days) are listed apart. `count` is overdue + today, the badge.
 */
export function dueNow(store, settings, today) {
  const out = { overdue: [], today: [], soon: [], suggestions: [], count: 0 }
  for (const app of Object.values(store?.applications ?? {})) {
    const action = nextAction(app, today, settings)
    if (action?.state !== 'due') continue
    const entry = { appId: app.id, jobId: app.posting?.jobId ?? null, company: app.posting?.company ?? '', title: app.posting?.title ?? '', ...action }
    if (action.kind === 'suggestion') out.suggestions.push(entry)
    else out[action.when].push(entry)
  }
  const byDate = (a, b) => BY_WHEN[a.when] - BY_WHEN[b.when] || b.daysOverdue - a.daysOverdue || (a.appId < b.appId ? -1 : 1)
  for (const key of ['overdue', 'today', 'soon', 'suggestions']) out[key].sort(byDate)
  out.count = out.overdue.length + out.today.length
  return out
}

/**
 * The event that marks a due entry done, or null when the rule has none. Each is an ordinary event, so the next action is recomputed:
 * N0 -> `follow_up_done`; N1, N3, N4 -> `message_sent` (the message actually sent; it is activity, so it restarts those clocks).
 * N2 (ghost suggestion) and N5 (a deadline) have no "done": they can be dismissed or snoozed.
 */
export function doneEvent(entry) {
  if (entry.rule === 'N0') return { type: 'follow_up_done', data: {} }
  if (['N1', 'N3', 'N4'].includes(entry.rule)) return { type: 'message_sent', data: { via: 'other' } }
  return null
}

/** The button words of `doneEvent`: "Sent" when a message goes out (it is recorded as one), "Done" for the follow-up date. */
export const doneLabel = (entry) => (entry.rule === 'N0' ? 'Done' : 'Sent')

/**
 * "Not needed": the reminder is dismissed and NO communication event is recorded. It is a `nudge_dismissed {rule, anchor}` event, where
 * `anchor` is the id of the event the nudge hangs on (`nudges()` names it), so it hides that one instance for good, across reloads, and a
 * new anchoring event (a message, a new follow-up date, a stage change) starts a new cycle. Not activity: it moves no other clock.
 */
export function dismissEvent(entry) {
  if (!entry.anchor) return null
  return { type: 'nudge_dismissed', data: { rule: entry.rule, anchor: entry.anchor } }
}

/**
 * The event that hides an entry until `until` (YYYY-MM-DD, after `today`). N0 is rescheduled (`follow_up_set` with the new date,
 * so the follow-up date shown in Job Details moves too); the computed rules get `nudge_snoozed`, which is not activity.
 */
export function snoozeEvent(entry, until, today) {
  if (!until || until <= today) return null
  if (entry.rule === 'N0') return { type: 'follow_up_set', data: { dueDate: until } }
  return { type: 'nudge_snoozed', data: { rule: entry.rule, until } }
}

/**
 * "Mark as ghosted": the Ghosted outcome, as an ordinary `outcome_set`. Only the owner's click on the button sends it; `nudges()` and
 * `nextAction()` never write anything. After it the Closed rule applies (`closedAfterDays` from this outcome change).
 */
export const ghostEvent = () => ({ type: 'outcome_set', data: { outcome: 'ghosted' } })

/** "Not needed" for the ghost line that rides on another entry: the same dismissal, anchored where the ghost check hangs. */
export const dismissGhostEvent = (entry) => (entry.ghostAnchor ? { type: 'nudge_dismissed', data: { rule: 'N2', anchor: entry.ghostAnchor } } : null)
