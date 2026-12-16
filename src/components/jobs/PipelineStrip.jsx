import { formatTime } from '../../modules/activity/runView.js'

const RUN_TYPE_WORDS = { full: 'Run full pipeline', pending: 'Process pending jobs' }

function Figure({ label, value, note }) {
  return (
    <div className="min-w-[8rem]">
      <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</p>
      <p className="mt-0.5 font-display text-xl font-semibold text-stone-900 dark:text-stone-100">{value ?? '—'}</p>
      {note && <p className="text-xs text-stone-500">{note}</p>}
    </div>
  )
}

/**
 * The strip at the top of the Pipeline tab (owner brief 2026-12-09): the last run, the whole Active count, the ads not matched yet, the ads waiting behind a
 * limit and the reading target of the last run. `strip` is `stripOf` in `pipelineView.js`; the counts are the shared definitions (`listFigures.js`).
 */
export default function PipelineStrip({ strip }) {
  const count = (n) => (Number.isFinite(n) ? n.toLocaleString() : null)
  const target = strip.target ? `${strip.target.inList.toLocaleString()} of ${strip.target.target.toLocaleString()}` : null
  return (
    <div aria-label="The state of the list and the last run" className="flex flex-wrap gap-x-8 gap-y-3 rounded-xl border border-stone-200 bg-white px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
      <Figure label="Last run" value={strip.lastRunAt ? formatTime(strip.lastRunAt) : 'No run yet'} note={RUN_TYPE_WORDS[strip.lastRunType] ?? null} />
      <Figure label="Active jobs" value={count(strip.total)} note="the whole Active list" />
      <Figure label="Not matched yet" value={count(strip.notMatched)} note="no match worked out" />
      <Figure label="Waiting" value={count(strip.waiting)} note="ads behind a limit" />
      <Figure label="Matched vs target" value={target} note="matched ads in the main list, of the target set in Settings (not the list size)" />
    </div>
  )
}
