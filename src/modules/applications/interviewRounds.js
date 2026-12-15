/**
 * Interview rounds (owner decision 2026-12-14). A round is an `interview_set { stage, at, name }` event: a name and the exact local
 * date and time, nothing else. There is no interview record, calendar entry or Google Calendar event, and no logic of its own: the
 * reminder rules read the date and time of the latest round (`nudges.js`). Pure.
 */

import { isInterviewAt } from './localDay.js'

/** The names the dropdown offers; "Custom" opens a text box for a free name. */
export const ROUND_NAMES = ['HR/Recruiter', 'Technical', 'Assignment', 'CTO/CEO', 'Lead/Head']
export const CUSTOM_ROUND = 'Custom'
export const MAX_ROUND_NAME = 60

/** The name as stored: trimmed free text of 1..MAX_ROUND_NAME characters without control characters, or null when it is not one. */
export function cleanRoundName(raw) {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > MAX_ROUND_NAME || /[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

/** The dropdown value of a stored name: the name itself when it is one of the offered ones, `Custom` for any other text, '' for none. */
export const roundChoice = (name) => (!name ? '' : ROUND_NAMES.includes(name) ? name : CUSTOM_ROUND)

/** Whether a round is complete: a usable name and an exact date and time. The one check behind the round dialog and the Move dialog. */
export const roundIsComplete = (round) => Boolean(cleanRoundName(round.name)) && isInterviewAt(round.at)

/** "Technical on 2026-12-20 14:30". A round stored before names existed has none: it reads "Interview". */
export const roundText = (round) => `${round.name || 'Interview'} on ${round.at.slice(0, 10)} ${round.at.slice(11, 16)}`
