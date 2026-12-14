/**
 * The follow-up email notice (owner decision 2026-12-14). When the owner sets the outcome Ghosted, Rejected or Position closed by hand,
 * a dismissible message suggests a short follow-up email before closing it out. It writes nothing, has no setting, and is decided from the
 * server's answer to the write: a failed save has no answer, and the automatic move to Closed (a day count, no write) never asks.
 * Withdrawn, Offer declined and Offer accepted do not show it.
 */

export const FOLLOW_UP_NOTICE = 'Consider sending a short follow-up email before closing this out'
export const NOTICE_OUTCOMES = ['ghosted', 'rejected', 'position_closed']

/** Whether the answers of the saved writes (`{ event }` of an event, `{ events }` of a move) include a manually set outcome of the notice. */
export function followUpNoticeFor(results) {
  return (results ?? []).some((result) => [...(result?.events ?? []), ...(result?.event ? [result.event] : [])]
    .some((e) => e.type === 'outcome_set' && NOTICE_OUTCOMES.includes(e.data?.outcome)))
}
