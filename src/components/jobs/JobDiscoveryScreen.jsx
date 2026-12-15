import { useCallback, useEffect, useRef, useState } from 'react'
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
import { OPEN_JOBS_TAB_EVENT, loadJobsTab, persistJobsTab } from '../../modules/appNavigation'
import { RescrapeEventLog } from './RescrapeProgress'
import ActivityScreen from '../activity/ActivityScreen'
import { useProfile } from '../../context/ProfileContext'
import { useJobsHolder } from '../../context/JobsHolder'
import { HeaderPortal } from '../layout/HeaderSlot'
import { useToast } from '../../context/ToastContext'
import { useNoticeCount } from '../../modules/schedule/noticeClient'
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
    state, setState, list, listWait, refresh, autoLoadNote, pipelineApiAvailable, health, rescrape, busyAction, rerunning,
    handleRunFull, handleProcessPending, handleCheckExpired, handleRecalculate, handleLoadScored, handleImport, handleUrlImported, handleFilterChange,
  } = useJobsHolder()
  const [activeTab, setActiveTab] = useState(loadJobsTab)
  const noticeCount = useNoticeCount()
  const [addInitial, setAddInitial] = useState(null)
  const [selectedJob, setSelectedJob] = useState(null)
  const [applyJob, setApplyJob] = useState(null) // the job whose Applied form is open; nothing is written until it is saved
  const [addJobOpen, setAddJobOpen] = useState(false)
  const { toast, dismiss } = useToast()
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

  // Another part of the app (the run toast) can ask for a tab.
  useEffect(() => {
    const open = (event) => { if (event.detail?.tab) setActiveTab(event.detail.tab) }
    window.addEventListener(OPEN_JOBS_TAB_EVENT, open)
    return () => window.removeEventListener(OPEN_JOBS_TAB_EVENT, open)
  }, [])

  // The list's own notices (a failed read, a partial one) are toasts while the Jobs tab is open. Errors stay until closed; the others go after 15 s.
  const reloadRef = useRef(null)
  useEffect(() => {
    reloadRef.current = () => (serverOn ? serverList.status !== 'loading' && serverList.reload() : allAds.status !== 'loading' && refetchAllAds())
  })
  const noticeSignature = JSON.stringify(notices.map((n) => [n.text, n.kind, Boolean(n.retry)]))
  useEffect(() => {
    if (activeTab !== 'jobs') return undefined
    const keys = []
    for (const notice of notices) {
      if (closedNotices.has(notice.text)) continue
      const key = `list-notice:${notice.text}`
      keys.push(key)
      const failed = notice.kind === 'error'
      toast({
        key,
        kind: failed ? 'failed' : 'edited',
        title: failed ? 'Failed to read the list' : 'Job list',
        detail: notice.text,
        extra: notice.retry ? <Button variant="secondary" className="!min-h-0 !py-1 !text-xs" onClick={() => reloadRef.current()}>Try again</Button> : null,
        onClose: () => closeNotice(notice.text),
      })
    }
    return () => keys.forEach(dismiss)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, noticeSignature, closedNotices, toast, dismiss, closeNotice])

  // The result of Add job is one toast; "Score now" raises it again under the same key while it works.
  const showAdded = (job, { scored, message, retry, busy = false }) => {
    toast({
      key: 'add-note',
      kind: 'added',
      title: 'Added job',
      item: job.title,
      detail: scored ? 'Scored.' : `Unreviewed. ${message}`,
      extra: retry ? (
        <Button variant="secondary" className="!min-h-0 !py-1 !text-xs" disabled={busy} onClick={() => scoreNow(job)}>
          {busy ? 'Scoring…' : 'Score now'}
        </Button>
      ) : null,
    })
  }
  const scoreNow = async (job) => {
    showAdded(job, { scored: false, message: 'Scoring…', retry: true, busy: true })
    const result = await scoreStoredJob(job.jobId)
    if (result.ok) toast({ key: 'add-note', kind: 'edited', title: 'Scored job', item: job.title })
    else toast({ key: 'add-note', kind: 'failed', title: 'Failed to score job', item: job.title, detail: result.message })
  }

  const handleJobAdded = (job, openDetails, result) => {
    setAddJobOpen(false)
    if (openDetails) openJobPage(job.jobId)
    showAdded(job, { scored: result.scored, message: result.message, retry: !result.scored && !result.noDescription })
  }

  // Opens the form with what the ad gave. Nothing is saved until Save.
  const handleAddFromRow = useCallback((row) => {
    setAddInitial({ title: row.title, company: row.company, jobUrl: row.jobUrl })
    setAddJobOpen(true)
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
        <Tabs tabs={JOB_TABS.map((tab) => (tab.id === 'activity' ? { ...tab, badge: noticeCount } : tab))} active={activeTab} onChange={handleTabChange} compact />
        {activeTab === 'jobs' && <JobsHeaderActions hasJobs={hasJobs} listed={listed} meta={state.meta} onRefresh={refresh} refreshing={listWait.first} onAdd={() => { setAddInitial(null); setAddJobOpen(true) }} />}
      </HeaderPortal>

      {activeTab === 'jobs' && (
        <>
          {addJobOpen && <AddJobDialog initial={addInitial} onClose={() => setAddJobOpen(false)} onSaved={handleJobAdded} />}

          <JobsListTab list={list} wait={listWait} actions={actions} state={state} profile={profile} pipelineApiAvailable={pipelineApiAvailable} autoLoadNote={autoLoadNote} onFilterChange={handleFilterChange} onApply={setApplyJob} onJobSelect={setSelectedJob} onAddFromRow={handleAddFromRow} />
        </>
      )}

      {activeTab === 'pipeline' && (
        <PipelineTab
          figures={figures} health={health} state={state} rescrape={rescrape} busyAction={busyAction} rerunning={rerunning} apiAvailable={pipelineApiAvailable}
          onRunFull={handleRunFull} onProcessPending={handleProcessPending} onCheckExpired={handleCheckExpired} onRecalculate={handleRecalculate}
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
