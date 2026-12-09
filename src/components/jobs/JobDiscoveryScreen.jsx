import { useCallback, useState } from 'react'
import Alert from '../ui/Alert'
import JobsListTab from './JobsListTab'
import PipelineTab from './PipelineTab'
import JobsHeaderActions from './JobsHeaderActions'
import Button from '../ui/Button'
import Card from '../ui/Card'
import Tabs from '../ui/Tabs'
import AnalyticsTab from './AnalyticsTab'
import AddJobDialog from './AddJobDialog'
import { openJobPage } from '../../modules/jobs/jobRoute'
import { scoreStoredJob } from '../../modules/jobs/manualScoring'
import { stripDisplayFields } from '../../modules/jobs/allAds'
import JobDetailDrawer from './JobDetailDrawer'
import TailorConfirmDialog from './TailorConfirmDialog'
import QuickApplyDialog from './QuickApplyDialog'
import { loadJobsTab, persistJobsTab } from '../../modules/appNavigation'
import { RescrapeEventLog } from './RescrapeProgress'
import ActivityScreen from '../activity/ActivityScreen'
import { useProfile } from '../../context/ProfileContext'
import { useJobsHolder } from '../../context/JobsHolder'
import { HeaderPortal } from '../layout/HeaderSlot'
import { TOAST_AUTO_HIDE_MS, Toast, ToastStack } from '../ui/Toast'
import { useJobListActions } from '../../modules/jobs/useJobListActions'

const JOB_TABS = [
  { id: 'jobs', label: 'Jobs' },
  { id: 'pipeline', label: 'Pipeline' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'activity', label: 'Activity' },
]

export default function JobDiscoveryScreen() {
  const { profile } = useProfile()
  // The list, the runs and their handlers are the holder's (context/JobsHolder.jsx): this screen only shows them, so leaving the tab loses nothing.
  const {
    state, setState, list, listWait, refresh, autoLoadNote, pipelineApiAvailable, health, rescrape, busyAction, rerunning, runToast, setRunToast,
    handleRunFull, handleProcessPending, handleRecalculate, handleLoadScored, handleImport, handleUrlImported, handleFilterChange,
  } = useJobsHolder()
  const [activeTab, setActiveTab] = useState(loadJobsTab)
  const [addInitial, setAddInitial] = useState(null)
  const [selectedJob, setSelectedJob] = useState(null)
  const [applyJob, setApplyJob] = useState(null) // the job whose Applied form is open; nothing is written until it is saved
  const [addJobOpen, setAddJobOpen] = useState(false)
  const [addNote, setAddNote] = useState(null)
  // List notices closed (or timed out) in this visit, by text; a notice whose text changes shows again.
  const [closedNotices, setClosedNotices] = useState(() => new Set())
  const closeNotice = useCallback((text) => setClosedNotices((prev) => new Set(prev).add(text)), [])

  const {
    serverOn, allAds, refetchAllAds, applications, listed, serverList, figures, stats, notices, hasJobs,
  } = list

  const handleTabChange = (tab) => {
    setActiveTab(tab)
    persistJobsTab(tab)
  }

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
        {activeTab === 'jobs' && <JobsHeaderActions hasJobs={hasJobs} listed={listed} meta={state.meta} onRefresh={refresh} refreshing={listWait.first} onAdd={() => { setAddInitial(null); setAddJobOpen(true) }} />}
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

          <JobsListTab list={list} wait={listWait} actions={actions} state={state} profile={profile} pipelineApiAvailable={pipelineApiAvailable} autoLoadNote={autoLoadNote} onFilterChange={handleFilterChange} onApply={setApplyJob} onJobSelect={setSelectedJob} onAddFromRow={handleAddFromRow} />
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
