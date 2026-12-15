import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import Alert from '../ui/Alert'
import Badge from '../ui/Badge'
import Button from '../ui/Button'
import Card from '../ui/Card'
import LiveRunPanel from './LiveRunPanel'
import RunDetails from './RunDetails'
import { BusyArea, LoadingState } from '../ui/Loading'
import { useDelayedFlag } from '../../hooks/useDelayedFlag'
import { useRunHistory } from '../../modules/activity/useRunHistory.js'
import {
  NUMBER_HELP, OUTCOME_IDS, OUTCOME_LABELS, OUTCOME_TONES, PROOF_HELP, RETENTION_NOTE, RUN_TYPE_LABELS, costText, filterRuns, formatDuration, formatTime, outcomeLabel, outcomeOf, expirySummary, paidSummary, protectedSummary,
  isSkippedOccurrence, runTypeLabel, savedShort, show, statusSentence, stepLines, triggerText,
  recommendedNowText,
} from '../../modules/activity/runView.js'
import { Notify } from '../../context/ToastContext'
import { loadJobs } from '../../modules/jobs/jobStorage'
import { takePendingActivityRun } from '../../modules/appNavigation'
import { markNoticeSeen } from '../../modules/schedule/noticeClient'
import { isServerListActive } from '../../modules/jobs/serverListSwitch'
import { useServerStats } from '../../modules/jobs/useServerStats'

const muted = 'text-stone-500 dark:text-stone-400'

function Figure({ label, value }) {
  return (
    <div className="min-w-[5.5rem]">
      <dt className={`text-xs ${muted}`}>{label}</dt>
      <dd className={value === 'Not recorded' ? `text-sm ${muted}` : 'text-sm font-semibold tabular-nums'}>{value}</dd>
    </div>
  )
}

