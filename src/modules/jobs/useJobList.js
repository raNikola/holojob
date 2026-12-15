import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { composeJobList } from './allAds'
import { getMutes, mutedKeySet, refreshMutes, subscribe as subscribeMutes } from '../mutes/mutesStore'
import { foreignHiddenCount, recommendedParts, viewTotalOf, windowFor } from './jobListQuery'
import { DEFAULT_MATCH_CUTS, hasMatches, matchCounts } from './qualification'
import { isClosedAd } from './jobHistory'
import { fitBandCounts, validMinFitScore } from './fitTier'
import { useAllAds } from './useAllAds'
import { useServerList } from './useServerList'
import { listRows } from './jobListClient'
import { isServerListActive } from './serverListSwitch'
import { dayOf } from './jobDeadline'
import { useTableSort } from '../../components/ui/SortableTh'
import { useActiveWindowDays } from './useActiveWindowDays'
import { useMinFitScore } from './useMinFitScore'
import { useRankingSettings } from './useRankingSettings'
import { applyRanking, stampRanking } from './rankingLayer'
import { GATE_SETTINGS_SAVED_EVENT } from '../ai/gateClient'
import { applyAllControls, filterComposed, fitViewApplies, fitViewCut, listNotices } from './jobListView'
import { appliedJobIds, appliedKey } from '../applications/appliedFilter'
import { filterJobs, getUniqueProviders, getUniqueSites, hiddenAsNotOnBoard, listedJobs } from './jobFilters'
import { computeJobStats } from './jobStats'
import { DEFAULT_SORT, SORT_COLUMNS, selectionFor } from './jobTableModel'
import { usePipelineAutoRefresh } from './usePipelineAutoRefresh'
import { overlayTracking, trackerStats } from '../applications/trackingView'
import { useApplications } from '../../hooks/useApplications'
import { useJobState } from '../../hooks/useJobState'
import { pendingRows, settlePending, withPending, withServerState } from './jobStateClient'
import { countsWithout, leavingRecommended } from './recommendedLeaving'
import { withProfileSalaryDefaults } from './jobSalary'
import { importLatestRun, serverNotices } from './screenLoad'
import { listFigures, statusCounts } from './listFigures'
import { isRemembered, readMemory, recall, remember, withTabFilters, writeMemory } from './filterMemory'

// Applied ads are not in the Active list (owner decision 2026-12-09); they are in History. The tracking overlay has already set `applied_manually` on a row with an application.
const notApplied = (job) => job.status !== 'applied_manually'

