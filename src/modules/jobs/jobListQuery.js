// The Jobs list as one pure query: what the Jobs screen works out from its inputs, in the order it works it out, as a function of those inputs
// alone (docs/redesign/JOBS_LIST_SERVER_PLAN.md, P1). The server route (P2) imports this file, and the screen will (P3): one source of the rules.
//
// Pure and plain data in, plain data out: no storage, no clock, no fetch, nothing is written. Every input must survive a JSON round trip, so a
// server can hold it. `reference` (a time) is a parameter, as in `composeJobList`.
//
// The pipeline is the screen's, step for step (JobDiscoveryScreen.jsx, "composedRows" to "filteredJobs", and JobTable's sort and paging):
//   1. `composeJobList` makes Active and All from the stored rows and the route's rows;
//   2. the server's statuses and Keep flags, then the application store's tracking, are laid over the rows (`withServerState`, `overlayTracking`);
//   3. All's own controls (class, "seen recently") apply;
//   4. the filters apply (`filterComposed`; All shows ads the board no longer lists, Active leaves them out unless asked);
//   5. the rows are put in order (`orderRows`: the default order or a picked column, ties in the neutral order);
//   6. the page is `offset` and `limit` of that order.
// The counts come from the same rows, so they cannot disagree with the page.
import { composeJobList, validWindowDays } from './allAds.js'
import { applyAllControls, classOptions, filterComposed, fitViewApplies, fitViewCut, rowKind, selectableIds } from './jobListView.js'
import { jobMatchKey } from './jobStorage.js'
import { NO_USER_FILTERS, getCompanyOptions, narrowsNothing, getUniqueProviders, getUniqueSites, hiddenAsNotOnBoard } from './jobFilters.js'
import { computeJobStats } from './jobStats.js'
import { fitBandCounts, validMinFitScore } from './fitTier.js'
import { isClosedAd } from './jobHistory.js'
import { DEFAULT_MATCH_CUTS, hasMatches, matchCounts } from './qualification.js'
import { listFigures, statusCounts } from './listFigures.js'
import { applyRanking, stampRanking } from './rankingLayer.js'
import { alwaysShown, foreignAd, recommendedWindowIds } from './recommendedWindow.js'
import { DEFAULT_SORT, firstByDefault, orderRows } from './jobTableModel.js'
import { withServerState } from './jobStateClient.js'
import { JOB_STATUSES } from './jobStorage.js'
import { hasMatchScores } from './matchScore.js'
import { dayOf } from './jobDeadline.js'
import { overlayTracking, trackerStats } from '../applications/trackingView.js'
import { appliedJobIds, statusFilterOptions } from '../applications/appliedFilter.js'

export const LIST_MODES = ['active', 'all']

// What does not depend on the owner's filters, sort or page is worked out once per set of inputs and kept (the last few): composing the lists, laying the statuses and the
// tracking over them, the Recommended window, the facets. The same functions are called with the same inputs, so an answer is the one the unkept path gives
// (`listBaseCache.off` turns the keeping off: the parity test runs both). Inputs are held by identity (the server's index builds new objects when its data changes) and by
// value for the small ones. A caller that changes an input in place must pass a new object.
const objectIds = new WeakMap()
let nextObjectId = 1
const idOf = (value) => {
  if (value === null || typeof value !== 'object') return String(value)
  if (!objectIds.has(value)) objectIds.set(value, nextObjectId++)
  return `#${objectIds.get(value)}`
}
const KEPT_BASES = 3
// Two kinds of kept work: what both lists share (the composed lists, the Active rows, the window) and what one list alone needs. History after Active then composes nothing again.
const shared = []
const bases = []
export const listBaseCache = { off: false }
/** Test oracle only: with `off` every page is cut from the whole sorted list. */
export const pageSelection = { off: false }
export const clearListBases = () => { shared.length = 0; bases.length = 0 }
function baseFor(list, inputs, scalars, build) {
  if (listBaseCache.off) return build()
  const key = [...inputs.map(idOf), ...scalars.map((value) => JSON.stringify(value) ?? 'undefined')].join('|')
  const at = list.findIndex((entry) => entry.key === key)
  if (at >= 0) return list[at].value
  const value = build()
  list.push({ key, value })
  if (list.length > KEPT_BASES) list.shift()
  return value
}
const statsOf = (kept, line, build) => {
  const key = String(line)
  if (!kept.stats.has(key)) kept.stats.set(key, build())
  return kept.stats.get(key)
}

