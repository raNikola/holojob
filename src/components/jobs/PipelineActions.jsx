import { useEffect, useRef, useState } from 'react'
import { CalendarX, Loader2, Play, RefreshCw, Square, Target } from 'lucide-react'
import Button from '../ui/Button'
import Card from '../ui/Card'
import SettingsLink from '../settings/SettingsLink'
import { loadGateUsage } from '../../modules/ai/gateClient'
import { cancelRun } from '../../modules/activity/activityClient.js'
import { CANCEL_CONFIRM_TEXT, CANCEL_REQUESTED_TEXT, classifyCancel } from '../../modules/activity/liveView.js'
import { limitsOf } from '../../modules/jobs/pipelineView'

/** The run limits, read only (Settings owns them). A limit that is not set says so: no paid step runs without one. */
function Limits({ limits }) {
  const shown = (value, format) => (value === null ? 'not set' : format(value))
  return (
    <p className="text-sm text-stone-600 dark:text-stone-400">
      Limits of a run: <strong>{shown(limits?.ads ?? null, (n) => `${n.toLocaleString()} ads`)}</strong> and <strong>{shown(limits?.usd ?? null, (n) => `$${n}`)}</strong> per run. They are set in{' '}
      <SettingsLink section="ai-budget">Settings, AI budget</SettingsLink>.
      {limits && (limits.ads === null || limits.usd === null) && ' With a limit not set, no paid step runs.'}
    </p>
  )
}

const RUN_NAMES = { full: 'Run full pipeline', pending: 'Process pending jobs', expiry: 'Check expired ads', score: 'Recalculate scores' }

/** What the running state says: the run type and, for a full run, the source being read. */
export function runStatusText(running, runningSource) {
  if (!running) return ''
  return `${RUN_NAMES[running] ?? 'A run'} is running${running === 'full' && runningSource ? `: reading ${runningSource}` : ''}`
}

/**
 * The four buttons stay where they are with their own labels (owner brief 2026-12-09: no label is replaced, nothing appears or disappears). A run going
 * shows as the spinner and the status line beside them, the three run buttons disabled and Cancel enabled. Cancel asks first, then POSTs the cancel once;
 * "Cancel requested" is only that. `cancel` is `{ runId, enabled, requested }`: a run the server holds can be cancelled, Recalculate scores (a local scoring) cannot.
 */
function RunControls({ running, runningSource, locked, cancel, onRunFull, onProcessPending, onCheckExpired, onRecalculate }) {
  const [step, setStep] = useState('idle') // idle | confirming | sending
  const [said, setSaid] = useState(null)
  const [asked, setAsked] = useState(false) // this page's own cancel was accepted; the server's flag (`cancel.requested`) follows on the next poll
  const sending = useRef(false)
  const requested = Boolean(cancel?.requested) || asked
  const canCancel = Boolean(running) && Boolean(cancel?.enabled) && !requested

  useEffect(() => {
    if (!running) {
      setStep('idle')
      setSaid(null)
      setAsked(false)
    }
  }, [running])

  async function send() {
    if (sending.current) return // a second click while the first is on its way sends nothing
    sending.current = true
    setStep('sending')
    try {
      const answer = classifyCancel(await cancelRun(cancel.runId))
      if (answer.kind === 'requested') setAsked(true)
      setSaid(answer.kind === 'requested' ? null : { tone: answer.kind === 'refused' ? 'error' : 'info', text: answer.message })
    } catch (error) {
      setSaid({ tone: 'error', text: `The cancel request could not be sent (${error.message}). Nothing changed. Try again.` })
    } finally {
      sending.current = false
      setStep('idle')
    }
  }

  let status = null
  if (step === 'confirming' || step === 'sending') {
    status = (
      <span role="group" aria-label="Confirm cancel" className="flex flex-wrap items-center gap-2">
        <span>{CANCEL_CONFIRM_TEXT}</span>
        <Button variant="danger" className="!min-h-0 !py-1 !text-xs" onClick={send} disabled={step === 'sending'}>Yes, cancel the run</Button>
        <Button variant="secondary" className="!min-h-0 !py-1 !text-xs" onClick={() => setStep('idle')} disabled={step === 'sending'}>Keep running</Button>
      </span>
    )
  } else if (said) {
    // what the server answered to a cancel that was not accepted: it stays until the next cancel or the end of the run
    status = <span className={said.tone === 'error' ? 'text-red-700 dark:text-red-300' : ''}>{said.text}</span>
  } else if (running) {
    status = (
      <span className="flex items-center gap-2">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-teal-600" aria-hidden="true" />
        {requested ? `${runStatusText(running, runningSource)}. ${CANCEL_REQUESTED_TEXT}` : runStatusText(running, runningSource)}
      </span>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => onRunFull()} disabled={locked}>
          <RefreshCw className="h-4 w-4" />
          Run full pipeline
        </Button>
        <Button variant="secondary" onClick={() => onProcessPending()} disabled={locked}>
          <Play className="h-4 w-4" />
          Process pending jobs
        </Button>
        <Button variant="secondary" onClick={() => onCheckExpired()} disabled={locked} title="Reads the public page of each ad whose source cannot say when it closes, and closes only an ad the page proves is gone. Free: no model call.">
          <CalendarX className="h-4 w-4" />
          Check expired ads
        </Button>
        <Button variant="secondary" onClick={() => onRecalculate()} disabled={locked} title="Scores the list again on this server. Free: no model call.">
          <Target className="h-4 w-4" />
          Recalculate scores
        </Button>
        <Button variant="secondary" onClick={() => setStep('confirming')} disabled={!canCancel || step !== 'idle'} title={running === 'score' ? 'Recalculate scores runs on this server and cannot be cancelled here.' : undefined}>
          <Square className="h-4 w-4" />
          Cancel run
        </Button>
      </div>
      {/* Always there with a fixed height, so a run starting or ending moves nothing below it. */}
      <div role="status" aria-live="polite" className="flex min-h-8 items-center text-sm text-stone-600 dark:text-stone-400">{status}</div>
    </div>
  )
}

/**
 * Run full pipeline, Process pending jobs, Recalculate scores and Cancel, and the read-only limits (owner brief 2026-12-09). A run uses the Settings source
 * switches only: this tab has no source choice. `running` is '' | 'full' | 'pending' | 'score'.
 */
export default function PipelineActions({ busy, running, runningSource, cancel, onRunFull, onProcessPending, onCheckExpired, onRecalculate }) {
  const [limits, setLimits] = useState(null)

  useEffect(() => {
    let cancelled = false
    loadGateUsage().then((usage) => { if (!cancelled) setLimits(limitsOf(usage.settings)) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  return (
    <Card title="Run" description="Run full pipeline searches the sources Settings has switched on, then reads and scores. Process pending jobs does the paid reading and scoring of what is already in the list, with no search. Check expired ads is free.">
      <div className="space-y-4">
        <RunControls running={running} runningSource={runningSource} locked={busy || Boolean(running)} cancel={cancel} onRunFull={onRunFull} onProcessPending={onProcessPending} onCheckExpired={onCheckExpired} onRecalculate={onRecalculate} />
        <Limits limits={limits} />
      </div>
    </Card>
  )
}
