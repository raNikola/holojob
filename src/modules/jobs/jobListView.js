// What the Jobs screen does with the two lists of `allAds.js` (slice S5e3c): the class and 14-day filters of All, the row's badges and
// what may be done with a row, and the notices. Pure, and nothing here writes anywhere. The controls behind it live in React state
// only: they are not in `state.filters`, so changing one saves nothing.
import { isRecommended, validFitLine } from './fitTier.js'
import { compareDefault } from './jobTableModel.js'
import { MATCH_VIEWS, hasMatches, matchBandOf } from './qualification.js'
import { isClosedAd } from './jobHistory.js'
import { classLabel, seenRecently } from './allAds.js'
import { historyBadges } from './jobHistory.js'
import { filterJobs } from './jobFilters.js'

/** The nine classes of the route, and one label for display only: a stored row the route does not hold has no class. */
export const SAVED_IN_BROWSER = 'saved_in_browser'
export const CLASS_FILTERS = ['found', 'held', 'absent', 'closed', 'older_key', 'stale', 'filtered', 'filtered_incomplete', 'unclassified', SAVED_IN_BROWSER]
export const SERVER_ONLY_NOTE = 'Press Keep this ad first'
export const KEEP_FIRST_NOTE = 'This ad is not saved in this browser. AI tools, outreach, document generation and status changes need it saved: press Keep this ad first. Mark Applied works without it.'
export const ALL_SEARCH_NOTE = 'In History, search matches title, company, source and reason. It does not match the ad text of rows not saved in this browser.'
export const INCOMPLETE_FILTERED = 'This list is incomplete: filtered ads could not be read'
export const INCOMPLETE_ROUTE = 'This list is incomplete: the full list could not be loaded, so only rows saved in this browser are shown'
export const EXPORT_NOTE = 'Export covers rows saved in this browser only, not the rows only the server holds'

const displayClass = (row) => row.class ?? SAVED_IN_BROWSER
const FILTER_LABELS = { found: 'Found', [SAVED_IN_BROWSER]: 'Saved in this browser' }

export function classFilterLabel(key) {
  return FILTER_LABELS[key] ?? classLabel({ class: key })
}

/** Each class filter with how many rows of `rows` it holds. All ten are always offered, so a class with none says so. */
export function classOptions(rows) {
  const counts = new Map()
  for (const row of rows) counts.set(displayClass(row), (counts.get(displayClass(row)) ?? 0) + 1)
  return CLASS_FILTERS.map((value) => ({ value, label: classFilterLabel(value), count: counts.get(value) ?? 0 }))
}

/** All's own filters. `classes` empty means every class. `recent` keeps rows seen in the `windowDays` (the Settings period) before `reference`; hand-entered rows have no sighting. */
export function applyAllControls(rows, { classes = new Set(), recent = false, reference, windowDays = null }) {
  return rows.filter((row) => (!classes.size || classes.has(displayClass(row))) && (!recent || seenRecently(row.lastSeen, reference, windowDays)))
}

/**
 * The existing filters over a composed list. Show off-list has no job here, since the two lists already decide that. Hide no longer
 * listed reads the route's class when a row has one: the stored `isClosed` may be older.
 */
export function filterComposed(rows, filters, options) {
  const open = filters?.hideNoLongerListed ? rows.filter((row) => (row.class ? row.class !== 'closed' : row.isClosed !== true)) : rows
  const filtered = filterJobs(open, { ...filters, showOffList: true, hideNoLongerListed: false }, options)
  return fitViewCut(filtered, filters?.fitView, options?.minFitScore)
}

/**
 * At most `target` of the matched ads, the first in the list's own default order, so no ad is cut while a lower one stays. Saved, applied and Keep ads are never dropped and
 * take no place. No target (Settings not read, or 0): all of them.
 */
function capToTarget(rows, target) {
  if (!Number.isInteger(target) || target < 1) return rows
  const others = rows.filter((row) => row.protectedAd !== true)
  if (others.length <= target) return rows
  const kept = new Set([...others].sort(compareDefault).slice(0, target))
  return rows.filter((row) => row.protectedAd === true || kept.has(row))
}

/**
 * The fit view. 'recommended' is the main list: once ads are matched against the profile (`matching`), the open ads at the lower match threshold and more, at most `target`
 * (owner spec 2026-12-08); before that, the ads at or above Settings minFitScore that are not Blocked (owner decision 2026-12-01). 'high', 'unclear' and
 * 'low' are the open ads of that band. Anything else keeps every row. Without a valid minimum and nothing matched nothing is cut, so no ad is dropped on a
 * guessed line; `fitViewApplies` says whether it was. `matching` is a fact of the whole list, so a search cannot switch the rule.
 */