/** A row the way the table shows it: the application store's work on it counts, also on a row with no stored copy. */
function shownRow(row) {
  return row.serverOnly && row.applicationTracking ? { ...row, status: 'applied_manually' } : row
}

/** The match key of each row a bulk action can reach (`{ jobId: key }`): select-all names ads of pages the browser has not loaded, and a status write needs the key. */
function selectableKeys(rows) {
  const keys = {}
  for (const row of rows) keys[row.jobId] = jobMatchKey(row)
  return keys
}

/**
 * The ids of the Recommended window (owner decision 2026-12-11, `recommendedWindow.js`): worked out ONCE over the whole Active list as the owner's filters leave it
 * untouched, with the ranking layer's stamps, so a search can never pull a lower ad into it. Every count and the list itself take this one set.
 * @param {object[]} active  the composed Active rows, with the server's statuses and the tracking laid over
 */
export function windowFor(active, { ranking = null, reference, minFitScore = null, appliedIds }) {
  const source = stampRanking(filterComposed(active, { fitView: 'all' }, { appliedJobIds: appliedIds }), ranking, reference)
  return recommendedWindowIds(source, { matching: hasMatches(active), target: ranking?.matchTarget ?? null, line: validMinFitScore(minFitScore), hideForeign: ranking?.hideForeign === true })
}

/**
 * How many ads the language switch took out of the window: the ads that would be in it without the switch and are foreign-language (Saved and Keep ads are never
 * counted). 0 when the switch is off or the window does not apply.
 */
export function foreignHiddenCount(active, { ranking = null, reference, minFitScore = null, appliedIds }) {
  if (ranking?.hideForeign !== true) return 0
  const plain = windowFor(active, { ranking: { ...ranking, hideForeign: false }, reference, minFitScore, appliedIds })
  const source = stampRanking(filterComposed(active, { fitView: 'all' }, { appliedJobIds: appliedIds }), ranking, reference)
  return source.filter((row) => plain.has(row.jobId) && foreignAd(row)).length
}

/**
 * The Analytics card "Recommended" and the tab badge: what the Jobs list's Recommended view holds with no filter picked (the window plus the Saved and Keep ads).
 * 0 without a line and with nothing matched (the view does not apply then).
 */
export function recommendedCountOf(active, options) {
  return recommendedParts(active, options).total
}

/**
 * The Recommended view split the way the Activity screen words it (owner brief 2026-12-14): the window (`inWindow`, at most Settings matchTarget) and the Saved / Keep ads shown beside
 * it (`extras`). `total` is `recommendedCountOf`, the number the Jobs tab shows: the same rows, counted once.
 */
export function recommendedParts(active, { ranking = null, reference, minFitScore = null, appliedIds, windowIds = null }) {
  const min = validMinFitScore(minFitScore)
  const layer = applyRanking(filterComposed(active, { fitView: 'all' }, { appliedJobIds: appliedIds }), ranking, { reference, minFitScore: min })
  const matching = hasMatches(active)
  const ids = windowIds ?? windowFor(active, { ranking, reference, minFitScore, appliedIds })
  if (!fitViewApplies('recommended', min, matching)) return { total: 0, inWindow: 0, extras: 0 }
  const rows = fitViewCut(layer.rows, 'recommended', min, { matching, windowIds: ids, appliedIds })
  const inWindow = rows.filter((row) => ids.has(row.jobId)).length
  return { total: rows.length, inWindow, extras: rows.length - inWindow }
}

/**
 * The "M" of "Showing N of M jobs" (owner brief 2026-12-10): how many rows the selected view holds before the owner's filters (Search, Location, Source, Provider,
 * Company, Status, salary, the checkboxes), by the same ranking layer and the same cut as the list. The view is Active's fit tab, or History as a whole. Independent of
 * paging. `filterRows(filters)` returns the rows under those filters (the caller owns the rows and the applied-ids).
 */
