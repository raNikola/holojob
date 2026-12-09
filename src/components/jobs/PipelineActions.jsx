import { useEffect, useState } from 'react'
import { Loader2, Play, RefreshCw, Target } from 'lucide-react'
import Button from '../ui/Button'
import Card from '../ui/Card'
import SettingsLink from '../settings/SettingsLink'
import { fetchSources } from '../../modules/sources/sourcesClient'
import { loadGateUsage } from '../../modules/ai/gateClient'
import { excludedFor, limitsOf, runSources } from '../../modules/jobs/pipelineView'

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

/**
 * Which sources the next Run full pipeline searches, read from the discovery config. Unticking one leaves it out of THIS run only: it is cleared when the run
 * starts and the Settings switches are not touched. A source left out is recorded as skipped and its ads are kept as they are: nothing is closed or dropped.
 */
function SourceChoice({ sources, unticked, onToggle, disabled }) {
  if (!sources.length) return null
  return (
    <fieldset className="space-y-1.5" disabled={disabled}>
      <legend className="text-xs font-medium uppercase tracking-wide text-stone-500">Sources for this run only</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {sources.map((source) => (
          <label key={source.name} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300" title={source.off ? 'Switched off in Settings > Sources.' : undefined}>
            <input type="checkbox" checked={!source.off && !unticked.has(source.name)} disabled={source.off} onChange={() => onToggle(source.name)} className="rounded border-stone-300 text-teal-600 focus:ring-teal-500" />
            {source.label}{source.off ? ' (off in Settings)' : ''}
          </label>
        ))}
      </div>
      <p className="text-xs text-stone-500">A source you untick is skipped this time only. The Settings switches stay as they are, and the ads of a skipped source are kept, never closed.</p>
    </fieldset>
  )
}

/**
 * Run full pipeline, Process pending jobs and Recalculate scores, with the one-off source choice and the read-only limits (owner brief 2026-12-09).
 * `onRunFull(excludedNames)` starts the run with those sources left out; the choice is cleared when it starts.
 */
export default function PipelineActions({ busy, running, runningSource, onRunFull, onProcessPending, onRecalculate }) {
  const [sources, setSources] = useState([])
  const [unticked, setUnticked] = useState(() => new Set())
  const [limits, setLimits] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetchSources().then((answer) => {
      if (!cancelled && answer.ok) setSources(runSources(answer.data?.boards))
    })
    loadGateUsage().then((usage) => { if (!cancelled) setLimits(limitsOf(usage.settings)) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  const toggle = (name) => setUnticked((prev) => {
    const next = new Set(prev)
    if (!next.delete(name)) next.add(name)
    return next
  })
  const start = () => {
    const excluded = excludedFor(sources, unticked)
    setUnticked(new Set()) // "this time" means one run
    onRunFull(excluded)
  }
  const locked = busy || running

  return (
    <Card title="Run" description="Run full pipeline searches the sources, then reads and scores. Process pending jobs does the paid reading and scoring of what is already in the list, with no search.">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={start} disabled={locked}>
            {running === 'full' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {running === 'full' ? `Running…${runningSource ? ` ${runningSource}` : ''}` : 'Run full pipeline'}
          </Button>
          <Button variant="secondary" onClick={() => onProcessPending()} disabled={locked}>
            {running === 'pending' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {running === 'pending' ? 'Running…' : 'Process pending jobs'}
          </Button>
          <Button variant="secondary" onClick={() => onRecalculate()} disabled={locked} title="Scores the list again on this server. Free: no model call.">
            {running === 'score' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Target className="h-4 w-4" />}
            {running === 'score' ? 'Running… scoring' : 'Recalculate scores'}
          </Button>
        </div>
        <SourceChoice sources={sources} unticked={unticked} onToggle={toggle} disabled={locked} />
        <Limits limits={limits} />
      </div>
    </Card>
  )
}
