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
import { roundText } from './interviewRounds.js'
import { DEADLINE_WARNING_DAYS, NO_REPLY_DAYS } from './reminderConfig.js'
import { daySetting, isInterviewStage, workStages } from './stageRegistry.js'

/**
 * The calendar-day thresholds: no reply after applying and the deadline warning are fixed (`reminderConfig.js`); the silence before the
 * ghost suggestion is a setting (Settings > Applications; a file without it reads 30).
 */
export function reminderDays(settings) {
  return {
    noReply: NO_REPLY_DAYS,
    ghost: daySetting(settings, 'reminderGhostDays'),
    deadline: DEADLINE_WARNING_DAYS,
  }
}

/**
 * The order a nudge is picked in when several fire: the plan's (owner, 2026-10-28). N1 keeps firing while nothing happens, so
 * the 30-day ghost check (N2) would never be shown on its own; `nextAction` therefore adds it to the entry as `ghostCheck` (a
 * second line, no second task), and N2 is the entry itself only when nothing above it fires (e.g. N1 snoozed).
 */
export const NUDGE_PRIORITY = ['N0', 'N5', 'N1', 'N2']

export const NUDGE_LABELS = {
  N0: 'Follow-up due',
  N1: 'Send follow-up',
  N2: 'Consider marking as ghosted',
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
 * The activity that counts for the "no reply" (N1) and ghost (N2) reminders, one set for both (owner decision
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
  const r = { n1Broken: false, deadlines: [], appliedEventId: null, followUpEventId: null, lastActivity: null }
  for (const event of liveEvents(app)) {
    const data = event.data ?? {}
    if (event.type === 'applied') r.appliedEventId = event.id
    if (event.type === 'stage_changed') {
      for (const d of r.deadlines) if (rank(data.stage) > d.rank) d.passed = true
      stage = data.stage
    }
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

/** `now` is a local `YYYY-MM-DD` day, or a local `YYYY-MM-DDTHH:mm` when the time of day matters (an interview later today). */
const splitNow = (now) => ({ today: String(now).slice(0, 10), time: String(now).length >= 16 ? String(now).slice(11, 16) : null })

/**
 * The time of the LATEST interview round (by date and time, not the last one written) while it is still ahead, else null; only in the
 * Interview stage. With only a date given for `now`, a round today counts as past (no time to compare with).
 */
export function upcomingInterview(folded, settings, now) {
  if (folded.voided || folded.outcome || !folded.interviewAt || !isInterviewStage(settings, folded.stage)) return null
  const { today, time } = splitNow(now)
  const ahead = time ? folded.interviewAt > `${today}T${time}` : folded.interviewAt.slice(0, 10) > today
  return ahead ? folded.interviewAt : null
}

/**
 * Every nudge that fires for `app` at `now`, in `NUDGE_PRIORITY` order; none when it is closed, voided or reminders are off. While the
 * latest interview round is still ahead, N1 and N2 stay silent; the own follow-up date (N0) and deadlines (N5) do not.
 */
export function nudges(app, now, settings, folded = foldApplication(app)) {
  if (folded.voided || folded.outcome || settings?.followUpReminders === false) return []
  const { today } = splitNow(now)
  const roundAhead = Boolean(upcomingInterview(folded, settings, now))
  const { n1Broken, deadlines, appliedEventId, followUpEventId, lastActivity } = replay(app, settings)
  const days = reminderDays(settings)
  const found = []

  // N0 explicit follow-up date: wins over the computed ones. Only a date that is set and not done.
  if (folded.followUpDate && folded.followUpDate <= today) found.push(nudge('N0', NUDGE_LABELS.N0, folded.followUpDate, today, '', followUpEventId))

  // N5 deadlines: from `days.deadline` days before, until a later stage or an outcome follows. The latest deadline of each kind counts.
  for (const kind of ['assignment', 'offer']) {
    const d = deadlines.filter((x) => x.kind === kind).pop()
    if (d && !d.passed && daysBetween(today, d.dueDate) <= days.deadline) {
      found.push(nudge('N5', `${kind === 'assignment' ? 'Assignment due' : 'Offer deadline'} ${d.dueDate}`, d.dueDate, today, '', d.eventId))
    }
  }

  // The interview of the current stage: the day of its recorded time, else (a record from before the time was asked for) the day it moved here.
  const inInterview = isInterviewStage(settings, folded.stage)
  const interviewDay = inInterview ? (folded.interviewAt?.slice(0, 10) ?? null) : null
  const interviewId = inInterview ? folded.interviewEventId : null

  // Where the silence counts from: the latest of applying, the last activity (`ACTIVITY_EVENTS`, never a contact or a note) and a past
  // interview; on a tie the interview, then the activity. Its event is what N2 hangs on (a later one is a new cycle).
  const starts = []
  if (folded.appliedDate) starts.push({ date: folded.appliedDate, id: appliedEventId, rank: 0 })
  if (lastActivity) starts.push({ date: lastActivity.date, id: lastActivity.id, rank: 1 })
  if (interviewDay && interviewDay <= today) starts.push({ date: interviewDay, id: interviewId, rank: 2 })
  const base = starts.sort((x, y) => (x.date === y.date ? x.rank - y.rank : x.date < y.date ? -1 : 1)).pop() ?? null

  if (base && !roundAhead) {
    // N2 ghost check: no activity for `days.ghost` days in any open stage. A suggestion only (the button is the owner's click).
    const ghostOn = addDays(base.date, days.ghost)
    if (today >= ghostOn) found.push(nudge('N2', NUDGE_LABELS.N2, ghostOn, today, `No activity for ${daysBetween(base.date, today)} days`, base.id))
  }

  // N1 no reply: nothing in `ACTIVITY_EVENTS` has happened since applying (a migrated record without a date never fires it)
  if (!roundAhead && !n1Broken && folded.appliedDate && folded.stage === FIRST_STAGE) {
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
 * `{ state: 'due', ...nudge }` for the highest nudge; `{ state: 'upcoming', label: 'Next: [round] on [date time]' }` when nothing is due and a round is ahead; otherwise `{ state: 'waiting', label: 'Waiting for response', ... }`, muted,
 * never counted or listed as a task (`followUpDate` says when an explicit follow-up is planned).
 */
export function nextAction(app, now, settings, folded = foldApplication(app)) {
  if (folded.voided || folded.outcome) return null
  const found = nudges(app, now, settings, folded)
  const [first] = found
  if (first) {
    const ghost = found.find((n) => n.rule === 'N2')
    return { state: 'due', ...first, ...(ghost && first.rule !== 'N2' ? { ghostCheck: ghost.detail, ghostAnchor: ghost.anchor } : {}) }
  }
  // nothing is due and a round is ahead: say which (the soonest one), listed under Coming up, never counted, no controls
  const round = upcomingInterview(folded, settings, now) ? nextRound(folded, now) : null
  if (round) {
    return { state: 'upcoming', rule: null, kind: 'info', label: `Next: ${roundText(round)}`, when: 'soon', dueDate: round.at.slice(0, 10), daysOverdue: 0, interviewAt: round.at, roundId: round.id }
  }
  return { state: 'waiting', label: 'Waiting for response', followUpDate: folded.followUpDate ?? null }
}

/** The soonest round that is still ahead at `now` (a day-only `now` compares days). */
function nextRound(folded, now) {
  const { today, time } = splitNow(now)
  const ahead = (r) => (time ? r.at > `${today}T${time}` : r.at.slice(0, 10) > today)
  return folded.rounds.filter(ahead).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0] ?? null
}

const BY_WHEN = { overdue: 0, today: 1, soon: 2 }

/**
 * The Board's "Due now" list: one entry per open application whose next action is due. `overdue` (due date before today) and `today`
 * are the tasks; `suggestions` (N2) and `soon` (a deadline within two days) are listed apart. `count` is overdue + today, the badge.
 */
export function dueNow(store, settings, now) {
  const out = { overdue: [], today: [], soon: [], suggestions: [], count: 0 }
  for (const app of Object.values(store?.applications ?? {})) {
    const action = nextAction(app, now, settings)
    if (action?.state !== 'due' && action?.state !== 'upcoming') continue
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
 * N0 -> `follow_up_done`; N1 -> `message_sent` (the message actually sent; it is activity, so it restarts those clocks).
 * N2 (ghost suggestion) and N5 (a deadline) have no "done": they can be dismissed or snoozed.
 */
export function doneEvent(entry) {
  if (entry.rule === 'N0') return { type: 'follow_up_done', data: {} }
  if (entry.rule === 'N1') return { type: 'message_sent', data: { via: 'other' } }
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