export function viewTotalOf({ filterRows, fitView, mode, ranking = null, reference, minFitScore = null, matching, windowIds = null, appliedIds = null }) {
  const bare = mode === 'all' ? { ...NO_USER_FILTERS, showNotOnBoard: true, fitView: 'all' } : { ...NO_USER_FILTERS, fitView: 'all' }
  const layer = applyRanking(filterRows(bare), ranking, { reference, minFitScore: validMinFitScore(minFitScore) })
  return fitViewCut(layer.rows, mode === 'all' ? 'all' : fitView, validMinFitScore(minFitScore), { matching, windowIds, appliedIds }).length
}

/**
 * @param {object} input
 * @param {object[]} input.stored         the stored rows (the scored list as `importJobsFromFile` makes it, and the owner's worked rows)
 * @param {object[]|null} input.server     the rows of GET /api/jobs/all, or null
 * @param {{status: string, store: object|null, settings?: object}} input.applications  as `useApplications` gives it
 * @param {object|null} input.jobStateDoc  job-state.json (statuses and Keep), or null
 * @param {number|string|Date} input.reference  the time the list is worked out at
 * @param {'active'|'all'} input.mode
 * @param {object} input.filters           the EFFECTIVE filters (the profile's salary defaults already applied by the caller)
 * @param {Iterable<string>} [input.classes]  All's class filter; empty is every class
 * @param {boolean} [input.recent]         All's "seen recently"
 * @param {object|null} [input.sort]       `{ key, dir }` of a picked column, or null for the default order
 * @param {number} input.offset            rows to skip (a whole number, 0 or more)
 * @param {number} input.limit             rows to take (a whole number, 1 or more): from Settings, never a default here
 * @param {number} [input.today]           the day the deadline column and sort read (`dayOf`, the local midnight). The caller passes the CLIENT's day: a server
 *                                         in another time zone would otherwise sort the deadline column differently near midnight. Default: `dayOf(reference)`.
 * @param {number} input.activeWindowDays the Settings period: how many days an ad the latest search did not return stays in Active after it was last seen (whole days, 1 to 365).
 *                                         Never a default here: the caller reads it from Settings, and without a valid one there is no list.
 * @param {Set<string>|null} [input.mutedKeys] the muted company keys (`company-mutes.js`): their unprotected ads are not in Active (see `composeJobList`)
 * @param {number|null} [input.minFitScore] Settings minFitScore (whole number 0..100): the recommended line. Null (Settings not read) shows every row and says so
 *                                         (`fitView.applied` false); never a number here.
 * @param {object|null} [input.ranking]   the ranking layer's settings (`rankingLayer.rankingConfigOf`): weights, closed exclusion, percentile cut. Null or all-off changes nothing
 * @param {boolean} [input.withCounts] default true. False leaves `counts` null and works none out: a "Show more" page needs the rows only, the first page's counts stand
 * @param {boolean} [input.withIds]        also return `ids` (every matching ad, in order) and `selectableIds` (those a bulk action can reach), for select-all across pages
 * @returns {{ rows: object[], total: number, offset: number, limit: number, counts: object, ids?: string[], selectableIds?: string[] }}
 */
