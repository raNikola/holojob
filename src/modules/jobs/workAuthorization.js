// Eligibility (python/job_scoring/eligibility.py): a state beside the score, never inside it. null = dormant (no authorized country in the profile).
export const ELIGIBILITY_LABELS = {
  authorized: 'Authorized',
  sponsorship_offered: 'Sponsorship offered',
  sponsorship_refused: 'Sponsorship refused',
  unknown: 'Unconfirmed',
}
// Badges that do not change a decision on a list row (owner decision 2026-12-01): they stay on Job Details, each with its reason, and leave the row.
export const isDetailOnlyBadge = (badge) => badge?.detailOnly === true
/** The badges a list row shows: every badge but the ones that live on Job Details only. */
export const rowBadgesOf = (badges) => (badges || []).filter((badge) => !isDetailOnlyBadge(badge))
const ELIGIBILITY_VARIANTS = { authorized: 'high', sponsorship_offered: 'high', sponsorship_refused: 'warn', unknown: 'medium' }

/** Hide-needs-visa filter: the ads whose eligibility is "Sponsorship refused". */
export const isBlockedByVisa = (job) => job?.eligibility?.state === 'sponsorship_refused'

const READ_BADGES = { insufficient_evidence: { label: 'Insufficient evidence', variant: 'medium', detailOnly: true } }

/** Text badges for one row: eligibility, read status, and the location state. Each says why in its tooltip. */
export function eligibilityBadges(job) {
  const out = []
  const blockers = job?.blockedBy || []
  if (blockers.length) out.push({ label: 'Blocked', variant: 'warn', reason: blockers.map((b) => b.text).join('. ') })
  // Step 2c: a required language the ad may ask for but that was not confirmed (no quote in the ad, or no declared language list). A flag, never Blocked.
  const unconfirmed = job?.languageState?.unconfirmed || []
  if (unconfirmed.length) out.push({ label: 'Language unconfirmed', variant: 'medium', detailOnly: true, reason: unconfirmed.map((u) => u.language).join(', ') })
  const eligibility = job?.eligibility
  if (eligibility?.state && ELIGIBILITY_LABELS[eligibility.state]) {
    out.push({ label: ELIGIBILITY_LABELS[eligibility.state], variant: ELIGIBILITY_VARIANTS[eligibility.state], reason: eligibility.reason || '', ...(eligibility.state === 'unknown' ? { detailOnly: true } : {}) })
  }
  const feasibility = feasibilityOf(job)
  if (feasibility) out.push({ ...FEASIBILITY_BADGES[feasibility.code], reason: feasibility.why })
  const read = READ_BADGES[job?.readStatus]
  if (read) out.push({ ...read, reason: (job.confidence?.reasons || []).join('. ') })
  if (job?.workAuthorization?.status === 'outside_allowed') {
    out.push({ label: 'Outside your places', variant: 'warn', reason: job.workAuthorization.reason || '' })
  } else if (job?.workAuthorization?.location?.flag) {
    // Remote or open to a region, but the ad never says where you may live: a flag, not a cap.
    out.push({ label: job.workAuthorization.location.flag, variant: 'medium', detailOnly: true, reason: job.workAuthorization.location.reason || '' })
  }
  return out
}

const norm = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

/** The board's own work mode first, the extracted one where the board left it unset ("unclear" is unknown), as location_match.job_work_mode. */
function workModeOf(job) {
  const board = norm(job?.workMode).replace(/[ -]/g, '_')
  if (board && board !== 'unclear' && board !== 'unknown') return board === 'on_site' ? 'onsite' : board
  const extracted = norm(job?.llmFacts?.workMode)
  return extracted === 'unclear' || extracted === 'unknown' ? '' : extracted
}

