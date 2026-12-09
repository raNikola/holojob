import { useCallback, useEffect, useState } from 'react'
import Alert from '../ui/Alert'
import JobsListTab from './JobsListTab'
import PipelineTab from './PipelineTab'
import JobsHeaderActions from './JobsHeaderActions'
import Button from '../ui/Button'
import Card from '../ui/Card'
import Tabs from '../ui/Tabs'
import AnalyticsTab from './AnalyticsTab'
import { migrateLegacyDiscoveryOptions } from '../../modules/sources/sourcesClient'
import AddJobDialog from './AddJobDialog'
import { openJobPage } from '../../modules/jobs/jobRoute'
import { scoreStoredJob } from '../../modules/jobs/manualScoring'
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
import QuickApplyDialog from './QuickApplyDialog'
import { useJobsSync } from '../../hooks/useJobs'
import { loadJobsTab, persistJobsTab } from '../../modules/appNavigation'
import { importJobsFromFile, loadJobs, saveJobs, updateFilters } from '../../modules/jobs/jobStorage'
import { runScoring } from '../../modules/jobs/pipelineRunner'
import { useRescrapeRun } from '../../modules/jobs/useRescrapeRun'
import { RescrapeEventLog } from './RescrapeProgress'
import ActivityScreen from '../activity/ActivityScreen'
import { cancelledText } from '../../modules/jobs/rescrapeRun'
import { loadIntelligence } from '../../modules/intelligence/intelligenceExport'
import { useProfile } from '../../context/ProfileContext'
import { HeaderPortal } from '../layout/HeaderSlot'
import { TOAST_AUTO_HIDE_MS, Toast, ToastStack } from '../ui/Toast'
import { useJobList } from '../../modules/jobs/useJobList'
import { useJobListActions } from '../../modules/jobs/useJobListActions'
import { importLatestRun, refreshStoredRowsOnLoad } from '../../modules/jobs/screenLoad'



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
  const [addInitial, setAddInitial] = useState(null)
  const [selectedJob, setSelectedJob] = useState(null)
  const [applyJob, setApplyJob] = useState(null) // the job whose Applied form is open; nothing is written until it is saved
  const [rerunning, setRerunning] = useState(false)
  // Which button's work this page is waiting on ('full' | 'pending' | 'score', the ids the Pipeline buttons use), and the end-of-run toast (errors stay until closed).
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
      }
    })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- read once, when the screen opens (demo mode is settled by then)

  const list = useJobList({ state, setState, profile, demoMode, pipelineApiAvailable })
  const {
    routeEnabled, serverOn, allAds, refetchAllAds, applications, listed, serverList, refreshList, stats, figures, notices, hasJobs,
  } = list

  const handleRescrapeFinished = useCallback(async (run) => {
    const what = run?.runType === 'pending' ? 'Process pending jobs' : 'Run full pipeline'
    if (routeEnabled) refreshList() // the ledger may have moved even if the scored file below cannot be read
    if (run?.status === 'cancelled') {
      setRunToast({ kind: 'warn', text: cancelledText(run.cancel, run.runType).replace('The last run was cancelled.', `${what} was cancelled.`) })
      return
    }
    if (run?.import?.nothingSaved === 'no_usable_source') {
      setRunToast({ kind: 'warn', text: `${what} found nothing usable: no source gave a usable result, so the list was not changed. The event log is in the Activity tab.` })
      return
    }
    if (!run || run.status === 'failed' || run.status === 'interrupted') {
      setRunToast({ kind: 'error', text: run?.status === 'interrupted' ? `${what} was interrupted. It is not resumed: start it again when you want it.` : `${what} failed. The event log is in the Activity tab.` })
      return
    }
    try {
      const { total, scored } = await importLatestRun({ serverList: serverOn, setState })
      if (serverOn) refreshList()
      const { queue, shortfall } = waitingFigures(run)
      const left = queue > 0 ? `${queue} ${queue === 1 ? 'ad is' : 'ads are'} still waiting` : shortfall > 0 ? `the list is ${shortfall} short of its target` : 'some paid work is still waiting'
      setRunToast(run.status === 'waiting'
        ? { kind: 'warn', text: `${what} finished, but ${left}: a limit stopped the paid steps (${total} jobs, ${scored} with a fit score). The next run continues; Activity says which limit.` }
        : { kind: 'success', text: `${what} done: ${total} jobs, ${scored} with a fit score.` })
    } catch (e) {
      setRunToast({ kind: 'error', text: `${what} finished, but the new jobs could not be loaded: ${e.message}` })
    }
  }, [routeEnabled, serverOn, refreshList])

  const rescrape = useRescrapeRun({ enabled: pipelineApiAvailable, onFinished: handleRescrapeFinished })

  // Both server runs start the same way (`rescrape.start`); only the mode differs. `excluded` is the one-off source choice of this run: never saved.
  const startRun = async (request, failedText) => {
    setRerunning(true)
    setBusyAction(request.mode === 'pending' ? 'pending' : 'full')
    setRunToast(null)
    try {
      await rescrape.start(request)
    } catch (e) {
      setRunToast({ kind: 'error', text: `${failedText}: ${e.message}` })
    } finally {
      setRerunning(false)
      setBusyAction(null)
    }
  }

  const handleRunFull = (excluded = []) => {
    const intelligence = loadIntelligence()
    if (!intelligence?.searchStrategy?.jobSpySearchTerms?.length) {
      setRunToast({ kind: 'error', text: 'Run full pipeline did not start: run candidate intelligence generation first (Module 2).' })
      return undefined
    }
    return startRun({ mode: 'full', providers: 'serbia', country: searchCountry(profile, intelligence), intelligence, profile, excludeProviders: excluded }, 'Run full pipeline did not start')
  }

  // Process pending jobs searches nothing, so it needs no search terms: it works on what the list already holds.
  const handleProcessPending = () => startRun({ mode: 'pending', intelligence: loadIntelligence(), profile }, 'Process pending jobs did not start')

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
        ? { kind: 'warn', text: `${text} Your kept and applied ads could not be registered for scoring, so some may be missing from this run. Check the server, then Recalculate scores again.` }
        : { kind: 'success', text })
    } catch (e) {
      setRunToast({ kind: 'error', text: `Recalculate scores failed: ${e.message}` })
    } finally {
      setRerunning(false)
      setBusyAction(null)
      // A finished scoring run settles "scoring behind"; without this the banner stays after a cancelled run.
      rescrape.refresh()
    }
  }, [rescrape, serverOn, refreshList])

  const handleTabChange = (tab) => {
    setActiveTab(tab)
    persistJobsTab(tab)
  }

  // "Import scored jobs" (Advanced tools): the scored list the server holds. With the server's list the rows the browser holds are brought up to date instead.
  const handleLoadScored = useCallback(async () => {
    await importLatestRun({ serverList: serverOn, setState })
    if (serverOn) refreshList()
  }, [serverOn, refreshList])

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

          {rescrape.view.active && (
            <Alert variant="info">A run is going. Its progress is in the Pipeline tab, and this list is read again when it ends.</Alert>
          )}

          <JobsListTab list={list} actions={actions} state={state} profile={profile} pipelineApiAvailable={pipelineApiAvailable} autoLoadNote={autoLoadNote} onFilterChange={handleFilterChange} onApply={setApplyJob} onJobSelect={setSelectedJob} onAddFromRow={handleAddFromRow} />
        </>
      )}

      {activeTab === 'pipeline' && (
        <PipelineTab
          figures={figures} health={health} state={state} rescrape={rescrape} busyAction={busyAction} rerunning={rerunning} apiAvailable={pipelineApiAvailable}
          onRunFull={handleRunFull} onProcessPending={handleProcessPending} onRecalculate={handleRecalculate}
          onImport={handleImport} onUrlImported={handleUrlImported} onLoadScored={handleLoadScored}
        />
      )}

      {activeTab === 'analytics' && <AnalyticsTab figures={figures} stats={stats} hasJobs={hasJobs} />}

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