export function queryJobList({
  stored = [], server = null, applications = null, jobStateDoc = null, reference, mode, filters = {}, classes = [], recent = false, sort = null, offset, limit, today, withIds = false, withCounts = true, activeWindowDays,
  minFitScore = null, ranking = null, withApplied = false, mutedKeys = null, descriptions = null,
}) {
  if (!LIST_MODES.includes(mode)) throw new TypeError(`queryJobList: mode must be one of ${LIST_MODES.join(', ')}`)
  if (!Number.isInteger(offset) || offset < 0) throw new TypeError('queryJobList: offset must be a whole number, 0 or more')
  if (validWindowDays(activeWindowDays) === null) throw new TypeError('queryJobList: activeWindowDays must be a whole number of days, 1 to 365 (the Settings field)')
  if (!Number.isInteger(limit) || limit < 1) throw new TypeError('queryJobList: limit must be a whole number, 1 or more (the page size is a Settings field)')

  const store = applications?.status === 'ready' ? applications.store : null
  const settings = applications?.settings

  const min = validMinFitScore(minFitScore)
  const inputs = [stored, server, applications, jobStateDoc, mutedKeys]
  const scalars = [reference, activeWindowDays, withApplied, min, ranking]
  const rowsOf = (list) => overlayTracking(withServerState(list, jobStateDoc), store, settings).map(shownRow)
  const common = baseFor(shared, inputs, scalars, () => {
    const composed = composeJobList({ stored, server, applications, reference, activeWindowDays, jobStateDoc, withApplied, mutedKeys })
    // The Recommended window: one set over the whole Active list (also while History is shown, for the counts), never over filtered rows.
    const activeRows = rowsOf(composed.active)
    const appliedIds = appliedJobIds(store)
    const windowIds = windowFor(activeRows, { ranking, reference, minFitScore: min, appliedIds })
    const recommendedSplit = recommendedParts(activeRows, { ranking, reference, minFitScore: min, appliedIds, windowIds })
    return { composed, activeRows, appliedIds, windowIds, recommendedSplit, stats: new Map() }
  })
  const kept = baseFor(bases, [common], [mode], () => {
    const base = mode === 'all' ? rowsOf(common.composed.all) : common.activeRows
    return {
      base, matching: hasMatches(base),
      hasServerOnly: base.some((row) => row.serverOnly),
      classOptions: mode === 'all' ? classOptions(base) : [],
      facets: null, // worked out on first use (a rows-only page needs none)
    }
  })
  const { composed, activeRows, appliedIds, windowIds, recommendedSplit } = common
  const { base, matching } = kept
  const shown = mode === 'all' ? applyAllControls(base, { classes: new Set(classes), recent, reference, windowDays: activeWindowDays }) : base
  // The fit view applies to Active only; All shows every ad. The counts by fit come from the rows before the cut, so the toggle shows both numbers.
  const effective = mode === 'all' ? { ...filters, showNotOnBoard: true, fitView: 'all' } : filters
  // The ranking layer (owner brief 2026-12-01) lays adjusted scores over the rows and may replace the cut by a percentile; off, it returns the same rows and `min`.
  // The ad texts that matter to Search (a Map jobId -> text, only the ads whose text holds a term): laid over the rows for the filter alone, so the kept base never holds a text.
  const searched = descriptions?.size ? shown.map((row) => (descriptions.has(row.jobId) ? { ...row, description: descriptions.get(row.jobId) } : row)) : shown
  const layer = applyRanking(filterComposed(searched, { ...effective, fitView: 'all' }, { appliedJobIds: appliedJobIds(store) }), ranking, { reference, minFitScore: min })
  const beforeFitView = layer.rows
  const line = layer.line
  const cut = { matching, windowIds, appliedIds }
  const recommendedApplies = fitViewApplies('recommended', min, matching)
  const filtered = fitViewCut(beforeFitView, effective.fitView, min, cut)
  // Order (owner brief 2026-12-10): All active is by the Fit score alone (no Match band in front, Match stays a badge); Recommended, the Match tabs and History keep the Match bands first.
  const matchFirst = !(mode === 'active' && (effective.fitView ?? 'all') === 'all')
  // In the default order a page is found without sorting the whole list (`firstByDefault`); a picked column and select-all need it all.
  const pageOnly = !pageSelection.off && !withIds && (!sort || sort === DEFAULT_SORT)
  const ordered = pageOnly ? firstByDefault(filtered, offset + limit, matchFirst) : orderRows(filtered, sort, today ?? dayOf(new Date(reference).getTime()), { matchFirst })

  // The "M" of "Showing N of M jobs" is the rows of the view before the owner's filters. With none set (and, in History, no class or "seen recently" control) that is the very
  // list just worked out, so it is not worked out a second time (it was a full second pass over the rows).
  const noOwnerFilters = narrowsNothing(mode === 'all' ? { ...effective, showNotOnBoard: false } : effective) && (mode === 'active' || (new Set(classes).size === 0 && !recent))
  const activeRecommended = recommendedSplit?.total ?? null
  // Display only: which page rows are in Recommended now (the window or an always-shown Saved / Keep ad), so a Dismiss can take the row out and the counts down at once.
  const page = ordered.slice(offset, offset + limit)
  const rows = mode === 'active' && windowIds ? page.map((row) => (windowIds.has(row.jobId) || alwaysShown(row, appliedIds) ? { ...row, inRecommended: true } : row)) : page
  return {
    rows,
    total: filtered.length,
    offset,
    limit,
    activeWindowDays,
    fitView: { view: mode === 'all' ? 'all' : (effective.fitView ?? 'all'), applied: fitViewApplies(effective.fitView, min, matching), minFitScore: min, line, percentile: layer.percentile, matchCuts: ranking?.matchCuts ?? DEFAULT_MATCH_CUTS },
    ...(withIds ? { ids: ordered.map((row) => row.jobId), selectableIds: selectableIds(ordered, true), keys: selectableKeys(ordered.filter((row) => rowKind(row) !== 'filtered')) } : {}),
    counts: !withCounts ? null : {
      baseTotal: base.length, // the rows of this list before the controls and filters
      viewTotal: noOwnerFilters ? filtered.length : viewTotalOf({ filterRows: (f) => filterComposed(base, f, { appliedJobIds: appliedJobIds(store) }), fitView: effective.fitView ?? 'all', mode, ranking, reference, minFitScore: min, matching, windowIds, appliedIds }), // the "M" of "Showing N of M jobs"
      // The stats and the figures count the WHOLE Active list, never the stored file (which also holds History) and never the filtered rows: one definition,
      // `listFigures.js`. The filtered rows get their own, labelled number (`figures.filtered`). The same adjusted scores and the same cut as the Recommended list.
      stats: {
        ...statsOf(common, line, () => ({
          ...computeJobStats(stampRanking(activeRows, ranking, reference), { minFitScore: line }),
          total: activeRows.length, // every row of the Active list, the saved ads that left the scored list included: the same number as figures.active.total
          ...statusCounts(activeRows), // and the statuses are counted over those same rows
          ...trackerStats(store, settings),
        })),
        recommended: activeRecommended,
        recommendedWindow: recommendedSplit.inWindow, // the window alone and the Saved / Keep ads shown beside it, for the Activity screen (never the walk's own count)
        recommendedExtras: recommendedSplit.extras,
        matchTarget: Number.isInteger(ranking?.matchTarget) && ranking.matchTarget >= 1 ? ranking.matchTarget : null,
      },
      figures: listFigures({
        active: activeRows,
        filtered: mode === 'active' ? beforeFitView : null,
        cuts: ranking?.matchCuts ?? null,
        recommended: activeRecommended,
        filteredRecommended: recommendedApplies ? fitViewCut(beforeFitView, 'recommended', min, cut).length : fitBandCounts(beforeFitView, line).recommended,
      }),
      fit: {
        ...fitBandCounts(beforeFitView, line), shown: filtered.length, all: beforeFitView.length,
        ...(matching ? { matching, ...matchCounts(beforeFitView, (row) => !isClosedAd(row)) } : {}),
        ...(recommendedApplies ? { recommended: fitViewCut(beforeFitView, 'recommended', min, cut).length } : {}),
        ...(ranking?.hideForeign === true ? { foreignHidden: recommendedApplies ? foreignHiddenCount(activeRows, { ranking, reference, minFitScore: min, appliedIds }) : 0 } : {}), // the language switch's "N hidden" (only while it is on)
      },
      classOptions: kept.classOptions,
      notOnBoardHidden: mode === 'active' ? shown.filter((job) => hiddenAsNotOnBoard(job, effective)).length : 0,
      copies: composed.copies,
      hasServerOnly: kept.hasServerOnly,
      facets: (kept.facets ??= {
        hasScores: hasMatchScores(base),
        sites: getUniqueSites(base),
        providers: getUniqueProviders(base),
        companyOptions: getCompanyOptions(base),
        statusOptions: statusFilterOptions(JOB_STATUSES, base, store, { active: mode === 'active' }),
      }),
    },
  }
}
