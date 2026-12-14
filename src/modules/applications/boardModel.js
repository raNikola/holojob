/**
 * The Kanban board of applications (docs/redesign/TRACKER_PLAN.md 3.2), as data. Pure: no I/O, no
 * clock (`today` is passed in). Cards come from the application store alone, never from the Jobs
 * list, so an application whose job left discovery still has its card.
 */

import { CLOSED_COLUMNS, FIRST_STAGE, OUTCOME_LABELS, OUTCOMES, UNFILED } from './applicationEnums.js'
import { daysBetween, daysInCurrentStage, foldApplication } from './foldApplication.js'
import { nextAction } from './nudges.js'
import { activeStages, boardColumn, closedAfterDays, isInterviewStage, labelFor, moveTargets } from './stageRegistry.js'
import { cleanRoundName } from './interviewRounds.js'
import { isInterviewAt } from './localDay.js'

/** Days in a non-closed stage after which a card is marked stale (display only). */
export const STALE_AFTER_DAYS = 14

/** The board's columns in order: Applied, the active work stages, Rejected, Ghosted. */
export function boardColumns(settings) {
  return [FIRST_STAGE, ...activeStages(settings).map((s) => s.key), ...CLOSED_COLUMNS].map((key) => ({
    key,
    label: labelFor(key, settings),
  }))
}

/**
 * Whether a Rejected or Ghosted application has stayed on the board long enough to be shown as Closed instead. Counted from the day of
 * the LAST OUTCOME CHANGE (`outcomeDate`: the latest `outcome_set`, so a reopen and a new outcome starts it again), never from the last
 * activity: a note, a contact or a History view cannot move it. A day on the board is the day of the outcome and the N-1 after it; it is
 * Closed from day N. Computed on every call, nothing is stored: raising N brings it back, an active outcome clears it.
 */
export function agedOut(folded, settings, today) {
  if (!folded.outcome) return false
  const days = daysBetween(folded.outcomeDate, today)
  // no usable date (not expected: every outcome_set has one) counts as long ago, as a backdated outcome does
  return days === null || days >= closedAfterDays(settings)
}

/**
 * @returns {{ columns: {key, label, cards: object[]}[], closedList: object[], closed: number, unfiled: number, total: number }}
 * `closedList` is every application that is on no column: the four outcomes that never have one (withdrawn, position closed, offer
 * declined, offer accepted) at once, Rejected and Ghosted once they are `agedOut`; newest closed first. `closed` is its length.
 * `unfiled` counts those on a retired or unknown stage. Voided applications appear nowhere.
 */
export function buildBoard(store, settings, now) {
  // `now` is a local day, or a local day and time (an interview later today is still ahead); the day counts below use the day
  const today = String(now).slice(0, 10)
  const columns = boardColumns(settings).map((c) => ({ ...c, cards: [] }))
  const byKey = new Map(columns.map((c) => [c.key, c]))
  const closedList = []
  let unfiled = 0
  let total = 0
  for (const app of Object.values(store?.applications ?? {})) {
    const folded = foldApplication(app)
    let column = boardColumn(folded, settings)
    if (column === null) continue
    total += 1
    if (CLOSED_COLUMNS.includes(column) && agedOut(folded, settings, today)) column = 'closed'
    if (column === 'closed') {
      closedList.push({
        appId: app.id,
        jobId: app.posting?.jobId ?? null,
        company: app.posting?.company || '',
        title: app.posting?.title || '',
        outcome: folded.outcome,
        outcomeLabel: OUTCOME_LABELS[folded.outcome] ?? folded.outcome,
        closedDate: folded.outcomeDate ?? null,
      })
    } else if (column === UNFILED) unfiled += 1
    else {
      const days = daysInCurrentStage(folded, today)
      byKey.get(column)?.cards.push({
        appId: app.id,
        jobId: app.posting?.jobId ?? null,
        company: app.posting?.company || '',
        title: app.posting?.title || '',
        column,
        days,
        // the derived next action (nudges.js); null on a closed card, wherever its column is
        next: nextAction(app, now, settings, folded),
        stale: !CLOSED_COLUMNS.includes(column) && days !== null && days > STALE_AFTER_DAYS,
      })
    }
  }
  // the longest wait first; a card with no known date goes last
  for (const column of columns) column.cards.sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || (a.appId < b.appId ? -1 : 1))
  closedList.sort((a, b) => (b.closedDate ?? '').localeCompare(a.closedDate ?? '') || (a.appId < b.appId ? -1 : 1))
  return { columns, closedList, closed: closedList.length, unfiled, total }
}

