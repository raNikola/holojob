import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useProfile } from './ProfileContext'
import { useDemoBootstrapContext } from '../components/demo/DemoBootstrapGate'
import { migrateLegacyDiscoveryOptions } from '../modules/sources/sourcesClient'
import { waitingFigures } from '../modules/activity/runView.js'
import { adoptRows } from '../modules/jobs/workedRows'
import { isServerListActive } from '../modules/jobs/serverListSwitch'
import { onListJobs } from '../modules/jobs/jobFilters'
import { probePipelineApi, runScoring } from '../modules/jobs/pipelineRunner'
import { searchCountry } from '../utils/searchCountry'
import { autoLoadJobs } from '../modules/jobs/autoLoadJobs'
import { useJobsSync } from '../hooks/useJobs'
import { importJobsFromFile, loadJobs, updateFilters } from '../modules/jobs/jobStorage'
import { saveScreenState } from '../modules/jobs/jobsStore'
import { loadJobsFilters, saveJobsFilters } from '../modules/jobs/uiPrefsClient'
import { onOwnerNotice, refreshOwnerData, resolveOwnerConflict, retryOwnerWrite } from '../modules/jobs/ownerDataClient'
import { useRescrapeRun } from '../modules/jobs/useRescrapeRun'
import { useRefreshOnReturn } from '../hooks/useRefreshOnReturn'
import { cancelledText } from '../modules/jobs/rescrapeRun'
import { loadIntelligence } from '../modules/intelligence/intelligenceExport'
import { useJobList } from '../modules/jobs/useJobList'
import { importLatestRun, refreshStoredRowsOnLoad } from '../modules/jobs/screenLoad'
import { useJobRoute } from '../hooks/useJobRoute'
import { useStickyToast, useToast } from './ToastContext'
import { openJobsTab } from '../modules/appNavigation'

/**
 * The Jobs list's one holder, above every screen (owner brief 2026-12-09). It keeps the list (the browser's rows, the server's pages, the controls and the filters that
 * are saved through `updateFilters`), the run the server holds and the handlers that start a run, so leaving the Jobs tab, or opening a job, throws nothing away.
 *
 * The list is read again only on: a page load, an explicit Refresh (`refresh`), the end of a run (full, pending or recalculate), and what already read it again
 * before (Settings saved, a new import, a newer scored file, a status written on the job page). Returning to a screen shows the held list at once.
 */
const JobsHolderContext = createContext(null)
const RUN_RESULT_TOAST = 'run-result'
const RUN_ACTIVE_TOAST = 'run-active'

export function useJobsHolder() {
  const value = useContext(JobsHolderContext)
  if (!value) throw new Error('useJobsHolder needs the JobsProvider above it')
  return value
}