// The Jobs list: the server's list or the browser's own, its numbers and the selection. Split out of JobDiscoveryScreen.jsx (owner brief 2026-12-09), moved as it was.
export function useJobList({ state, setState, profile, demoMode, pipelineApiAvailable }) {
  // Active or All, and All's own filters. Plain state, outside `state.filters`, so changing them saves nothing.
  const [selection, setSelection] = useState(null)
  const [listMode, setListMode] = useState('active')
  const [seenRecentlyOnly, setSeenRecentlyOnly] = useState(false)
  // Each tab remembers its own filters (owner brief 2026-12-11, `filterMemory.js`). The live filters are the current tab's; switching swaps them for the other tab's.
  const memoryRef = useRef(null)
  const mounted = useRef(false)
  if (memoryRef.current === null) memoryRef.current = readMemory()
  // `filtersTab` (in the saved filters, not a user filter) says which tab the live filters belong to, so a new browser session, where the session memory is gone, does not open
  // Active with the filters History last had. Nothing else reads it.
  const openedWith = useRef(state.filters)
  useEffect(() => {
    const history = openedWith.current?.filtersTab === 'all' // the browser was left on History: the saved filters are History's
    if (!memoryRef.current.active && !history) return
    if (history && !memoryRef.current.all) { // a new session: History keeps what was saved, Active starts from the defaults
      memoryRef.current = remember(memoryRef.current, 'all', openedWith.current, false)
      writeMemory(memoryRef.current)
    }
    const saved = { active: memoryRef.current.active } // read now, not inside the updater
    const back = recall(saved, 'active')
    setState((prev) => ((prev.filters?.filtersTab ?? 'active') === 'active' && isRemembered(saved, 'active', prev.filters) ? prev : { ...prev, filters: { ...withTabFilters(prev.filters, back.filters), filtersTab: 'active' } })) // a new visit opens on Active's last filters
  }, [setState])
  useEffect(() => {
    if (mounted.current === false) { mounted.current = true; return } // the first pass is the page opening: nothing was changed yet, and the restore above has not landed
    if (isRemembered(memoryRef.current, listMode, state.filters, seenRecentlyOnly)) return // nothing new: opening or browsing writes nothing
    memoryRef.current = remember(memoryRef.current, listMode, state.filters, seenRecentlyOnly)
    writeMemory(memoryRef.current)
  }, [listMode, state.filters, seenRecentlyOnly])
  const changeListMode = useCallback((next) => {
    if (next === listMode) return
    memoryRef.current = remember(memoryRef.current, listMode, state.filters, seenRecentlyOnly)
    // each tab has its own state: what it remembers, else the defaults (never the other tab's filters)
    const back = recall(memoryRef.current, next)
    setState((prev) => ((prev.filters?.filtersTab ?? 'active') === next && isRemembered({ [next]: memoryRef.current[next] }, next, prev.filters, back.recent) ? prev : { ...prev, filters: { ...withTabFilters(prev.filters, back.filters), filtersTab: next } })) // same filters and tab: no new state, so the list is not saved again
    setSeenRecentlyOnly(back.recent)
    setListMode(next)
  }, [listMode, state.filters, seenRecentlyOnly, setState])
  const [reference, setReference] = useState(() => Date.now())

  const routeEnabled = pipelineApiAvailable && !demoMode
  // The server's list (docs/redesign/JOBS_LIST_SERVER_PLAN.md): the server filters, orders, pages and counts, and the browser holds the pages in memory. Demo data and no
  // API have no server list, and keep working from the browser's own rows as before.
  const serverOn = routeEnabled && isServerListActive()
  // The Active period is a Settings field. The server's list reads it on the server and says which it used; only the list the browser works out itself needs it here.
  const activeWindowDays = useActiveWindowDays({ enabled: !serverOn })
  const localMinFitScore = useMinFitScore({ enabled: !serverOn })
  const localRanking = useRankingSettings({ enabled: !serverOn }) // the ranking layer (owner brief 2026-12-01); the server's list reads it on the server
  const allAds = useAllAds({ enabled: routeEnabled && !serverOn })
  const refetchAllAds = allAds.refetch


  // The 14 days run to the current date, and the screen can stay open past midnight.
  useEffect(() => {
    const timer = setInterval(() => setReference(Date.now()), 60 * 60 * 1000)
    return () => clearInterval(timer)
  }, [])

  const applications = useApplications()
  const jobState = useJobState()
  const [statusError, setStatusError] = useState(null)
  // Tracking comes from the application store; `state.jobs` stays as saved and is what gets persisted.
  const viewJobs = useMemo(
    () => overlayTracking(withServerState(state.jobs, jobState.doc), applications.status === 'ready' ? applications.store : null, applications.settings),
    [state.jobs, jobState.doc, applications.status, applications.store, applications.settings],
  )
  // Browser rows the server does not hold yet stay visible here, and this says so until they are imported (Settings).
  const pending = useMemo(() => pendingRows(state.jobs, jobState.doc).length, [state.jobs, jobState.doc])
  const applicationStore = applications.status === 'ready' ? applications.store : null
  const appliedIds = useMemo(() => appliedJobIds(applicationStore), [applicationStore])
  // What is stored, as ever: Export and the numbers elsewhere keep reading it.
  const listed = useMemo(() => listedJobs(state.jobs, state.filters), [state.jobs, state.filters])

  const effectiveFilters = useMemo(() => withProfileSalaryDefaults(state.filters, profile?.basicProfile), [state.filters, profile?.basicProfile])

  // The server's list: one request for the query and the browser's own rows (the allowlist in extraRows.js), pages kept in memory only, the sort asked of the server.
  const [tableSort, onTableSort] = useTableSort(DEFAULT_SORT, SORT_COLUMNS)
  const listRequest = useMemo(
    () => ({ stored: state.jobs, mode: listMode, filters: effectiveFilters, recent: seenRecentlyOnly, sort: tableSort, today: dayOf(reference) }),
    [state.jobs, listMode, effectiveFilters, seenRecentlyOnly, tableSort, reference],
  )
  const serverList = useServerList({ enabled: serverOn, request: listRequest })
  // The server's list is shown from its first answer on (empty while it loads a new query). Until then, and when it cannot be made at all, the rows saved in this
  // browser are shown with the notice and a way to try again, as the route's list always did: a list that failed is never an empty one.
  const serverShown = serverOn && (serverList.status === 'ready' || serverList.status === 'loading')
  // The owner's change not yet read back (a Save, Dismiss or Keep just clicked) is laid over the rows, so the icon switches at once.
  const serverView = serverList.fitView?.view ?? 'all'
  const serverBase = useMemo(() => (serverShown ? listRows(serverList.rows, state.jobs) : null), [serverShown, serverList.rows, state.jobs])
  // A Dismiss takes the ad out of Recommended at once (owner decision 2026-12-14): the row leaves that view and the counters follow, before the list is read again.
  const leaving = useMemo(() => (serverShown ? leavingRecommended(serverBase, jobState.pending) : new Set()), [serverShown, serverBase, jobState.pending])
  const inRecommendedView = serverView === 'recommended'
  const serverRows = useMemo(() => {
    if (!serverShown) return null
    const rows = withPending(serverBase, jobState.pending)
    return inRecommendedView && leaving.size ? rows.filter((row) => !leaving.has(row.jobId)) : rows
  }, [serverShown, serverBase, jobState.pending, leaving, inRecommendedView])
  const serverCounts = useMemo(() => countsWithout(serverList.counts, leaving.size, { inRecommendedView }), [serverList.counts, leaving, inRecommendedView])
  const listTotal = serverShown ? Math.max(0, (serverList.total ?? 0) - (inRecommendedView ? leaving.size : 0)) : null
  const facets = serverShown ? serverList.counts?.facets ?? null : null
  const refreshList = useCallback(() => (serverOn ? serverList.refresh() : refetchAllAds()), [serverOn, serverList.refresh, refetchAllAds]) // eslint-disable-line react-hooks/exhaustive-deps

  // A change the owner just made (Save, Dismiss) stays on its row until a list read made after the write has arrived; then the row comes from the server itself.
  useEffect(() => {
    if (serverShown && serverList.status === 'ready' && !serverList.stale && !serverList.refreshing && serverList.revision) settlePending(serverList.revision)
  }, [serverShown, serverList.status, serverList.stale, serverList.refreshing, serverList.revision])

  // The page size and the Active period are Settings: saving them changes the list, so it is read again where it stands.
  useEffect(() => {
    if (!serverOn) return undefined
    window.addEventListener(GATE_SETTINGS_SAVED_EVENT, refreshList)
    return () => window.removeEventListener(GATE_SETTINGS_SAVED_EVENT, refreshList)
  }, [serverOn, refreshList])

  // An application or a status written elsewhere (Mark Applied, Job Details, another tab) changes what a held answer says: the held answers are dropped. The list on screen is
  // read again by the existing triggers; this only keeps Active -> History -> Active from showing an old status first.
  const invalidateHeld = serverList.invalidate
  useEffect(() => { invalidateHeld() }, [applications.store, jobState.doc, invalidateHeld])

  // An application made or voided (Mark Applied in the drawer, the quick form, the tracker) writes only the application store: the browser's own rows do not change, so no
  // existing trigger asks the server's Active list again, and the ad stayed on screen after it was Applied (owner brief 2026-12-10, item 4). The list is read again where it
  // stands when the set of applied ads changes (not on the first load, and not on an edit of an application).
  const appliedNow = applications.status === 'ready' ? appliedKey(applications.store) : null
  const lastApplied = useRef(null)
  useEffect(() => {
    if (appliedNow === null) return
    const before = lastApplied.current
    lastApplied.current = appliedNow
    if (before !== null && before !== appliedNow && serverOn) refreshList()
  }, [appliedNow, serverOn, refreshList])

  // A new import means a new ledger: Re-scrape, Re-score, auto-refresh and the URL import all set `importedAt`.
  const lastImportedAt = useRef(state.importedAt)
  useEffect(() => {
    if (lastImportedAt.current === state.importedAt) return
    lastImportedAt.current = state.importedAt
    if (routeEnabled) refreshList()
  }, [state.importedAt, routeEnabled, refreshList])

  usePipelineAutoRefresh({
    enabled: pipelineApiAvailable,
    state,
    onImport: setState,
    refreshRows: isServerListActive() && !demoMode ? async () => { await importLatestRun({ serverList: true, setState }); refreshList() } : null,
  })

  // The muted companies (owner brief 2026-12-10): their unprotected ads are not in Active. A change reads the list again (the server's revision follows the mutes file).
  const mutes = useSyncExternalStore(subscribeMutes, getMutes, getMutes)
  useEffect(() => {
    if (getMutes().status === 'idle') refreshMutes()
  }, [])
  const mutedSignature = mutes.muted.map((m) => m.key).join('|')
  const lastMuted = useRef(mutedSignature)
  useEffect(() => {
    if (lastMuted.current === mutedSignature) return
    lastMuted.current = mutedSignature
    if (routeEnabled) refreshList()
  }, [mutedSignature, routeEnabled, refreshList])

  // Display only, recomputed from its inputs and never saved. Until the route has answered, Active is today's list.
  const composed = useMemo(
    () => (routeEnabled && !serverOn ? composeJobList({ stored: state.jobs, server: allAds.rows, applications, reference, activeWindowDays, jobStateDoc: jobState.doc, mutedKeys: mutedKeySet() }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routeEnabled, serverOn, state.jobs, allAds.rows, applications, reference, activeWindowDays, jobState.doc, mutedSignature],
  )
  const useComposed = serverShown || (!serverOn && routeEnabled && (allAds.rows !== null || listMode === 'all'))
  const composedRows = useMemo(() => {
    if (!useComposed || serverOn) return null
    const rows = withPending(overlayTracking(withServerState(listMode === 'all' ? composed.all : composed.active, jobState.doc), applicationStore, applications.settings), jobState.pending)
    // An application needs no stored row: the row says Applied as Job Details does, for display only.
    return rows.map((row) => (row.serverOnly && row.applicationTracking ? { ...row, status: 'applied_manually' } : row))
  }, [useComposed, serverOn, listMode, composed, applicationStore, applications.settings, jobState.doc, jobState.pending])
  const shownRows = useMemo(
    () => (useComposed && !serverOn && listMode === 'all' ? applyAllControls(composedRows, { recent: seenRecentlyOnly, reference, windowDays: activeWindowDays }) : composedRows),
    [useComposed, serverOn, listMode, composedRows, seenRecentlyOnly, reference, activeWindowDays],
  )

  const baseRows = useMemo(() => (serverShown ? (serverRows ?? []) : (composedRows ?? listed)), [serverShown, serverRows, composedRows, listed])
  const sites = useMemo(() => (serverShown ? facets?.sites ?? [] : getUniqueSites(baseRows)), [serverShown, facets, baseRows])
  const providers = useMemo(() => (serverShown ? facets?.providers ?? [] : getUniqueProviders(baseRows)), [serverShown, facets, baseRows])
  // The fit view (owner decision 2026-12-01): Active shows the recommended ads (job-ops score at or above Settings minFitScore) unless the owner picks
  // All active; All never applies it. The rows before the cut give the toggle's counts, so both numbers show.
  const fitView = listMode === 'all' ? 'all' : (effectiveFilters.fitView ?? 'all')
  const unrankedRows = useMemo(() => {
    if (serverShown) return null // the server has filtered, cut and ordered them, and counted
    // All is the full list (its class filters find the ads the board no longer lists); only Active leaves them out by default.
    if (useComposed) return filterComposed(shownRows, listMode === 'all' ? { ...effectiveFilters, showNotOnBoard: true, fitView: 'all' } : { ...effectiveFilters, fitView: 'all' }, { appliedJobIds: appliedIds })
    // Until the route answers, Active still leaves closed ads out. Demo mode and no API have no All list to find them in.
    return filterJobs((routeEnabled ? viewJobs.filter((job) => !isClosedAd(job)) : viewJobs).filter(notApplied), effectiveFilters, { appliedJobIds: appliedIds })
  }, [serverShown, useComposed, listMode, shownRows, viewJobs, effectiveFilters, appliedIds, routeEnabled])
  // The ranking layer's adjusted scores and cut line, laid over the rows as the server's list does (`queryJobList`); off, the same rows and Settings minFitScore.
  const layer = useMemo(
    () => (unrankedRows ? applyRanking(unrankedRows, localRanking, { reference, minFitScore: validMinFitScore(localMinFitScore) }) : null),
    [unrankedRows, localRanking, reference, localMinFitScore],
  )
  const beforeFitView = layer ? layer.rows : null
  const localLine = layer ? layer.line : null
  // The stats cards use the same adjusted scores and the same cut as the Recommended list (owner decision 2026-12-01). The Recommended card counts the
  // list's own rows (owner decision 2026-12-05); without the composed list (no route) it counts the stored rows, as the list does then.
  // The whole Active list, as the server's counts take it (`queryJobList`): one definition, `listFigures.js`. Without the composed list (no route) the stored rows are Active.
  const localActiveRows = useMemo(
    () => (composed ? overlayTracking(withServerState(composed.active, jobState.doc), applicationStore, applications.settings) : viewJobs.filter(notApplied)),
    [composed, jobState.doc, applicationStore, applications.settings, viewJobs],
  )
  // The Recommended window (owner decision 2026-12-11): one set over the whole Active list, taken by the list, the badge and the counts alike.
  const localWindow = useMemo(
    () => (serverShown ? null : windowFor(localActiveRows, { ranking: localRanking, reference, minFitScore: localMinFitScore, appliedIds })),
    [serverShown, localActiveRows, localRanking, reference, localMinFitScore, appliedIds],
  )
  const localSplit = useMemo(
    () => (composed ? recommendedParts(localActiveRows, { ranking: localRanking, reference, minFitScore: localMinFitScore, appliedIds, windowIds: localWindow }) : null),
    [composed, localActiveRows, localRanking, reference, localMinFitScore, appliedIds, localWindow],
  )
  const localRecommended = localSplit?.total ?? null
  const localStats = useMemo(
    // The tracker cards count applications from the store, whether or not their ad still has a row.
    () => ({
      ...computeJobStats(stampRanking(localActiveRows, localRanking, reference), { minFitScore: localLine }),
      total: localActiveRows.length, // the whole Active list, as the server counts it
      ...statusCounts(localActiveRows),
      ...trackerStats(applications.status === 'ready' ? applications.store : null, applications.settings),
      ...(localRecommended !== null ? { recommended: localRecommended, recommendedWindow: localSplit.inWindow, recommendedExtras: localSplit.extras } : {}),
      matchTarget: Number.isInteger(localRanking?.matchTarget) && localRanking.matchTarget >= 1 ? localRanking.matchTarget : null,
    }),
    [localActiveRows, localLine, localRanking, reference, applications.status, applications.store, applications.settings, localRecommended, localSplit],
  )
  const stats = serverShown && serverCounts ? serverCounts.stats : localStats
  const matching = useMemo(() => !serverShown && hasMatches(baseRows), [serverShown, baseRows])
  const localCut = useMemo(() => ({ matching, windowIds: localWindow, appliedIds }), [matching, localWindow, appliedIds])
  // The "M" of "Showing N of M jobs": the selected view before the owner's filters. The server counts it with the list; here it is worked out the same way.
  const viewTotal = useMemo(() => {
    if (serverShown) return serverCounts?.viewTotal ?? null
    const filterRows = useComposed
      ? (f) => filterComposed(composedRows, f, { appliedJobIds: appliedIds })
      : (f) => filterJobs((routeEnabled ? viewJobs.filter((job) => !isClosedAd(job)) : viewJobs).filter(notApplied), f, { appliedJobIds: appliedIds })
    return viewTotalOf({ filterRows, fitView, mode: listMode, ranking: localRanking, reference, minFitScore: localMinFitScore, matching, windowIds: localWindow, appliedIds })
  }, [serverShown, serverCounts, useComposed, composedRows, viewJobs, routeEnabled, appliedIds, fitView, listMode, localRanking, reference, localMinFitScore, matching, localWindow])
  const filteredJobs = useMemo(
    () => (serverShown ? serverRows ?? [] : fitViewCut(beforeFitView, fitView, validMinFitScore(localMinFitScore), localCut)),
    [serverShown, serverRows, beforeFitView, fitView, localMinFitScore, localCut],
  )
  const fitState = useMemo(() => {
    if (serverShown) return { view: serverList.fitView?.view ?? fitView, applied: Boolean(serverList.fitView?.applied), minFitScore: serverList.fitView?.minFitScore ?? null, line: serverList.fitView?.line ?? null, percentile: serverList.fitView?.percentile ?? null, matchCuts: serverList.fitView?.matchCuts ?? DEFAULT_MATCH_CUTS, counts: serverCounts?.fit ?? null }
    const min = validMinFitScore(localMinFitScore)
    const matched = matching ? { matching, ...matchCounts(beforeFitView, (row) => !isClosedAd(row)) } : {}
    const recommended = fitViewApplies('recommended', min, matching) ? { recommended: fitViewCut(beforeFitView, 'recommended', min, localCut).length } : {}
    const foreign = localRanking?.hideForeign === true ? { foreignHidden: recommended.recommended === undefined ? 0 : foreignHiddenCount(localActiveRows, { ranking: localRanking, reference, minFitScore: min, appliedIds }) } : {}
    return { view: fitView, applied: fitViewApplies(fitView, min, matching), minFitScore: min, line: localLine, percentile: layer?.percentile ?? null, matchCuts: localRanking?.matchCuts ?? DEFAULT_MATCH_CUTS, counts: { ...fitBandCounts(beforeFitView, localLine), shown: filteredJobs.length, all: beforeFitView.length, ...matched, ...recommended, ...foreign } }
  }, [serverShown, serverList.fitView, serverCounts, fitView, localMinFitScore, localLine, localCut, localRanking, matching, layer, beforeFitView, filteredJobs.length, localActiveRows, reference, appliedIds])
  // The two numbers, kept apart (owner brief 2026-12-09): the whole Active list, and the rows shown after the owner's filters.
  const figures = useMemo(() => {
    if (serverShown && serverCounts?.figures) return serverCounts.figures
    return listFigures({
      active: localActiveRows, filtered: listMode === 'active' ? beforeFitView : null, cuts: localRanking?.matchCuts ?? null,
      recommended: localRecommended, filteredRecommended: fitState.counts?.recommended ?? null,
    })
  }, [serverShown, serverCounts, localActiveRows, listMode, beforeFitView, localRanking, localRecommended, fitState])
  // Ads the default list leaves out because the board no longer lists them (the notice says how many, and where to find them).
  const notOnBoardHidden = useMemo(
    () => (serverShown ? serverList.counts?.notOnBoardHidden ?? 0 : (useComposed && listMode === 'active' ? shownRows.filter((job) => hiddenAsNotOnBoard(job, effectiveFilters)).length : 0)),
    [serverShown, serverList.counts, useComposed, listMode, shownRows, effectiveFilters],
  )
  // Changing a filter starts the selection and the paging again; a sort, Show more or a row's new status do not.
  const filterKey = useMemo(
    () => JSON.stringify([effectiveFilters, listMode, seenRecentlyOnly]),
    [effectiveFilters, listMode, seenRecentlyOnly],
  )
  const notices = serverOn ? serverNotices({ list: serverList, mode: listMode, unlisted: notOnBoardHidden, hasServerOnly: Boolean(serverRows?.some((row) => row.serverOnly)) }) : routeEnabled ? listNotices({
    mode: listMode, status: allAds.status, error: allAds.error, meta: allAds.meta, rows: allAds.rows, copies: composed?.copies,
    hasServerOnly: Boolean(composedRows?.some((row) => row.serverOnly)), unlisted: notOnBoardHidden,
  }) : []
  const filtersShown = effectiveFilters
  const selectedJobIds = selectionFor(selection, filterKey)

  const hasJobs = serverOn
    ? state.jobs.length > 0 || serverList.status === 'loading' || serverList.total > 0 || (serverList.counts?.baseTotal ?? 0) > 0
    : state.jobs.length > 0 || Boolean(allAds.rows?.length && routeEnabled)

  return { setSelection, listMode, setListMode: changeListMode, seenRecentlyOnly, setSeenRecentlyOnly, reference, routeEnabled, serverOn, activeWindowDays, allAds, refetchAllAds, applications, jobState, statusError, setStatusError, pending, applicationStore, listed, tableSort, onTableSort, serverList, serverShown, serverRows, listTotal, facets, refreshList, composed, useComposed, composedRows, baseRows, sites, providers, fitView, viewTotal, stats, filteredJobs, fitState, filterKey, notices, filtersShown, selectedJobIds, hasJobs, figures }
}
