import ListOptionsModal from './ListOptionsModal'
import { fitTabs } from '../../modules/jobs/fitTabs'

// Before the first answer: the tabs are there, their counters say "…" (a control's presence depends on the mode only, never on loading).
const NOT_LOADED_FIT = { view: 'recommended', counts: null }
const MODES = [{ id: 'active', label: 'Active' }, { id: 'all', label: 'History' }]

/**
 * The second level of navigation: the views of Active (owner brief 2026-12-10). Text tabs with an underline on the open one, smaller than the Active / History switch,
 * which is the first level (a filled segmented control). Recommended is not exclusive, so an ad can be in a band tab and in Recommended. Without the Settings minimum
 * the Recommended view shows every ad and says so.
 */
export function FitViewToggle({ fit, onFitView, loading = false }) {
  if (!fit) return null
  return (
    <div role="group" aria-label="Which active jobs to show" className="flex flex-wrap items-end gap-x-1">
      {fitTabs(fit, { loading }).map(({ id, label }) => {
        const open = fit.view === id
        return (
          <button key={id} type="button" aria-pressed={open} onClick={() => onFitView(id)}
            className={`-mb-px border-b-2 px-2 py-1 text-xs font-medium ${open ? 'border-teal-600 text-teal-700 dark:border-teal-400 dark:text-teal-300' : 'border-transparent text-stone-600 hover:border-stone-300 hover:text-stone-900 dark:text-stone-400 dark:hover:border-stone-600 dark:hover:text-stone-100'}`}>
            {label}
          </button>
        )
      })}
    </div>
  )
}

// Informational badges, not tabs: dashed outline, no hover, not a button.
const TAG = 'cursor-default rounded-tag border border-dashed border-stone-300 bg-transparent px-1.5 py-0.5 text-xs text-stone-600 dark:border-stone-600 dark:text-stone-300'

/**
 * What the tabs do not hold, as small informational badges (owner brief 2026-12-10): "not matched yet" and Blocked are states, not views, so they are not tabs.
 * A badge's title says what it counts. Matching off: below the minimum, not scored, Blocked, closed or expired left out.
 */
export function FitCountTags({ fit }) {
  const c = fit?.counts
  if (!c) return null
  const tags = c.matching
    ? [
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
 * The top of the one toolbar. Two levels, told apart on purpose: the Active / History switch (a filled segmented control) and, beside it after a thin divider, the views
 * of Active as underlined text tabs, then the informational badges. At the right: the result count ("Showing N of M jobs") and the settings icon (list options).
 * JobFilters puts the filters under it in the same block. All of it is held by the screen in memory: nothing here is saved.
 * `tabs` is false when the list route is off (demo data, no API): only the count shows.
 */
export default function JobListControls({ mode, onMode, recent, onRecent, windowDays = null, fit = null, onFitView = () => {}, shownText = null, note = null, tabs = true, loading = false }) {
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
                className={`px-4 py-1.5 text-sm font-semibold ${mode === id ? 'bg-teal-600 text-white' : 'bg-white text-stone-700 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {tabs && mode === 'active' && (
          <>
            <span aria-hidden="true" className="h-5 w-px bg-stone-300 dark:bg-stone-700" />
            <FitViewToggle fit={fit ?? NOT_LOADED_FIT} onFitView={onFitView} loading={loading || !fit} />
            {!loading && <FitCountTags fit={fit} />}
          </>
        )}
        {tabs && mode === 'all' && (
          <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <input type="checkbox" checked={recent} onChange={(e) => onRecent(e.target.checked)} className="rounded border-stone-300 text-teal-600" />
            {windowDays ? `Seen in the last ${windowDays} ${windowDays === 1 ? 'day' : 'days'}` : 'Seen recently (period not loaded)'}
          </label>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-600 dark:text-stone-400">
          {shownText && <span>{shownText}</span>}
          {note && <span className="text-xs text-teal-700 dark:text-teal-300">{note}</span>}
          {tabs && mode === 'active' && <ListOptionsModal />}
        </span>
      </div>
      {tabs && mode === 'active' && !loading && fit?.view === 'recommended' && !fit.applied && (
        <p className="text-xs text-amber-700 dark:text-amber-300">The minimum fit score could not be read from Settings, so every active ad is shown.</p>
      )}
    </div>
  )
}