function RunCard({ run, open, onToggle, recommendedNow = null }) {
  const sentence = statusSentence(run)
  const paid = paidSummary(run)
  const expiry = expirySummary(run)
  const left = protectedSummary(run)
  const id = `run-details-${run.runId}`
  return (
    <li id={`run-${run.runId}`} className="rounded-lg border border-stone-200 p-3 dark:border-stone-800" data-testid="run-row">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{runTypeLabel(run)}</span>
        <span className="text-sm">{formatTime(run.startedAt)}</span>
        <Badge variant={OUTCOME_TONES[outcomeOf(run)] ?? 'low'}>{outcomeLabel(run)}</Badge>
        <span className={`text-sm ${muted}`}>{triggerText(run)}</span>
        <span className={`text-sm ${muted}`}>{run.status === 'running' ? 'In progress' : formatDuration(run.durationSeconds)}</span>
        <span className={`text-sm ${muted}`}>{run.issuesCount === 0 ? 'No issues' : `${run.issuesCount} ${run.issuesCount === 1 ? 'issue' : 'issues'}`}</span>
      </div>
      {!isSkippedOccurrence(run) && (
        <p className={`mt-1 text-sm ${muted}`} data-testid="run-facts">
          {Number.isFinite(run.counts.new) ? `${run.counts.new.toLocaleString()} new ${run.counts.new === 1 ? 'job' : 'jobs'}` : 'New jobs not recorded'} · {costText(run)}
        </p>
      )}
      {stepLines(run).length > 0 && <ul className={`mt-1 flex flex-wrap gap-x-4 text-xs ${muted}`} aria-label="Steps">{stepLines(run).map((line) => <li key={line}>{line}</li>)}</ul>}
      {!run.classification && !isSkippedOccurrence(run) && !['recalculate', 'pending', 'expiry'].includes(run.runType) && (
        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
          <Figure label="Returned" value={show(run.counts.returned)} />
          <Figure label="Collected" value={show(run.counts.collected)} />
          <Figure label="Saved (new)" value={savedShort(run)} />
          <Figure label="Filtered out" value={show(run.counts.filteredOut)} />
        </dl>
      )}
      {sentence && <p className="mt-2 text-sm text-stone-700 dark:text-stone-300">{sentence}</p>}
      {paid && (
        <div className="mt-2 text-sm text-stone-700 dark:text-stone-300" data-testid="paid-summary">
          {recommendedNow && <p className="font-medium" data-testid="recommended-now" title="Read from the Jobs list as it stands now, not recorded by the run. The walk's progress below is the run's own count.">{recommendedNow}</p>}
          <p>{paid.headline}</p>
          {paid.lines.length > 0 && <ul className="mt-1 list-disc pl-5">{paid.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
        </div>
      )}
      {expiry && (
        <div className="mt-2 text-sm text-stone-700 dark:text-stone-300" data-testid="expiry-summary">
          <p>{expiry.headline}</p>
          {expiry.lines.length > 0 && <ul className="mt-1 list-disc pl-5">{expiry.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
        </div>
      )}
      {left && (
        <div className="mt-2 text-sm text-stone-700 dark:text-stone-300" data-testid="protected-summary">
          <p className="font-medium">{left.headline}</p>
          {left.lines.length > 0 && <ul className="mt-1 list-disc pl-5">{left.lines.map((line) => <li key={line.key}>{line.text}</li>)}</ul>}
        </div>
      )}
      <button
        type="button"
        className="mt-2 text-sm font-medium text-stone-700 underline underline-offset-2 dark:text-stone-300"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      >
        {open ? 'Hide details' : 'Details'}
      </button>
      {open && <div id={id}><RunDetails run={run} recommendedNow={recommendedNow} /></div>}
    </li>
  )
}

/** The run history, read-only (S7b). It asks the server on open, on Refresh and on "Show more", and never on a timer. */
export default function ActivityScreen({ fetchFn }) {
  const history = useRunHistory({ fetchFn })
  useEffect(() => { markNoticeSeen() }, []) // opening Activity is the look the notice waits for: the server moves its marker and the badge goes
  const [open, setOpen] = useState(() => new Set())
  const toggle = (runId) => setOpen((was) => {
    const next = new Set(was)
    if (next.has(runId)) next.delete(runId)
    else next.add(runId)
    return next
  })
  const [filters, setFilters] = useState({ type: '', outcome: '' })
  // A run asked for from outside (the Last run (i) in Settings, the notice): it opens expanded and scrolls into view once the history holds it.
  const [focusId, setFocusId] = useState(takePendingActivityRun)
  const wanted = focusId && history.runs.some((run) => run.runId === focusId) ? focusId : null
  useEffect(() => {
    if (!wanted) return
    setOpen((was) => new Set(was).add(wanted))
    setFilters({ type: '', outcome: '' }) // a filter must not hide the run that was asked for
    setFocusId(null)
    requestAnimationFrame(() => document.getElementById(`run-${wanted}`)?.scrollIntoView?.({ block: 'start' }))
  }, [wanted])
  const shown = filterRuns(history.runs, filters)
  const busy = history.status === 'loading'
  const updating = useDelayedFlag(busy && history.runs.length > 0) // a refresh with runs held: they stay, dimmed, once the wait is real
  const [notice, setNotice] = useState(null)
  const going = history.runs.find((run) => run.status === 'running') ?? null
  // The Recommended window is the list's figure now (the Jobs screen's own code path, via the list route's counts), shown on the newest finished run only: an older run did not leave it.
  const stored = useMemo(() => loadJobs().jobs, [])
  const listStats = useServerStats({ enabled: isServerListActive(), stored })
  const recommendedNow = recommendedNowText(listStats)
  const latestFinished = history.runs.find((run) => run.paid && run.status !== 'running') ?? null

  // The run this screen was watching has ended: the list is read once more. Its card then carries the outcome in words (the S6 texts),
  // so the same sentence is not repeated in a notice.
  const refreshHistory = history.refresh
  const runEnded = useCallback(() => { refreshHistory() }, [refreshHistory])

  return (
    <div className="space-y-4">
      <Card
        title="Activity"
        description="What each run read, kept and saved, and why a source did or did not count as proven."
        action={
          <Button variant="secondary" onClick={history.refresh} disabled={busy}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Refresh
          </Button>
        }
      >
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">What the numbers mean</summary>
          <dl className="mt-2 space-y-1">
            {NUMBER_HELP.map(([label, help]) => (
              <div key={label}><dt className="inline font-medium">{label}: </dt><dd className="inline">{help}</dd></div>
            ))}
          </dl>
          <p className={`mt-2 ${muted}`}>{PROOF_HELP}</p>
        </details>
      </Card>

      <Notify when={notice} token={notice} kind={notice?.tone === 'error' ? 'failed' : 'edited'} title={notice?.tone === 'error' ? 'Run refused' : 'Run'}>{notice?.text}</Notify>

      {going && <LiveRunPanel key={going.runId} run={going} fetchFn={fetchFn} onFinished={runEnded} onNotice={(answer) => setNotice({ text: answer.message, tone: answer.kind === 'refused' ? 'error' : 'info' })} />}

      {history.status === 'error' && (
        <Alert variant="error" title="The run history could not be loaded">
          <p>{history.error}</p>
          <Button className="mt-3" variant="secondary" onClick={history.refresh}>Try again</Button>
        </Alert>
      )}

      {(history.status === 'idle' || (busy && history.runs.length === 0)) && (
        <LoadingState label="Loading the run history…" />
      )}

      {history.status === 'ready' && history.runs.length === 0 && (
        <Card><p role="status">No runs yet. A run appears here once Run full pipeline, Process pending jobs or Recalculate scores has started.</p></Card>
      )}

      {history.runs.length > 0 && (
        <BusyArea active={updating} label="Updating the run history…">
        <Card>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">Run type
              <select className="rounded-md border border-stone-300 bg-white px-2 py-1 dark:border-stone-700 dark:bg-stone-900" value={filters.type} onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value }))}>
                <option value="">All</option>
                {Object.entries(RUN_TYPE_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2">Status
              <select className="rounded-md border border-stone-300 bg-white px-2 py-1 dark:border-stone-700 dark:bg-stone-900" value={filters.outcome} onChange={(e) => setFilters((f) => ({ ...f, outcome: e.target.value }))}>
                <option value="">All</option>
                {OUTCOME_IDS.map((id) => <option key={id} value={id}>{OUTCOME_LABELS[id]}</option>)}
              </select>
            </label>
            {shown.length !== history.runs.length && <span className={muted}>{shown.length} of {history.runs.length} loaded runs</span>}
          </div>
          {shown.length === 0 && <p role="status" className={muted}>No loaded run matches these filters.{history.next ? ' Show more loads older runs.' : ''}</p>}
          <ul className="space-y-3" aria-label="Runs, newest first">
            {shown.map((run) => <RunCard key={run.runId} run={run} open={open.has(run.runId)} onToggle={() => toggle(run.runId)} recommendedNow={run.runId === latestFinished?.runId ? recommendedNow : null} />)}
          </ul>
          {history.next && (
            <div className="mt-4">
              <Button variant="secondary" onClick={history.loadMore} disabled={history.more === 'loading'}>
                {history.more === 'loading' ? 'Loading…' : 'Show more'}
              </Button>
              {history.more === 'error' && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{history.moreError} Press Show more to try again.</p>}
            </div>
          )}
          <p className={`mt-4 text-xs ${muted}`}>{RETENTION_NOTE}</p>
        </Card>
        </BusyArea>
      )}
    </div>
  )
}