export function fitViewCut(rows, fitView, minFitScore, { matching = hasMatches(rows), target = null } = {}) {
  if (!fitViewApplies(fitView, minFitScore, matching)) return rows
  const open = (row) => !isClosedAd(row) && row.rankExcluded !== true
  if (MATCH_VIEWS.includes(fitView)) return rows.filter((row) => open(row) && matchBandOf(row) === fitView)
  if (!matching) return rows.filter((row) => isRecommended(row, minFitScore))
  return capToTarget(rows.filter((row) => open(row) && ['high', 'main'].includes(matchBandOf(row))), target)
}

export const fitViewApplies = (fitView, line, matching = false) => MATCH_VIEWS.includes(fitView) || (fitView === 'recommended' && (matching || validFitLine(line) !== null))

/** What may be done with a row: `stored` as ever, `server` only looked at for now, `filtered` a link and Add job. */
export function rowKind(row) {
  if (!row?.serverOnly) return 'stored'
  return row.from === 'filtered' ? 'filtered' : 'server'
}

/**
 * The rows bulk actions can reach: stored ones, and with `serverTriage` (the server's list is on) the rows only the server holds too: their status
 * is written to the server's job state, as a single row's is. A filtered-out ad is a link only and is never selectable.
 */
export const selectableIds = (rows, serverTriage = false) => rows.filter((row) => rowKind(row) === 'stored' || (serverTriage && rowKind(row) === 'server')).map((row) => row.jobId)

/**
 * The badges of a row in a composed list. The class says where it stands; `isClosed` and `isAbsent` on a stored row may be older and
 * are not read. "Just found" stays, on a row the latest run has seen.
 */
export function classBadges(row) {
  const label = classLabel(row)
  const badges = label ? [{ label, variant: 'low', reason: row.reason ?? '', ...(row.class === 'absent' || row.class === 'stale' ? { detailOnly: true } : {}) }] : []
  if (row.appliedOtherCopy) badges.push({ label: 'Applied to another copy', variant: 'medium', reason: 'You have an application on another listing of this ad.' })
  const seenNow = row.class === 'found' || row.class === 'held' || !row.class
  return seenNow ? [...badges, ...historyBadges({ isNew: row.isNew, firstSeen: row.firstSeen })] : badges
}

/** The notices above the list, each `{ kind, text, retry? }`. A list that is not whole never goes without saying so. */
export function listNotices({ mode, status, error, meta, rows, copies, hasServerOnly, unlisted = 0 }) {
  const notices = []
  if (status === 'error') {
    // One notice for one failure (owner brief 2026-12-10): it says what failed, that the list is incomplete when History has no rows, and that nothing was changed.
    const shown = rows ? 'Showing the last list loaded and what is saved in this browser' : mode === 'all' ? 'This list is incomplete: only the rows saved in this browser are shown' : 'Showing what is saved in this browser'
    const reason = String(error ?? '').replace(/\.+\s*$/, '')
    const head = /^the (full )?list could not be loaded/i.test(reason) ? reason : `The full list could not be loaded: ${reason}` // no "could not be loaded: The list could not be loaded"
    notices.push({ kind: 'error', text: `${head}. ${shown}; nothing was changed.`, retry: true })
  }
  if (mode === 'all') {
    if (!rows && status === 'error') { /* said above */ } else if (!rows) notices.push({ kind: 'info', text: `Loading the full list. ${INCOMPLETE_ROUTE.split(':')[0]} until it arrives.` })
    else if (meta?.filteredFile !== 'ok') notices.push({ kind: 'error', text: INCOMPLETE_FILTERED })
  }
  if (mode === 'active' && rows && unlisted > 0) {
    notices.push({ kind: 'info', text: `${unlisted} ${unlisted === 1 ? 'ad is' : 'ads are'} not on the company's board in the latest complete check and left out of this list. They are in History (filter Not in latest search; Archived once not seen for the Settings period).` })
  }
  if (rows && copies?.state === 'waiting') notices.push({ kind: 'info', text: 'Copies of the same ad are shown separately until your applications have loaded.' })
  if (rows && copies?.state === 'failed') notices.push({ kind: 'error', text: 'Your applications could not be loaded: copies of the same ad are shown separately, and a row with an application may be missing from Active.' })
  if (hasServerOnly) notices.push({ kind: 'info', text: `Rows not saved in this browser can be marked Saved or Rejected, one by one or in bulk. Anything else on them (documents, AI tools, outreach, Export selected) needs Keep this ad first.` })
  return notices
}
