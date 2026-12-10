// What the watchlist screen says about a company's LinkedIn id and boards, in words (no ad text here, only codes the server stored).

const LINKEDIN_STATUS = {
  verified: (l) => `id ${l.id} (${l.displayName}), verified against ${l.jobsSeen} of its ads: used by Re-scrape`,
  unverified: (l) => `a company named like this exists (id ${l.id}) but none of its ads could be checked: not used`,
  mismatch: (l) => `the id ${l.id} found by name shows ads of another company: not used`,
  ambiguous: () => 'several companies carry this name: no id was chosen, nothing is searched',
  not_found: () => 'no company of this name was found: nothing is searched',
  rate_limited: () => 'LinkedIn answered 429 (too many requests): nothing was stored, look up again later',
  failed: () => 'LinkedIn could not be reached: nothing was stored',
}

/** One line about the LinkedIn id of a watched company. */
export function linkedinLine(company) {
  const l = company?.linkedin
  if (!l) return 'not looked up yet'
  return (LINKEDIN_STATUS[l.status] || (() => 'unknown state'))(l)
}

/** One line about the boards of a watched company: each board that answered, with whether its name matched the company. */
/** The two states of a board with no posting that are stored: the vendor says it exists (valid empty), or cannot tell (unverified). Not found is never stored. */
const EMPTY_NOTE = { valid_empty: ', empty but the vendor confirms the board exists', unverified: ', empty and the vendor cannot confirm it exists: unverified' }

export function boardLine(company) {
  if (!company?.resolvedAt) return 'not looked up yet'
  const boards = company.boards || []
  if (boards.length === 0) return 'none found under a name-derived slug (Greenhouse, Lever, Ashby)'
  return boards
    .map((b) => `${b.platform}/${b.slug} (${b.postings} postings${EMPTY_NOTE[b.emptyBoard] || ''}, ${b.nameMatch === true ? 'name matches' : b.nameMatch === false ? 'name differs: check it' : 'name not confirmed'})`)
    .join('; ')
}

// Source health (python/job_discovery/board_health.py). Quiet and Failed are different things and are never worded alike:
// Quiet = the board answers but has held no posting for 14 days; Failed = it could not be read on two checks in a row.
const HEALTH = {
  ok: { label: 'OK', variant: 'high' },
  quiet: { label: 'Quiet', variant: 'medium' },
  failing: { label: 'Failing', variant: 'medium' },
  failed: { label: 'Failed', variant: 'warn' },
  unchecked: { label: 'Not checked', variant: 'low' },
  no_boards: { label: 'No board', variant: 'low' },
}

const HEALTH_HELP = {
  ok: 'Answers, and has postings.',
  quiet: 'Answers, but has held no posting for 14 days. Nothing is broken.',
  failing: 'The last check failed. One more failed check marks it Failed.',
  failed: 'The last two checks failed. The board cannot be read.',
  unchecked: 'Not read yet. Re-probe, or the next Re-scrape.',
  no_boards: 'No ATS board found for this company. LinkedIn is searched if an id was verified.',
}

export const healthOf = (company) => HEALTH[company?.health?.state] || HEALTH.unchecked
export const healthHelp = (company) => HEALTH_HELP[company?.health?.state] || HEALTH_HELP.unchecked

const STATUS_WORDS = {
  ok: 'answered',
  slug_gone: 'board not found (404)',
  auth: 'board is gated (401/403)',
  rate_limit: 'rate-limited (429)',
  server: 'vendor error (5xx)',
  network: 'unreachable',
  bad_payload: 'answer unreadable',
  demo: "the vendor's shared demo board",
  unknown: 'unknown error',
}
export const statusWord = (status) => STATUS_WORDS[status] || '—'

const STATE_WORDS = {
  added: 'added',
  board_added: 'board added to a company already watched',
  exists: 'already watched',
  unreachable: 'not added',
  unresolved: 'not added',
  not_a_board: 'not added',
  limit: 'not added',
}

/** One line per outcome of a pasted link or a starter-pack company: what happened and why. Every row that was not added says why. */
export function resultLine(row) {
  const who = row.name ? `${row.name} (${row.platform}/${row.slug})` : row.platform ? `${row.platform}/${row.slug}` : row.link
  const word = STATE_WORDS[row.state] || row.state
  const plain = row.state === 'added' || row.state === 'board_added' ? ` — ${row.postings} postings${EMPTY_NOTE[row.verdict] || ''}` : ''
  return `${who}: ${word}${plain}${row.reason ? ` — ${row.reason}` : ''}`
}

/** "2026-12-10" of an ISO moment, or a dash. */
export const dayOf = (iso) => (typeof iso === 'string' && iso.length >= 10 ? iso.slice(0, 10) : '—')