/** The "Move to" options for a card in `column`: every board column but its own. */
export function moveChoices(settings, column) {
  return moveTargets(settings).filter((key) => key !== column).map((key) => ({ value: key, label: labelFor(key, settings) }))
}

/**
 * What the card's Move dialog lists (owner brief 2026-12-14): the stages (Applied and the active work stages) and the outcomes, never the
 * column the card is in. Rejected and Ghosted are the move route's outcomes; the other four are set as an `outcome_set` event, which the
 * server accepts only on an open application, so a card already on Rejected or Ghosted is offered just the other of the two.
 * @returns {{ stages: {value, label}[], outcomes: {value, label}[] }}
 */
export function moveDialogChoices(settings, card) {
  const targets = moveChoices(settings, card.column)
  const open = !CLOSED_COLUMNS.includes(card.column)
  const others = open ? OUTCOMES.filter((o) => !CLOSED_COLUMNS.includes(o)).map((o) => ({ value: `outcome:${o}`, label: OUTCOME_LABELS[o] })) : []
  return {
    stages: targets.filter((o) => !CLOSED_COLUMNS.includes(o.value)),
    outcomes: [...targets.filter((o) => CLOSED_COLUMNS.includes(o.value)), ...others],
  }
}

/** Whether the Move dialog can be confirmed: a target is chosen, and a move into the Interview stage also has its round (name and date and time). */
export function moveDialogReady(settings, card, choice, round) {
  if (!choice) return false
  if (isInterviewStage(settings, choice) && card.column !== choice) return Boolean(cleanRoundName(round?.name)) && isInterviewAt(round?.at)
  return true
}

/** The write a confirmed Move dialog makes: a stage move (with its round for Interview) or a manual outcome event. */
export function moveDialogWrite(settings, card, choice, round) {
  if (choice.startsWith('outcome:')) return { kind: 'event', event: { type: 'outcome_set', data: { outcome: choice.slice(8) } } }
  const body = { toStage: choice }
  if (isInterviewStage(settings, choice) && card.column !== choice) {
    body.interviewName = cleanRoundName(round?.name)
    body.interviewAt = round?.at
  }
  return { kind: 'move', body }
}

/**
 * What dropping a card on a column does. Pure; the server stays the authority (it refuses a voided
 * application or an unknown stage), so a `move` here can still come back as an error on the card.
 * @returns {{ action: 'move', toStage: string } | { action: 'none', reason: 'busy' | 'tracking-off' | 'same-column' | 'not-a-target' }}
 */
export function dropDecision(settings, card, toColumn, { busy = false, trackingEnabled = true } = {}) {
  if (!trackingEnabled) return { action: 'none', reason: 'tracking-off' }
  if (busy) return { action: 'none', reason: 'busy' }
  if (!card || toColumn === card.column) return { action: 'none', reason: 'same-column' }
  if (!moveChoices(settings, card.column).some((o) => o.value === toColumn)) return { action: 'none', reason: 'not-a-target' }
  return { action: 'move', toStage: toColumn }
}

/** "1 unfiled", or '' when there is none. Closed applications have their own segment of the Board. */
export function boardFootnote({ unfiled }) {
  return unfiled ? `${unfiled} unfiled` : ''
}