// Clear remote wording in the ad's own text (fix 4 of scoring 1.6; python/job_scoring/remote_text.py holds the same list): it wins over a structured field
// that says onsite or hybrid, because the structured field is a board default or a guess and the sentence is the ad. A negation just before it cancels it.
const CLEAR_REMOTE = [
  /\b(?:fully|100%|entirely|completely)[ -]remote\b/,
  /\bwork(?:ing)?\s+(?:remotely\s+)?from\s+anywhere\b/,
  /\bremote\s+from\s+anywhere\b/,
]
const REMOTE_NEGATION = /\b(?:not|no|never|isn't|aren't|non|without)\b[^.;\n]{0,25}$/
// A benefit or an allowance is not the job: "for fully remote workers we provide ...", "two weeks of 'Work from Anywhere' each year".
const PEOPLE_AFTER = /^\W{0,2}\s*(?:workers|employees|colleagues|staff|teammates|team\s+members|candidates|people|contractors)\b/
const ALLOWANCE_BEFORE = /\b(?:weeks?|days?|months?|benefits?|perks?|stipend|policy|programme?)\b[^.;\n]{0,25}$/
const ALLOWANCE_AFTER = /^\W{0,2}\s*(?:each|per|a|every)\s+(?:year|month|quarter)\b|^\W{0,2}\s*annually\b/

// The same ad text is read on every list request (the work mode of each row), and the regexes over a long description cost most of a warm request on the real list
// (measured 2026-12-10: about 6 s of 24 s over 12 requests). The answer depends on the text only, so it is held by the text, bounded.
const REMOTE_MEMO = new Map()
const REMOTE_MEMO_MAX = 60000

/** Forgets the held answers. The list route calls it when it builds a new index, so the ad texts of the old one are not kept alive beside the new ones. */
export function forgetClearRemoteText() {
  REMOTE_MEMO.clear()
}

/** The phrase of the ad text that says the job is fully remote, or null. Tags and case are ignored. */
export function clearRemoteText(description) {
  const key = String(description || '')
  if (REMOTE_MEMO.has(key)) return REMOTE_MEMO.get(key)
  const found = findClearRemote(key)
  if (REMOTE_MEMO.size >= REMOTE_MEMO_MAX) REMOTE_MEMO.clear()
  REMOTE_MEMO.set(key, found)
  return found
}

/** The same answer as `clearRemoteText` without the memo, which holds the text as its key: for a caller that keeps the answer itself (scripts/db/scored-slim.js). */
/** A name for the rule `findClearRemote` applies (its patterns and its function): a phrase kept under another name is not used, so a changed rule never serves an old answer. */
export const CLEAR_REMOTE_VERSION = (() => {
  const text = [...CLEAR_REMOTE, REMOTE_NEGATION, PEOPLE_AFTER, ALLOWANCE_BEFORE, ALLOWANCE_AFTER].map((re) => re.source).join('\n') + findClearRemote.toString()
  let h = 5381
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
})()
export const clearRemoteUncached = (description) => findClearRemote(String(description || ''))

/**
 * The clear-remote phrase of a row. A row of the server's slim list index carries it as `_clearRemote` (the phrase or null, worked out once from the ad text by
 * `clearRemoteText`, scripts/db/scored-slim.js) because the index does not hold the ad text; every other row is worked out from its own text. The same function either way.
 */
export const clearRemoteOf = (job) => (job?._clearRemote !== undefined ? job._clearRemote : clearRemoteText(job?.description))

function findClearRemote(description) {
  const text = String(description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/\u2019/g, "'").toLowerCase()
  for (const pattern of CLEAR_REMOTE) {
    for (const m of text.matchAll(new RegExp(pattern.source, 'g'))) {
      const before = text.slice(Math.max(0, m.index - 30), m.index)
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 30)
      if (!(REMOTE_NEGATION.test(before) || PEOPLE_AFTER.test(after) || ALLOWANCE_BEFORE.test(before) || ALLOWANCE_AFTER.test(after))) return m[0]
    }
  }
  return null
}

export const WORK_MODE_NOT_STATED = 'not_stated'
export const WORK_MODE_UNKNOWN = 'unknown' // the ad's read (`llmFacts`) is not on this row (the list's quick view carries none): nothing can be said