export function JobsProvider({ children }) {
  const { profile } = useProfile()
  const { demoMode } = useDemoBootstrapContext()
  const [state, setState] = useState(() => loadJobs())
  const [autoLoadNote, setAutoLoadNote] = useState(null)
  const [pipelineApiAvailable, setPipelineApiAvailable] = useState(false)
  const [apiProbed, setApiProbed] = useState(false)
  const [initialRead, setInitialRead] = useState(false) // the browser's own rows are settled (the one read at page load has answered)
  const [health, setHealth] = useState(null)
  const [rerunning, setRerunning] = useState(false)
  // Which button's work the page is waiting on ('full' | 'pending' | 'score', the ids the Pipeline buttons use), and the end-of-run toast (errors stay until closed).
  const [busyAction, setBusyAction] = useState(null)
  const { toast, dismiss } = useToast()
  // The result of a run or a button's work is one toast under a fixed key, so the next one replaces it; `null` takes it away.
  const setRunToast = useCallback((note) => {
    if (!note) { dismiss(RUN_RESULT_TOAST); return }
    toast({ key: RUN_RESULT_TOAST, kind: note.kind, title: note.title, detail: note.text })
  }, [toast, dismiss])

  // TD-02 (owner decision 2026-12-16): a change of the owner's per-ad data that the server did not take is shown, stays until closed, and offers a manual Retry (never an
  // automatic one: a write is compare-and-set). What was typed stays on screen, in memory only. With the server away the cached view is read-only.
  useEffect(() => onOwnerNotice((n) => {
    const button = (label, onClick) => createElement('button', { type: 'button', onClick, className: 'mr-3 font-semibold underline underline-offset-2' }, label)
    if (n.kind === 'read_only') {
      toast({ key: 'owner-data-read-only', kind: 'warn', title: 'The server cannot be reached', detail: 'You see a saved copy. Changing notes, links and other per-ad data is off until the server answers.' })
    } else if (n.kind === 'back') {
      dismiss('owner-data-read-only')
    } else if (n.kind === 'conflict') {
      toast({
        key: `owner-data-conflict-${n.key}`, kind: 'failed', title: `"${n.title}" was changed elsewhere`,
        detail: 'Someone saved a different value for the same field first. Your text is kept here, not saved.',
        extra: createElement('span', null,
          button('Use my text', () => { dismiss(`owner-data-conflict-${n.key}`); void resolveOwnerConflict(n.key, 'mine') }),
          button("Keep the server's", () => { dismiss(`owner-data-conflict-${n.key}`); void resolveOwnerConflict(n.key, 'server') })),
      })
    } else {
      toast({
        key: `owner-data-not-saved-${n.key}`, kind: 'failed', title: `Your change to "${n.title}" was not saved`,
        detail: 'The server did not take it. What you typed is kept on screen only; nothing is sent again by itself.',
        extra: button('Retry', () => { dismiss(`owner-data-not-saved-${n.key}`); void retryOwnerWrite(n.key) }),
      })
    }
  }), [toast, dismiss])

  // The old opt-in source checkbox lived on the Jobs screen; its value moves to Settings > Sources on the server once.
  useEffect(() => { migrateLegacyDiscoveryOptions() }, [])

  useEffect(() => {
    saveScreenState(state)
  }, [state])
  useJobsSync(setState)

  useEffect(() => {
    let cancelled = false
    loadJobsFilters().then((saved) => { if (!cancelled && saved) setState((prev) => ({ ...prev, filters: { ...prev.filters, ...saved } })) })
    void refreshOwnerData() // TD-02: when the server holds the owner's per-ad data, the stored list is refreshed from it (a no-op while the flag is off)
    const load = isServerListActive() && !demoMode ? refreshStoredRowsOnLoad(loadJobs()) : autoLoadJobs(loadJobs())
    load.then(({ state: next, source }) => {
      if (cancelled) return
      if (source !== 'local') {
        setState(next)
        if (source !== 'refreshed') setAutoLoadNote(`Loaded ${onListJobs(next.jobs).length} jobs from ${source} file`)
      }
    }).finally(() => { if (!cancelled) setInitialRead(true) })
    probePipelineApi().then((probe) => {
      if (cancelled) return
      setPipelineApiAvailable(probe.available)
      if (probe.health) setHealth(probe.health)
    }).finally(() => { if (!cancelled) setApiProbed(true) })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- read once, at page load (demo mode is settled by then: the gate renders this after it)

  const list = useJobList({ state, setState, profile, demoMode, pipelineApiAvailable })
  const { routeEnabled, serverOn, refreshList, serverList, allAds } = list

  // What the owner is waiting on. `first`: nothing to show yet (the page just loaded, or an explicit Refresh dropped the rows). `busy`: a new answer is being made while the
  // previous rows stay on screen (a filter, a sort, a band or a search changed).
  const listWait = useMemo(() => {
    const serverRows = serverList.rows.length > 0
    const first = !apiProbed || !initialRead
      || (serverOn && (serverList.status === 'idle' || (serverList.status === 'loading' && !serverRows)))
      || (!serverOn && routeEnabled && allAds.status === 'loading' && allAds.rows === null)
    const busy = !first && ((serverOn && serverList.status === 'loading' && serverRows) || (!serverOn && routeEnabled && allAds.status === 'loading' && allAds.rows !== null))
    return { first, busy }
  }, [apiProbed, initialRead, serverOn, routeEnabled, serverList.status, serverList.rows.length, allAds.status, allAds.rows])

  /** An explicit Refresh: the list is read again from the start, with its loader. */
  const refresh = useCallback(() => (serverOn ? serverList.reload() : list.refetchAllAds()), [serverOn, serverList.reload, list.refetchAllAds]) // eslint-disable-line react-hooks/exhaustive-deps

  // A status or Keep set on the job page changes what the list holds: leaving that page reads the list again where it stands (rows stay on screen).
  const routedJobId = useJobRoute()
  const wasOnJobPage = useRef(Boolean(routedJobId))
  useEffect(() => {
    if (wasOnJobPage.current && !routedJobId && routeEnabled) refreshList()
    wasOnJobPage.current = Boolean(routedJobId)
  }, [routedJobId, routeEnabled, refreshList])

  const handleRescrapeFinished = useCallback(async (run) => {
    const what = run?.runType === 'pending' ? 'Process pending jobs' : run?.runType === 'expiry' ? 'Check expired ads' : 'Run full pipeline'
    if (routeEnabled) refreshList() // the ledger may have moved even if the scored file below cannot be read
    if (run?.status === 'cancelled') {
      setRunToast({ kind: 'warn', title: 'Run cancelled', text: cancelledText(run.cancel, run.runType).replace('The last run was cancelled.', `${what} was cancelled.`) })
      return
    }
    if (run?.import?.nothingSaved === 'no_usable_source') {
      setRunToast({ kind: 'warn', title: 'Run found nothing', text: `${what} found nothing usable: no source gave a usable result, so the list was not changed. The event log is in the Activity tab.` })
      return
    }
    if (!run || run.status === 'failed' || run.status === 'interrupted') {
      setRunToast({ kind: 'failed', title: run?.status === 'interrupted' ? 'Run interrupted' : 'Run failed', text: run?.status === 'interrupted' ? `${what} was interrupted. It is not resumed: start it again when you want it.` : `${what} failed. The event log is in the Activity tab.` })
      return
    }
    try {
      const { total, scored } = await importLatestRun({ serverList: serverOn, setState })
      if (serverOn) refreshList()
      const { queue, shortfall } = waitingFigures(run)
      const left = queue > 0 ? `${queue} ${queue === 1 ? 'ad is' : 'ads are'} still waiting` : shortfall > 0 ? `the list is ${shortfall} short of its target` : 'some paid work is still waiting'
      setRunToast(run.status === 'waiting'
        ? { kind: 'warn', title: 'Run finished, work waiting', text: `${what} finished, but ${left}: a limit stopped the paid steps (${total} jobs, ${scored} with a fit score). The next run continues; Activity says which limit.` }
        : { kind: 'activated', title: 'Run finished', text: `${what} done: ${total} jobs, ${scored} with a fit score.` })
    } catch (e) {
      setRunToast({ kind: 'failed', title: 'Failed to load new jobs', text: `${what} finished, but the new jobs could not be loaded: ${e.message}` })
    }
  }, [routeEnabled, serverOn, refreshList, setRunToast])

  const rescrape = useRescrapeRun({ enabled: pipelineApiAvailable, onFinished: handleRescrapeFinished })

  // A tab left in the background for a while: a run may have started and ended on the server meanwhile (a scheduled one has no browser). On return the run status is asked
  // for again, which follows a run that is still going and reads the list when it ends, and the list is read again where it stands.
  useRefreshOnReturn(useCallback(() => {
    rescrape.refresh()
    if (routeEnabled) refreshList()
  }, [rescrape, routeEnabled, refreshList]), { enabled: pipelineApiAvailable })

  // While a run is active, one toast that cannot be closed and goes when the run ends; it links to the Pipeline tab, where the progress is.
  useStickyToast(RUN_ACTIVE_TOAST, rescrape.view.active
    ? {
        kind: 'edited',
        title: 'Run in progress',
        detail: 'The list is read again when it ends.',
        extra: createElement('button', { type: 'button', onClick: () => openJobsTab('pipeline'), className: 'font-semibold underline underline-offset-2' }, 'Open the Pipeline tab'),
      }
    : null)

  // Both server runs start the same way (`rescrape.start`); only the mode differs. A run searches the sources the Settings switches leave on: there is no one-off choice.
  const startRun = async (request, failedText) => {
    setRerunning(true)
    setBusyAction(request.mode === 'pending' ? 'pending' : request.mode === 'expiry' ? 'expiry' : 'full')
    setRunToast(null)
    try {
      await rescrape.start(request)
    } catch (e) {
      setRunToast({ kind: 'failed', title: 'Failed to start run', text: `${failedText}: ${e.message}` })
    } finally {
      setRerunning(false)
      setBusyAction(null)
    }
  }

  const handleRunFull = () => {
    const intelligence = loadIntelligence()
    if (!intelligence?.searchStrategy?.jobSpySearchTerms?.length) {
      setRunToast({ kind: 'failed', title: 'Failed to start run', text: 'Run full pipeline did not start: generate your candidate intelligence first.' })
      return undefined
    }
    return startRun({ mode: 'full', providers: 'serbia', country: searchCountry(profile, intelligence), intelligence, profile }, 'Run full pipeline did not start')
  }

  // Process pending jobs searches nothing, so it needs no search terms: it works on what the list already holds.
  const handleProcessPending = () => startRun({ mode: 'pending', intelligence: loadIntelligence(), profile }, 'Process pending jobs did not start')

  // Check expired ads reads public ad pages only (free) and needs neither search terms nor the profile.
  const handleCheckExpired = () => startRun({ mode: 'expiry' }, 'Check expired ads did not start')

  const handleRecalculate = useCallback(async () => {
    setRerunning(true)
    setBusyAction('score')
    setRunToast(null)
    try {
      const run = await runScoring()
      const { total, scored } = await importLatestRun({ serverList: serverOn, setState })
      refreshList()
      const text = `Recalculated scores: ${total} jobs, ${scored} with a fit score.`
      setRunToast(run?.keptSynced === false
        ? { kind: 'warn', title: 'Scores recalculated', text: `${text} Your kept and applied ads could not be registered for scoring, so some may be missing from this run. Check the server, then Recalculate scores again.` }
        : { kind: 'activated', title: 'Scores recalculated', text })
    } catch (e) {
      setRunToast({ kind: 'failed', title: 'Failed to recalculate', text: `Recalculate scores failed: ${e.message}` })
    } finally {
      setRerunning(false)
      setBusyAction(null)
      // A finished scoring run settles "scoring behind"; without this the banner stays after a cancelled run.
      rescrape.refresh()
    }
  }, [rescrape, serverOn, refreshList, setRunToast])

  // "Import scored jobs" (Advanced tools): the scored list the server holds. With the server's list the rows the browser holds are brought up to date instead.
  const handleLoadScored = useCallback(async () => {
    await importLatestRun({ serverList: serverOn, setState })
    if (serverOn) refreshList()
    toast({ kind: 'added', title: 'Imported scored jobs', detail: 'The list now holds the scored list the server has.' })
  }, [serverOn, refreshList, toast])

  const handleImport = useCallback((next) => {
    setState(next)
  }, [])

  const handleUrlImported = useCallback((payload, imported) => {
    if (serverOn) {
      // The ads the owner imported by address are theirs now; the rest of the scored list stays on the server.
      const ids = new Set((imported ?? []).map((job) => job.jobId))
      setState((prev) => ({ ...prev, jobs: adoptRows(prev.jobs, (payload?.jobs ?? []).filter((job) => ids.has(job.jobId))), meta: payload?.meta || prev.meta, importedAt: new Date().toISOString() }))
      return
    }
    setState((prev) => {
      const next = importJobsFromFile(payload, prev)
      return { ...next, meta: payload.meta || next.meta }
    })
  }, [serverOn])

  // The filters are saved with the list (`updateFilters`); this holder never resets them, and a refresh does not touch them.
  const handleFilterChange = useCallback((patch) => {
    setState((prev) => {
      const next = updateFilters(prev, patch)
      saveJobsFilters(next.filters) // on the server, not in this browser
      return next
    })
  }, [])

  const value = {
    state, setState, list, listWait, refresh, autoLoadNote, pipelineApiAvailable, health, rescrape, busyAction, rerunning,
    handleRunFull, handleProcessPending, handleCheckExpired, handleRecalculate, handleLoadScored, handleImport, handleUrlImported, handleFilterChange,
  }
  return <JobsHolderContext.Provider value={value}>{children}</JobsHolderContext.Provider>
}
