/**
 * The Job boards section of Settings > Sources: labels and the draft logic. Pure; the panel renders it.
 * The list of sources and which are opt-in come from the server (source_definitions.py), never from here.
 */

export const BOARD_LABELS = {
  jobspy: 'LinkedIn (JobDrop)',
  stapply: 'Stapply dataset',
  infostud: 'Infostud',
  workable: 'Workable',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  wellfound: 'Wellfound',
  remoteok: 'RemoteOK',
  yc: 'YC Work at a Startup',
  wwr: 'We Work Remotely',
  joberty: 'Joberty',
}

export const BOARD_SUBTEXT = {
  jobspy: 'LinkedIn search; the engine (JobDrop or JobSpy) is `linkedinEngine` in data/config/discovery.json',
  stapply: 'Open dataset of ATS and board ads (CC0), read in place, only ads the list does not hold',
  joberty: 'Serbian IT board · Product Management',
}

export const BOARD_HELP = {
  joberty: "Reads Joberty's public API (Product Management category). Their terms (sections 7 and 8) restrict commercial and unauthorized use; check them before enabling.",
}

export const CONSENT_LABEL = 'I have read the terms'

export function boardLabel(name) {
  return BOARD_LABELS[name] || name
}

/** { name: active } for every board, as the server holds them. A board with no `active` from the server counts as off. */
export function draftFrom(boards) {
  return Object.fromEntries((boards || []).map((b) => [b.name, b.active === true]))
}

const optInNames = (boards) => new Set((boards || []).filter((b) => b.optIn).map((b) => b.name))

/** Opt-in boards the draft switches on that the server has off: each needs the consent line. Other boards need none. */
export function turningOn(draft, boards) {
  const saved = draftFrom(boards)
  const optIn = optInNames(boards)
  return Object.keys(draft).filter((name) => optIn.has(name) && draft[name] && !saved[name])
}

/** The PUT body for what changed, or null when nothing did. */
export function changesFrom(draft, boards, consent = {}) {
  const saved = draftFrom(boards)
  const changed = Object.keys(draft).filter((name) => draft[name] !== saved[name])
  if (changed.length === 0) return null
  const optIn = optInNames(boards)
  return Object.fromEntries(changed.map((name) => [name, draft[name] && optIn.has(name)
    ? { active: true, consentAccepted: consent[name] === true }
    : { active: draft[name] }]))
}

export function canSave(draft, boards, consent = {}) {
  return changesFrom(draft, boards, consent) !== null && turningOn(draft, boards).every((name) => consent[name] === true)
}

function day(iso) {
  return iso ? String(iso).slice(0, 10) : ''
}

/** One line about an opt-in board's consent record, or '' before any. */
export function consentSummary(board) {
  if (!board?.consentAcceptedAt) return ''
  const parts = [`Terms accepted ${day(board.consentAcceptedAt)}`]
  if (board.migratedFrom) parts.push('moved from the old Jobs-screen checkbox')
  if (!board.active && board.disabledAt) parts.push(`switched off ${day(board.disabledAt)}`)
  return parts.join(' · ')
}
