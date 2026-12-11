import { useEffect, useMemo, useRef, useState } from 'react'
import Alert from '../ui/Alert'
import Button from '../ui/Button'
import Card from '../ui/Card'
import PipelineStrip from './PipelineStrip'
import PipelineActions from './PipelineActions'
import PipelineHealthPanel from './PipelineHealthPanel'
import RescrapeProgress from './RescrapeProgress'
import JobImportPanel from './JobImportPanel'
import JobUrlImport from './JobUrlImport'
import { useRunHistory } from '../../modules/activity/useRunHistory'
import { currentSource } from '../../modules/jobs/rescrapeRun'
import { lastPaidRun, stripOf } from '../../modules/jobs/pipelineView'
import { InlineLoading } from '../ui/Loading'
import { sourceLabel } from '../../modules/sources/sourceLabel'
import { Notify } from '../../context/ToastContext'

/**
 * The Pipeline tab (owner brief 2026-12-09): the state of the list and the last run, the three runs, the import actions, the health of what the pipeline needs.
 * The run itself is the screen's (`useRescrapeRun`, the toasts and the reload after a run stay there): this tab starts it and shows its progress.
 */
export default function PipelineTab({
  figures, health, state, rescrape, busyAction, rerunning, apiAvailable,
  onRunFull, onProcessPending, onCheckExpired, onRecalculate, onImport, onUrlImported, onLoadScored,
}) {
  const history = useRunHistory()
  const { refresh } = history
  const wasActive = useRef(false)
  const [loadingScored, setLoadingScored] = useState(false)
  const [loadError, setLoadError] = useState(null)

  // The strip reads the last run: it is read again when a run that was going has ended.
  useEffect(() => {
    if (wasActive.current && !rescrape.view.active) refresh()
    wasActive.current = rescrape.view.active
  }, [rescrape.view.active, refresh])

  const strip = useMemo(() => stripOf({ figures, run: lastPaidRun(history.runs) }), [figures, history.runs])
  // Which button the page is waiting on: a run the server holds (full or pending, by its record) or a local scoring.
  const serverRun = rescrape.view.active ? (rescrape.view.run?.runType === 'pending' ? 'pending' : rescrape.view.run?.runType === 'expiry' ? 'expiry' : 'full') : ''
  const running = serverRun || (rerunning ? busyAction : '')
  const { view } = rescrape
  const cancel = { runId: view.run?.runId, enabled: view.active && view.run?.orchestrator === 'rescrape', requested: Boolean(view.cancelRequested) }
  const runningSource = rescrape.view.active ? sourceLabel(currentSource(rescrape.view.events)) : ''

  const loadScored = async () => {
    setLoadError(null)
    setLoadingScored(true)
    try {
      await onLoadScored()
    } catch (error) {
      setLoadError(error.message)
    } finally {
      setLoadingScored(false)
    }
  }

  return (
    <div className="space-y-6">
      {(history.status === 'idle' || (history.status === 'loading' && history.runs.length === 0)) && <InlineLoading label="Loading the last run…" />}
      <PipelineStrip strip={strip} />
      {apiAvailable ? (
        <>
          <PipelineActions busy={false} running={running} runningSource={runningSource} cancel={cancel} onRunFull={onRunFull} onProcessPending={onProcessPending} onCheckExpired={onCheckExpired} onRecalculate={onRecalculate} />
          <RescrapeProgress view={rescrape.view} />
        </>
      ) : (
        <Alert variant="info" title="The server is not reachable">Runs need the server. Importing from a file below still works.</Alert>
      )}
      <PipelineHealthPanel health={health} />
      <JobImportPanel state={state} onImport={onImport} />
      {apiAvailable && <JobUrlImport onImported={onUrlImported} />}
      <details className="rounded-xl border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-stone-700 dark:text-stone-300">Advanced tools</summary>
        <div className="space-y-3 border-t border-stone-200 px-4 py-4 dark:border-stone-800">
          <Card title="Import scored jobs" description="Loads the scored list the server holds into this browser. Use it when the list on screen looks older than the last run." className="!p-4">
            <Notify when={loadError} kind="failed" title="Failed to import scored jobs">{loadError}</Notify>
            <Button variant="secondary" onClick={loadScored} disabled={loadingScored || !apiAvailable}>{loadingScored ? 'Loading…' : 'Import scored jobs'}</Button>
          </Card>
        </div>
      </details>
    </div>
  )
}
