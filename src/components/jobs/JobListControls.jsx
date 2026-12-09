import ListViewOptions from './ListViewOptions'
import { DEFAULT_MATCH_CUTS } from '../../modules/jobs/qualification'

const MODES = [{ id: 'active', label: 'Active' }, { id: 'all', label: 'History' }]

/** The Active/All toggle, All's own filters. All of it is held by the screen in memory: nothing here is saved. */
/**
 * The fit view of Active (owner decision 2026-12-01): Recommended (job-ops score at or above Settings minFitScore, not Blocked) or All active, with
 * the counts by fit. Nothing leaves Active: the other ads are one click away. Without the Settings minimum the list shows every ad and says so.
 */
export function FitViewToggle({ fit, onFitView }) {
  if (!fit) return null
  const c = fit.counts
  const cuts = fit.matchCuts ?? DEFAULT_MATCH_CUTS
  const bands = c?.matching || ['high', 'unclear', 'low'].includes(fit.view)
  const views = [
    { id: 'recommended', label: `Recommended${c ? ` (${c.recommended})` : ''}` },
    ...(bands ? [
      { id: 'high', label: `Match ${cuts.high}%+ (${c?.matchHigh ?? 0})` },
      { id: 'unclear', label: `Unclear (${c?.unclear ?? 0})` },
      { id: 'low', label: `Below ${cuts.main}% (${c?.matchLow ?? 0})` },
    ] : []),
    { id: 'all', label: `All active${c ? ` (${c.all})` : ''}` },
  ]
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Which active jobs to show" className="inline-flex overflow-hidden rounded-lg border border-stone-300 dark:border-stone-700">
        {views.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={fit.view === id} onClick={() => onFitView(id)}
            className={`px-3 py-1.5 text-sm font-medium ${fit.view === id ? 'bg-teal-600 text-white' : 'bg-white text-stone-700 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}>
            {label}
          </button>
        ))}
      </div>
      {c?.matching && (
        <span className="text-xs text-stone-600 dark:text-stone-400">
          Match {cuts.high}%+: {c.matchHigh} · {cuts.main} to {cuts.high - 1}%: {c.matchMain} · below {cuts.main}%: {c.matchLow} · Unclear {c.unclear} · not matched yet {c.notMatched} · Blocked {c.blocked}
        </span>
      )}
      {c && !c.matching && (
        <span className="text-xs text-stone-600 dark:text-stone-400">
          {fit.percentile ? `Top ${fit.percentile.percent}% of ${fit.percentile.scored} scored (score ${fit.line}+): ${c.recommended}` : fit.minFitScore !== null ? `Fit score ${fit.minFitScore}+: ${c.recommended}` : `Fit score: ${c.scored}`} · {fit.percentile ? 'below the line' : 'below minimum'} {c.belowMin} · not scored {c.notScored} · Blocked {c.blocked}{c.excludedClosed > 0 ? ` · closed or expired, left out ${c.excludedClosed}` : ''}
        </span>
      )}
      {fit.view === 'recommended' && !fit.applied && (
        <span className="text-xs text-amber-700 dark:text-amber-300">The minimum fit score could not be read from Settings, so every active ad is shown.</span>
      )}
    </div>
  )
}

export default function JobListControls({ mode, onMode, options = [], classes, onClasses, recent, onRecent, windowDays = null, fit = null, onFitView = () => {} }) {
  const toggleClass = (value) => {
    const next = new Set(classes)
    if (!next.delete(value)) next.add(value)
    onClasses(next)
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Which jobs to list" className="inline-flex overflow-hidden rounded-lg border border-stone-300 dark:border-stone-700">
          {MODES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => onMode(id)}
              className={`px-4 py-2 text-sm font-medium ${mode === id ? 'bg-teal-600 text-white' : 'bg-white text-stone-700 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === 'active' && <FitViewToggle fit={fit} onFitView={onFitView} />}
        {mode === 'active' && fit && <ListViewOptions />}
        {mode === 'all' && (
          <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <input type="checkbox" checked={recent} onChange={(e) => onRecent(e.target.checked)} className="rounded border-stone-300 text-teal-600" />
            {windowDays ? `Seen in the last ${windowDays} ${windowDays === 1 ? 'day' : 'days'}` : 'Seen recently (period not loaded)'}
          </label>
        )}
      </div>
      {mode === 'all' && (
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
          <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">Class (none ticked shows all)</legend>
          {options.map(({ value, label, count }) => (
            <label key={value} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300">
              <input type="checkbox" checked={classes.has(value)} onChange={() => toggleClass(value)} className="rounded border-stone-300 text-teal-600" />
              {label} ({count})
            </label>
          ))}
        </fieldset>
      )}
    </div>
  )
}
