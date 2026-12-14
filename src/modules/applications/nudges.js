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

import { FIRST_STAGE, NON_ACTIVITY_EVENTS } from './applicationEnums.js'
import { addDays, daysBetween, foldApplication, liveEvents } from './foldApplication.js'
import { workStages } from './stageRegistry.js'

/** Calendar-day thresholds (plan section 5). */
export const NUDGE_DAYS = {
  noReply: 7, // N1: the application was the last activity this long ago
  ghost: 21, // N2: no activity at all this long
  thankYouWindow: 1, // N3: a thank-you is asked for on the day of the interview stage and the day after
  stalledAfterInterview: 7, // N4
  deadlineLead: 2, // N5: shown this many days before the deadline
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

function nudge(rule, label, dueDate, today, detail = '') {
  const late = daysBetween(dueDate, today)
  return {
    rule,
    kind: SUGGESTIONS.has(rule) ? 'suggestion' : 'task',
    label,
    detail,
    dueDate,
    // overdue = the due date is before today; today is its own group; soon only for a deadline not yet reached (N5)
    when: late > 0 ? 'overdue' : late === 0 ? 'today' : 'soon',
    daysOverdue: Math.max(late, 0),
  }
}

/** What happened in the history that the folded state does not keep: message dates, activity after the application, deadlines. */
function replay(app, settings) {
  const order = [FIRST_STAGE, ...workStages(settings).map((s) => s.key)]
  const rank = (key) => order.indexOf(key)
  let stage = FIRST_STAGE
  let lastMessage = null
  let otherActivity = false
  const deadlines = []
  for (const event of liveEvents(app)) {
    const data = event.data ?? {}
    if (event.type === 'stage_changed') {
      for (const d of deadlines) if (rank(data.stage) > d.rank) d.passed = true
      stage = data.stage
    }
    if (event.type === 'message_sent' && event.date && (!lastMessage || event.date > lastMessage)) lastMessage = event.date
    if (event.type === 'assignment_due') deadlines.push({ kind: 'assignment', dueDate: data.dueDate, rank: rank(stage), passed: false })
    if (event.type === 'offer_deadline') deadlines.push({ kind: 'offer', dueDate: data.dueDate, rank: rank(stage), passed: false })
    if (event.type !== 'applied' && !NON_ACTIVITY_EVENTS.includes(event.type)) otherActivity = true
  }
  return { lastMessage, otherActivity, deadlines }
}

/** Every nudge that fires for `app` on `today`, in `NUDGE_PRIORITY` order; none when it is closed, voided or reminders are off. */
export function nudges(app, today, settings, folded = foldApplication(app)) {
  if (folded.voided || folded.outcome || settings?.followUpReminders === false) return []
  const { lastMessage, otherActivity, deadlines } = replay(app, settings)
  const interview = new Set(workStages(settings).filter((s) => s.interview).map((s) => s.key))
  const found = []

  // N0 explicit follow-up date: wins over the computed ones. Only a date that is set and not done.
  if (folded.followUpDate && folded.followUpDate <= today) found.push(nudge('N0', NUDGE_LABELS.N0, folded.followUpDate, today))

  // N5 deadlines: from two days before, until a later stage or an outcome follows. The latest deadline of each kind counts.
  for (const kind of ['assignment', 'offer']) {
    const d = deadlines.filter((x) => x.kind === kind).pop()
    if (d && !d.passed && daysBetween(today, d.dueDate) <= NUDGE_DAYS.deadlineLead) {
      found.push(nudge('N5', `${kind === 'assignment' ? 'Assignment due' : 'Offer deadline'} ${d.dueDate}`, d.dueDate, today))
    }
  }

  const last = [folded.lastActivityDate, folded.appliedDate].filter(Boolean).sort().pop() ?? null

  // N3 thank-you: in an interview stage, no message since the stage was entered, on that day and the next
  if (interview.has(folded.stage) && folded.stageSince && today <= addDays(folded.stageSince, NUDGE_DAYS.thankYouWindow)
    && !(lastMessage && lastMessage >= folded.stageSince)) {
    found.push(nudge('N3', NUDGE_LABELS.N3, folded.stageSince, today))
  }

  if (last) {
    // N2 ghost check: nothing at all for 21 days, in any open stage. A suggestion only.
    const ghostOn = addDays(last, NUDGE_DAYS.ghost)
    if (today >= ghostOn) found.push(nudge('N2', NUDGE_LABELS.N2, ghostOn, today, `No activity for ${daysBetween(last, today)} days`))
    // N4 stalled after an interview
    const stalledOn = addDays(last, NUDGE_DAYS.stalledAfterInterview)
    if (interview.has(folded.stage) && today >= stalledOn) found.push(nudge('N4', NUDGE_LABELS.N4, stalledOn, today, `No activity for ${daysBetween(last, today)} days`))
  }

  // N1 no reply: the application itself is the last activity (a migrated record without a date never fires it)
  if (!otherActivity && folded.appliedDate && folded.stage === FIRST_STAGE) {
    const noReplyOn = addDays(folded.appliedDate, NUDGE_DAYS.noReply)
    if (today >= noReplyOn) found.push(nudge('N1', NUDGE_LABELS.N1, noReplyOn, today, `No reply in ${daysBetween(folded.appliedDate, today)} days`))
  }

  const snoozed = (rule) => (folded.snoozed?.[rule] ?? '') > today
  return found
    .filter((n) => !snoozed(n.rule))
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
    return { state: 'due', ...first, ...(ghost && first.rule !== 'N2' ? { ghostCheck: ghost.detail } : {}) }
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
 * N0 -> `follow_up_done`; N1, N3, N4 -> `message_sent` (it is activity, so it restarts those clocks). N2 (ghost suggestion) and
 * N5 (a deadline) have no "done": N2 is only snoozed, N5 ends when a later stage or an outcome follows.
 */
export function doneEvent(entry) {
  if (entry.rule === 'N0') return { type: 'follow_up_done', data: {} }
  if (['N1', 'N3', 'N4'].includes(entry.rule)) return { type: 'message_sent', data: { via: 'other' } }
  return null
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
