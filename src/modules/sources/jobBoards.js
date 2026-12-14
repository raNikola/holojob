/**
 * The source switches of Sources > Performance (they were the Job boards section of Settings > Sources): labels, the draft logic and the rows. Pure; the screen renders it.
 * The list of sources and which are opt-in come from the server (source_definitions.py), never from here.
 */

export const BOARD_LABELS = {
  jobspy: 'LinkedIn',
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
  himalayas: 'Himalayas',
  workingnomads: 'Working Nomads',
  remotive: 'Remotive',
  jobicy: 'Jobicy',
  fourdayweek: '4 Day Week',
  solidjobs: 'solid.jobs',
  dou: 'DOU',
  djinni: 'Djinni',
  devitjobs: 'DevITjobs',
  landingjobs: 'Landing.jobs',
  jobtech: 'JobTech (Sweden)',
  recruitee: 'Recruitee',
  breezy: 'Breezy',
  bamboohr: 'BambooHR',
  pinpoint: 'Pinpoint',
  personio: 'Personio',
  teamtailor: 'Teamtailor',
}

export const BOARD_SUBTEXT = {
  remoteok: 'Remote jobs aggregator · off until you switch it on',
  wwr: 'Remote jobs aggregator · off until you switch it on',
  jobspy: 'LinkedIn search; the engine (JobDrop or JobSpy) is `linkedinEngine` in data/config/discovery.json',
  stapply: 'Open dataset of ATS and board ads (CC0), read in place, only ads the list does not hold',
  joberty: 'Serbian IT board · Product Management',
  himalayas: 'Remote jobs aggregator · off until you switch it on',
  workingnomads: 'Remote jobs aggregator · off until you switch it on',
  remotive: 'Remote software jobs · off until you switch it on',
  jobicy: 'Remote jobs feed · off until you switch it on',
  fourdayweek: 'Four-day-week jobs · off until you switch it on',
  solidjobs: 'Polish IT jobs · off until you switch it on',
  dou: 'Ukrainian IT jobs · off until you switch it on',
  djinni: 'Ukrainian IT jobs · off until you switch it on',
  devitjobs: 'German, UK and Dutch developer jobs · off until you switch it on',
  landingjobs: 'Portuguese and European tech jobs · off until you switch it on',
  jobtech: 'Swedish public job ads · off until you switch it on',
}

export const AGGREGATOR_HELP = 'A public feed, no key and no account; its terms allow personal use with a link back to the ad, which every ad keeps. It runs only once you switch it on; read Source performance (main menu) first to see what each source gave you.'

export const BOARD_HELP = {
  remoteok: AGGREGATOR_HELP,
  wwr: AGGREGATOR_HELP,
  himalayas: AGGREGATOR_HELP,
  workingnomads: AGGREGATOR_HELP,
  remotive: AGGREGATOR_HELP,
  jobicy: AGGREGATOR_HELP,
  fourdayweek: AGGREGATOR_HELP,
  solidjobs: AGGREGATOR_HELP,
  dou: AGGREGATOR_HELP,
  djinni: AGGREGATOR_HELP,
  devitjobs: AGGREGATOR_HELP,
  landingjobs: AGGREGATOR_HELP,
  jobtech: AGGREGATOR_HELP,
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

export const PERFORMANCE_COLUMNS = ['fetched', 'passedFilters', 'seen', 'ledgerAds', 'newUnique', 'duplicates', 'fit', 'inWindow', 'boards', 'saved', 'rejected', 'applied']

/** The periods of the "in period" columns, as the route takes them (`?days=`); `null` is all time. */
export const PERFORMANCE_PERIODS = [{ days: 7, label: 'Last 7 days' }, { days: 30, label: 'Last 30 days' }, { days: 90, label: 'Last 90 days' }, { days: null, label: 'All time' }]

/**
 * The column labels and their one-line definitions (owner brief 2026-12-14; the long form, with the source of the data and how it is computed, is in docs/DECISIONS.md).
 * `period` columns follow the period control; the others are all-time or as-of-now, which the label says.
 */
export function performanceColumnInfo(minFitScore) {
  const line = Number.isInteger(minFitScore) ? minFitScore : 'the line'
  return {
    fetched: { label: 'Total fetched', period: true, help: 'Ads the source returned in the runs of the period, before any filter. The same ad read in two runs counts twice.' },
    passedFilters: { label: 'Passed filters', period: true, help: 'Of those, the ads that passed the title, role and place filters, before duplicates are merged.' },
    seen: { label: 'Distinct postings seen', period: true, help: 'Different ads of this source seen at least once in the period. An ad read in several runs counts once.' },
    ledgerAds: { label: 'Ledger ads (all time)', period: false, help: 'Every ad the ledger holds whose first copy came from this source, whenever it was found.' },
    newUnique: { label: 'New unique ads', period: true, help: 'Ads of this source first seen in the period.' },
    duplicates: { label: 'Duplicates (all time)', period: false, help: 'Ads of this source that were merged into another source\'s copy of the same posting.' },
    fit: { label: `Fit ${line} or more`, period: false, help: `Ledger ads of this source with a stored JobOps score of ${line} or more (your current line), as of now. Not the same as being in the Recommended window.` },
    inWindow: { label: 'In the Recommended window', period: false, help: 'Ads of this source in the Jobs list\'s Recommended window right now (Saved and Keep ads take no place in it).' },
    boards: { label: 'Boards scanned', period: true, help: 'Company boards read in the period (job-board platforms only), from the run records.' },
    saved: { label: 'Saved', period: false, help: 'Ads of this source you have Saved (current status).' },
    rejected: { label: 'Rejected', period: false, help: 'Ads of this source you have Dismissed (current status).' },
    applied: { label: 'Applied', period: false, help: 'Ads of this source with an application that is not voided.' },
  }
}

/** A figure for the table: a number, or a dash where the source has none (a source that reads no boards, a window the list could not give). */
export const figureText = (value) => (Number.isInteger(value) ? String(value) : '—')

/** The board a performance row's source name stands for: the board's own name ("jobspy") or its label ("LinkedIn"), case ignored. Null when it is neither. */
export function boardOfSource(source, boards) {
  const name = String(source ?? '').trim().toLowerCase()
  return (boards || []).find((board) => board.name.toLowerCase() === name || boardLabel(board.name).toLowerCase() === name) ?? null
}

/**
 * The rows of Sources > Performance: one per source the run records and the ledger name (their figures, and the board's switch when the name is a board), then one for
 * every board that has not given anything yet (figures null, shown as a dash), so every switch is on the screen. `analytics` is `{ sources: [...] }` or null.
 */
export function performanceRows(analytics, boards) {
  const rows = []
  const used = new Set()
  for (const row of analytics?.sources ?? []) {
    const board = boardOfSource(row.source, boards)
    if (board) used.add(board.name)
    rows.push({ key: row.source, label: board ? boardLabel(board.name) : row.source, board, figures: row })
  }
  for (const board of [...(boards || [])].filter((b) => !used.has(b.name)).sort((a, b) => boardLabel(a.name).localeCompare(boardLabel(b.name)))) {
    rows.push({ key: `board:${board.name}`, label: boardLabel(board.name), board, figures: null })
  }
  return rows
}

/** The line under a source's name: the opt-in notice, or where the source stands in the standard run. */
export function boardSubtext(board, on) {
  if (!board) return ''
  if (board.optIn) return BOARD_SUBTEXT[board.name] || 'Opt-in'
  return !on ? 'Skipped by you' : board.inStandardRun ? 'In the standard run' : 'Not in the standard run'
}
