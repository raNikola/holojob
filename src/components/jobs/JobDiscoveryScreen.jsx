import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { sourceLabel } from '../../modules/sources/sourceLabel.js'
import JobsListTab from './JobsListTab'
import JobsHeaderActions from './JobsHeaderActions'
import Button from '../ui/Button'
import Card from '../ui/Card'
import Tabs from '../ui/Tabs'
import JobDiscoverySummary from './JobDiscoverySummary'
import PipelineHealthPanel from './PipelineHealthPanel'
import PipelineOrchestrator from './PipelineOrchestrator'
import JobImportPanel from './JobImportPanel'
import JobUrlImport from './JobUrlImport'
import { migrateLegacyDiscoveryOptions } from '../../modules/sources/sourcesClient'
import AddJobDialog from './AddJobDialog'
import { openJobPage } from '../../modules/jobs/jobRoute'
import { scoreStoredJob } from '../../modules/jobs/manualScoring'
import ApplicationDashboard from './ApplicationDashboard'
import { useDemoBootstrapContext } from '../demo/DemoBootstrapGate'
import { stripDisplayFields } from '../../modules/jobs/allAds'
import { waitingFigures } from '../../modules/activity/runView.js'
import { adoptRows } from '../../modules/jobs/workedRows'
import { isServerListActive } from '../../modules/jobs/serverListSwitch'
import JobDetailDrawer from './JobDetailDrawer'
import { onListJobs } from '../../modules/jobs/jobFilters'
import { probePipelineApi } from '../../modules/jobs/pipelineRunner'
import TailorConfirmDialog from './TailorConfirmDialog'
import { searchCountry } from '../../utils/searchCountry'
import { autoLoadJobs } from '../../modules/jobs/autoLoadJobs'
import { derivePipelineStateFromHealth, loadPipelineState, syncPipelineCounts, updatePipelineState } from '../../modules/jobs/pipelineState'
import QuickApplyDialog from './QuickApplyDialog'
import { useJobsSync } from '../../hooks/useJobs'
import { loadJobsTab, persistJobsTab } from '../../modules/appNavigation'
import { importJobsFromFile, loadJobs, saveJobs, updateFilters } from '../../modules/jobs/jobStorage'
import { runScoring } from '../../modules/jobs/pipelineRunner'
import { useRescrapeRun } from '../../modules/jobs/useRescrapeRun'
import RescrapeProgress, { RescrapeEventLog } from './RescrapeProgress'
import ActivityScreen from '../activity/ActivityScreen'
import { cancelledText, currentSource } from '../../modules/jobs/rescrapeRun'
import { loadIntelligence } from '../../modules/intelligence/intelligenceExport'
import { useProfile } from '../../context/ProfileContext'
import { HeaderPortal } from '../layout/HeaderSlot'
import { TOAST_AUTO_HIDE_MS, Toast, ToastStack } from '../ui/Toast'
import { useJobList } from '../../modules/jobs/useJobList'
import { useJobListActions } from '../../modules/jobs/useJobListActions'
import { importLatestRun, refreshStoredRowsOnLoad, tailoredRows } from '../../modules/jobs/screenLoad'



const JOB_TABS = [
  { id: 'jobs', label: 'Jobs' },
  { id: 'pipeline', label: 'Pipeline' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'activity', label: 'Activity' },
]