/**
 * The work mode the data or the ad actually states: 'remote', 'hybrid', 'onsite', or 'not_stated'. The board's `isRemote` is false by default, so false is no
 * statement; only a board work mode, the ad read's work mode (`llmFacts.workMode`, "unclear" is unknown), `isRemote === true` or clear remote wording in the ad
 * text say anything. Display and list order only (owner decision 2026-12-01: an ad that does not say is shown "Not stated", never "Remote: No").
 */
export function workModeStateOf(job) {
  if (job?.isRemote === true || clearRemoteOf(job)) return 'remote'
  const mode = workModeOf(job)
  if (mode === 'remote' || mode === 'hybrid' || mode === 'onsite') return mode
  if (mode) return mode
  const readOnRow = job?.llmFacts !== undefined || job?.aiEnrichment === 'missing' // an unread ad has no extracted mode to be missing
  return readOnRow ? WORK_MODE_NOT_STATED : WORK_MODE_UNKNOWN
}

// A remote ad that names no country, or names the world, Europe or Serbia, can be done from Serbia. "EU" does not: Serbia is not in it.
const REMOTE_OPEN = new Set(['WORLDWIDE', 'EUROPE', 'RS'])
const SERBIA = 'RS'

/**
 * The part of "Unconfirmed" that tells an ad the candidate can plausibly take from one that needs a work permit (owner decision 2026-11-18). Display and
 * list order only: it reads existing fields (remote eligibility, job country, the B2B / employer-of-record exception) and changes no score, band or
 * verdict. null for every state but Unconfirmed.
 * @returns {{ code: 'remote_feasible' | 'onsite_needs_authorization', why: string } | null}
 */
function feasibilityOf(job) {
  const eligibility = job?.eligibility
  if (eligibility?.state !== 'unknown') return null
  if (eligibility.b2b === true) return { code: 'remote_feasible', why: 'The ad also accepts B2B or contractor work.' }
  const facts = job?.llmFacts || {}
  if (String(facts.jobCountry || '').toUpperCase() === SERBIA) return { code: 'remote_feasible', why: 'The job is in Serbia.' }
  if (job?.isRemote === true || workModeOf(job) === 'remote' || clearRemoteOf(job)) {
    const allowed = (Array.isArray(facts.remoteEligibility) ? facts.remoteEligibility : []).map((c) => String(c).trim().toUpperCase()).filter(Boolean)
    if (!allowed.length) return { code: 'remote_feasible', why: 'Remote, and the ad names no country restriction.' }
    if (allowed.some((c) => REMOTE_OPEN.has(c))) return { code: 'remote_feasible', why: `Remote, open to ${allowed.join(', ')}.` }
    return { code: 'onsite_needs_authorization', why: `Remote, but limited to ${allowed.join(', ')}, which does not include Serbia.` }
  }
  // The ad and the board do not say whether it is remote: nothing here shows an office job (owner decision 2026-12-01).
  const stated = workModeStateOf(job)
  if (stated === WORK_MODE_UNKNOWN) return null // no claim either way without the ad's read
  if (stated === WORK_MODE_NOT_STATED) return { code: 'work_mode_not_stated', why: 'The ad does not state a work mode, so whether a work permit is needed is not clear.' }
  return { code: 'onsite_needs_authorization', why: 'Not remote: an office job outside Serbia needs a work permit the ad does not promise.' }
}

export const eligibilityFeasibility = (job) => feasibilityOf(job)?.code ?? null

const FEASIBILITY_BADGES = {
  remote_feasible: { label: 'Remote-feasible', variant: 'high' },
  onsite_needs_authorization: { label: 'Onsite, authorization needed', variant: 'warn' },
  work_mode_not_stated: { label: 'Work mode not stated', variant: 'medium', detailOnly: true },
}

/** For the list order: the ad can be taken from Serbia as it stands (authorized, sponsored, or an Unconfirmed ad that is remote-feasible). */
export function isRemoteFeasible(job) {
  const state = job?.eligibility?.state
  return state === 'authorized' || state === 'sponsorship_offered' || feasibilityOf(job)?.code === 'remote_feasible'
}

export const isCapReason = (reason) => reason.startsWith('Capped:')
