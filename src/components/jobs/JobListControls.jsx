import ListOptionsModal from './ListOptionsModal'
import { DEFAULT_MATCH_CUTS } from '../../modules/jobs/qualification'

const MODES = [{ id: 'active', label: 'Active' }, { id: 'all', label: 'History' }]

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
    <div role="group" aria-label="Which active jobs to show" className="inline-flex flex-wrap overflow-hidden rounded-lg border border-stone-300 dark:border-stone-700">
      {views.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={fit.view === id} onClick={() => onFitView(id)}
          className={`px-3 py-1.5 text-sm font-medium ${fit.view === id ? 'bg-teal-600 text-white' : 'bg-white text-stone-700 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}>
          {label}
        </button>
      ))}
    </div>
  )
}

const TAG = 'rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-xs text-stone-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'

/**
 * What the tab counts do not show, as small tags (owner decision 2026-12-10): the counts the tabs carry are not repeated. A tag's title says what it counts.
 * Matching on: the middle band, ads not matched yet, Blocked. Matching off: below the minimum, not scored, Blocked, closed or expired left out.
 */
export function FitCountTags({ fit }) {
  const c = fit?.counts
  if (!c) return null
  const cuts = fit.matchCuts ?? DEFAULT_MATCH_CUTS
  const tags = c.matching
    ? [
      [`${cuts.main} to ${cuts.high - 1}%: ${c.matchMain}`, 'Matched ads between the two thresholds'],
      [`not matched yet ${c.notMatched}`, 'Ads the matching has not read yet'],
      [`Blocked ${c.blocked}`, 'Ads you are blocked from by a mandatory requirement'],
    ]
    : [
      [`${fit.percentile ? 'below the line' : 'below minimum'} ${c.belowMin}`, 'Scored ads under the fit line'],
      [`not scored ${c.notScored}`, 'Ads with no score yet'],
      [`Blocked ${c.blocked}`, 'Ads you are blocked from by a mandatory requirement'],
      ...(c.excludedClosed > 0 ? [[`closed or expired, left out ${c.excludedClosed}`, 'Left out of Recommended by the list options']] : []),
    ]
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {tags.map(([text, title]) => <span key={text} title={title} className={TAG}>{text}</span>)}
    </span>
  )
}

/**
 * The top of the one toolbar: the Active / History switch, the fit tabs, "N of M jobs shown" and the settings icon (list options), then the small count tags,
 * and in History its own controls. JobFilters puts the filters under it in the same block. All of it is held by the screen in memory: nothing here is saved.
 * `tabs` is false when the list route is off (demo data, no API): only the count shows.
 */
export default function JobListControls({ mode, onMode, options = [], classes, onClasses, recent, onRecent, windowDays = null, fit = null, onFitView = () => {}, shownText = null, note = null, tabs = true }) {
  const toggleClass = (value) => {
    const next = new Set(classes)
    if (!next.delete(value)) next.add(value)
    onClasses(next)
  }
  return (
    <div className="mb-3 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {tabs && (
          <div role="group" aria-label="Which jobs to list" className="inline-flex overflow-hidden rounded-lg border border-stone-300 dark:border-stone-700">
            {MODES.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={mode === id}
                onClick={() => onMode(id)}
                className={`px-3 py-1.5 text-sm font-medium ${mode === id ? 'bg-teal-600 text-white' : 'bg-white text-stone-700 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {tabs && mode === 'active' && <FitViewToggle fit={fit} onFitView={onFitView} />}
        {tabs && mode === 'all' && (
          <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <input type="checkbox" checked={recent} onChange={(e) => onRecent(e.target.checked)} className="rounded border-stone-300 text-teal-600" />
            {windowDays ? `Seen in the last ${windowDays} ${windowDays === 1 ? 'day' : 'days'}` : 'Seen recently (period not loaded)'}
          </label>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-600 dark:text-stone-400">
          {shownText && <span>{shownText}</span>}
          {note && <span className="text-xs text-teal-700 dark:text-teal-300">{note}</span>}
          {tabs && mode === 'active' && fit && <ListOptionsModal />}
        </span>
      </div>
      {tabs && mode === 'active' && fit && (
        <div className="flex flex-wrap items-center gap-2">
          <FitCountTags fit={fit} />
          {fit.view === 'recommended' && !fit.applied && (
            <span className="text-xs text-amber-700 dark:text-amber-300">The minimum fit score could not be read from Settings, so every active ad is shown.</span>
          )}
        </div>
      )}
      {tabs && mode === 'all' && (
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