export default function JobDiscoveryScreen() {
  const { profile } = useProfile()
  const { demoMode } = useDemoBootstrapContext()
  const [state, setState] = useState(() => loadJobs())
  const [activeTab, setActiveTab] = useState(loadJobsTab)
  const [autoLoadNote, setAutoLoadNote] = useState(null)
  const [pipelineApiAvailable, setPipelineApiAvailable] = useState(false)
  const [health, setHealth] = useState(null)
  const [pipelineState, setPipelineState] = useState(() => loadPipelineState())
  const [addInitial, setAddInitial] = useState(null)
  const [selectedJob, setSelectedJob] = useState(null)
  const [applyJob, setApplyJob] = useState(null) // the job whose Applied form is open; nothing is written until it is saved
  const [rerunning, setRerunning] = useState(false)
  // Which button's work this page is waiting on ('scrape' | 'score'), and the end-of-run toast (errors stay until closed).
  const [busyAction, setBusyAction] = useState(null)
  const [runToast, setRunToast] = useState(null)
  const [addJobOpen, setAddJobOpen] = useState(false)
  const [addNote, setAddNote] = useState(null)
  // List notices closed (or timed out) in this visit, by text; a notice whose text changes shows again.
  const [closedNotices, setClosedNotices] = useState(() => new Set())
  const closeNotice = useCallback((text) => setClosedNotices((prev) => new Set(prev).add(text)), [])

  // The old opt-in source checkbox lived here; its value moves to Settings > Sources on the server once.
  useEffect(() => { migrateLegacyDiscoveryOptions() }, [])

  useEffect(() => {
    saveJobs(state)
  }, [state])
  useJobsSync(setState)

  useEffect(() => {
    let cancelled = false
    const load = isServerListActive() && !demoMode ? refreshStoredRowsOnLoad(loadJobs()) : autoLoadJobs(loadJobs())
    load.then(({ state: next, source }) => {
      if (cancelled) return
      if (source !== 'local') {
        setState(next)
        if (source !== 'refreshed') setAutoLoadNote(`Loaded ${onListJobs(next.jobs).length} jobs from ${source} file`)
      }
    })
    probePipelineApi().then((probe) => {
      if (cancelled) return
      setPipelineApiAvailable(probe.available)
      if (probe.health) {
        setHealth(probe.health)
        setPipelineState(updatePipelineState(derivePipelineStateFromHealth(probe.health, loadJobs().jobs)))
      }
    })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- read once, when the screen opens (demo mode is settled by then)

  // Auto-load and later imports replace the jobs after the probe has answered; counts taken from the jobs follow them.
  useEffect(() => {
    if (!health) return
    const next = syncPipelineCounts(health, state.jobs)
    if (next) setPipelineState(next)
  }, [health, state.jobs])


  const list = useJobList({ state, setState, profile, demoMode, pipelineApiAvailable })
  const {
    routeEnabled, serverOn, allAds, refetchAllAds, applications, listed, serverList, refreshList, stats, notices, hasJobs,
  } = list

  const handleRescrapeFinished = useCallback(async (run) => {
    if (routeEnabled) refreshList() // the ledger may have moved even if the scored file below cannot be read
    if (run?.status === 'cancelled') {
      setRunToast({ kind: 'warn', text: cancelledText(run.cancel).replace('The last run was cancelled.', 'Re-scrape was cancelled.') })
      return
    }
    if (run?.import?.nothingSaved === 'no_usable_source') {
      setRunToast({ kind: 'warn', text: 'Re-scrape found nothing usable: no source gave a usable result, so the list was not changed. The event log is in the Activity tab.' })
      return
    }
    if (!run || run.status === 'failed' || run.status === 'interrupted') {
      setRunToast({ kind: 'error', text: run?.status === 'interrupted' ? 'Re-scrape was interrupted. It is not resumed: start it again when you want fresh jobs.' : 'Re-scrape failed. The event log is in the Activity tab.' })
      return
    }
    try {
      const { total, scored } = await importLatestRun({ serverList: serverOn, setState })
      if (serverOn) refreshList()
      const { queue, shortfall } = waitingFigures(run)
      const left = queue > 0 ? `${queue} ${queue === 1 ? 'ad is' : 'ads are'} still waiting` : shortfall > 0 ? `the list is ${shortfall} short of its target` : 'some paid work is still waiting'
      setRunToast(run.status === 'waiting'
        ? { kind: 'warn', text: `Re-scrape finished, but ${left}: a limit stopped the paid steps (${total} jobs, ${scored} with a fit score). The next Re-scrape continues; Activity says which limit.` }
        : { kind: 'success', text: `Re-scrape done: ${total} jobs, ${scored} with a fit score.` })
    } catch (e) {
      setRunToast({ kind: 'error', text: `Re-scrape finished, but the new jobs could not be loaded: ${e.message}` })
    }
  }, [routeEnabled, serverOn, refreshList])

  const [skipJobspyOnce, setSkipJobspyOnce] = useState(false)
  const rescrape = useRescrapeRun({ enabled: pipelineApiAvailable, onFinished: handleRescrapeFinished })

  const handleRerunDiscovery = async () => {
    setRerunning(true)
    setBusyAction('scrape')
    setRunToast(null)
    try {
      const intelligence = loadIntelligence()
      if (!intelligence?.searchStrategy?.jobSpySearchTerms?.length) {
        throw new Error('Run candidate intelligence generation first (Module 2).')
      }
      await rescrape.start({
        providers: 'serbia', country: searchCountry(profile, intelligence), intelligence, profile,
        ...(skipJobspyOnce ? { excludeProviders: ['jobspy'] } : {}), // this run only; the saved switch is not touched
      })
      setSkipJobspyOnce(false) // "this time" means one run
    } catch (e) {
      setRunToast({ kind: 'error', text: `Re-scrape did not start: ${e.message}` })
    } finally {
      setRerunning(false)
      setBusyAction(null)
    }
  }

  const handleRescore = useCallback(async () => {
    setRerunning(true)
    setBusyAction('score')
    setRunToast(null)
    try {
      const run = await runScoring()
      const { total, scored } = await importLatestRun({ serverList: serverOn, setState })
      refreshList()
      const text = `Re-scored ${total} jobs, ${scored} with a fit score.`
      setRunToast(run?.keptSynced === false
        ? { kind: 'warn', text: `${text} Your kept and applied ads could not be registered for scoring, so some may be missing from this run. Check the server, then Re-score again.` }
        : { kind: 'success', text })
    } catch (e) {
      setRunToast({ kind: 'error', text: `Re-score failed: ${e.message}` })
    } finally {
      setRerunning(false)
      setBusyAction(null)
      // A finished scoring run settles "scoring behind"; without this the banner stays after a cancelled Re-scrape.
      rescrape.refresh()
    }
  }, [rescrape, serverOn, refreshList])

  const scrapeRunning = rescrape.view.active || (rerunning && busyAction === 'scrape')
  const scoreRunning = rerunning && busyAction === 'score'
  const runningSource = rescrape.view.active ? currentSource(rescrape.view.events) : ''

  const handleTabChange = (tab) => {
    setActiveTab(tab)
    persistJobsTab(tab)
  }

  // A finished pipeline run (or "load scored jobs") with the server's list: the browser's rows are brought up to date and the list is read again.
  const handleRefreshFromRun = useCallback(async (payload) => {
    try {
      await importLatestRun({ serverList: true, setState, adopt: tailoredRows(payload) })
      refreshList()
    } catch (e) {
      setRunToast({ kind: 'error', text: `The new jobs could not be loaded: ${e.message}` })
    }
  }, [refreshList])

  const handleImport = useCallback((next) => {
    setState(next)
  }, [])

  const handleJobAdded = useCallback((job, openDetails, result) => {
    setAddJobOpen(false)
    if (openDetails) openJobPage(job.jobId)
    setAddNote(result.scored
      ? { text: `Added “${job.title}” and scored it.`, jobId: job.jobId, retry: false }
      : { text: `Added “${job.title}” as Unreviewed. ${result.message}`, jobId: job.jobId, retry: !result.noDescription })
  }, [])

  // Opens the form with what the ad gave. Nothing is saved until Save.
  const handleAddFromRow = useCallback((row) => {
    setAddInitial({ title: row.title, company: row.company, jobUrl: row.jobUrl })
    setAddJobOpen(true)
  }, [])

  const handleScoreNow = useCallback(async (jobId, title) => {
    setAddNote((prev) => ({ ...prev, busy: true }))
    const result = await scoreStoredJob(jobId)
    setAddNote(result.ok
      ? { text: `Scored “${title}”.`, jobId, retry: false }
      : { text: result.message, jobId, retry: result.reason !== 'duplicate' })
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

  const handleHealthChange = useCallback((h) => {
    setHealth(h)
    setPipelineState(() => updatePipelineState(derivePipelineStateFromHealth(h, state.jobs)))
  }, [state.jobs])

  const handleFilterChange = useCallback((patch) => {
    setState((prev) => updateFilters(prev, patch))
  }, [])

  // The server is written first. A failed write (unreachable or refused) changes nothing, here or in the browser's list.
  const actions = useJobListActions({ list, state, setState, profile, setSelectedJob })
  const {
    tailorAsk, setTailorAsk, runBulkTailor,
  } = actions

  return (
    <div className="space-y-6">
      {tailorAsk && (
        <TailorConfirmDialog
          opts={{ ...tailorAsk, profile }}
          onClose={() => setTailorAsk(null)}
          onConfirm={() => runBulkTailor(tailorAsk, { confirm: true })}
          onRuleBased={() => runBulkTailor(tailorAsk, { noLlm: true })}
        />
      )}
      <HeaderPortal>
        <Tabs tabs={JOB_TABS} active={activeTab} onChange={handleTabChange} compact />
        {activeTab === 'jobs' && <JobsHeaderActions hasJobs={hasJobs} listed={listed} meta={state.meta} onAdd={() => { setAddInitial(null); setAddJobOpen(true) }} />}
      </HeaderPortal>

      <ToastStack>
            {runToast && (
              <Toast
                key={`run-${runToast.kind}-${runToast.text}`}
                kind={runToast.kind}
                autoHideMs={runToast.kind === 'success' ? TOAST_AUTO_HIDE_MS : null}
                onDismiss={() => setRunToast(null)}
              >
                <span>{runToast.text}</span>
              </Toast>
            )}
            {activeTab === 'jobs' && addNote && (
              <Toast key="add-note" onDismiss={() => setAddNote(null)}>
                <span>{addNote.text}</span>
                {addNote.retry && (
                  <Button variant="secondary" className="ml-2 !min-h-0 !py-1 !text-xs" disabled={addNote.busy} onClick={() => handleScoreNow(addNote.jobId, state.jobs.find((j) => j.jobId === addNote.jobId)?.title ?? 'the job')}>
                    {addNote.busy ? 'Scoring…' : 'Score now'}
                  </Button>
                )}
              </Toast>
            )}
            {activeTab === 'jobs' && notices.filter((notice) => !closedNotices.has(notice.text)).map((notice) => (
              <Toast
                key={notice.text}
                kind={notice.kind === 'error' ? 'error' : 'info'}
                autoHideMs={notice.kind === 'error' ? null : TOAST_AUTO_HIDE_MS}
                onDismiss={() => closeNotice(notice.text)}
              >
                <span>{notice.text}</span>
                {notice.retry && <Button variant="secondary" className="ml-2 !min-h-0 !py-1 !text-xs" disabled={serverOn ? serverList.status === 'loading' : allAds.status === 'loading'} onClick={serverOn ? serverList.reload : refetchAllAds}>Try again</Button>}
              </Toast>
            ))}
      </ToastStack>

      {activeTab === 'jobs' && (
        <>
          {addJobOpen && <AddJobDialog initial={addInitial} onClose={() => setAddJobOpen(false)} onSaved={handleJobAdded} />}

          {pipelineApiAvailable && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
              <Button onClick={handleRerunDiscovery} disabled={rerunning || rescrape.view.active || !pipelineApiAvailable}>
                {scrapeRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {scrapeRunning ? `Running…${runningSource ? ` ${sourceLabel(runningSource)}` : ''}` : 'Re-scrape jobs'}
              </Button>
              <Button variant="secondary" onClick={handleRescore} disabled={rerunning || rescrape.view.active}>
                {scoreRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {scoreRunning ? 'Running… scoring' : 'Re-score'}
              </Button>
              <label className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-400" title="Skips LinkedIn for this run only; the switch in Settings > Sources stays as it is.">
                <input
                  type="checkbox"
                  checked={skipJobspyOnce}
                  disabled={rerunning || rescrape.view.active}
                  onChange={(e) => setSkipJobspyOnce(e.target.checked)}
                  className="rounded border-stone-300 text-teal-600 focus:ring-teal-500"
                />
                Skip LinkedIn this time
              </label>
              <RescrapeProgress view={rescrape.view} />
            </div>
          )}

          <JobsListTab list={list} actions={actions} state={state} profile={profile} pipelineApiAvailable={pipelineApiAvailable} autoLoadNote={autoLoadNote} onFilterChange={handleFilterChange} onApply={setApplyJob} onJobSelect={setSelectedJob} onAddFromRow={handleAddFromRow} />
        </>
      )}

      {activeTab === 'pipeline' && (
        <div className="space-y-6">
          <PipelineHealthPanel health={health} pipelineState={pipelineState} />
          <PipelineOrchestrator state={state} onImport={handleImport} onHealthChange={handleHealthChange} onRefresh={serverOn ? handleRefreshFromRun : null} />
          <JobImportPanel state={state} onImport={handleImport} />
          {pipelineApiAvailable && <JobUrlImport onImported={handleUrlImported} />}
        </div>
      )}

      {activeTab === 'analytics' && (
        <div className="space-y-6">
          {hasJobs ? (
            <>
              <ApplicationDashboard stats={stats} />
              <JobDiscoverySummary stats={stats} meta={state.meta} />
            </>
          ) : (
            <p className="text-sm text-stone-600 dark:text-stone-400">No job data yet. Run the pipeline or import jobs.</p>
          )}
        </div>
      )}

      {activeTab === 'activity' && (
        <div className="space-y-6">
          <Card title="Latest Re-scrape" description="Every event of the most recent Re-scrape. Older runs are in the history below.">
            <RescrapeEventLog view={rescrape.view} />
          </Card>
          <ActivityScreen />
        </div>
      )}

      {applyJob && <QuickApplyDialog job={stripDisplayFields(applyJob)} cache={applications} onClose={() => setApplyJob(null)} />}

      <JobDetailDrawer
        job={selectedJob}
        onClose={() => setSelectedJob(null)}
        apiAvailable={pipelineApiAvailable}
      />
    </div>
  )
}
