import { useCallback, useEffect, useState } from 'react'
import { Settings2, X } from 'lucide-react'
import Modal from '../ui/Modal'
import { LIST_OPTION_DEFAULTS, listOptionsForm, listOptionsPatch, loadGateUsage, saveGateSettings } from '../../modules/ai/gateClient'

const NUMBER = 'w-24 rounded-lg border border-stone-300 px-2 py-1.5 text-sm dark:border-stone-600 dark:bg-stone-800'
const GROUP = 'space-y-3 rounded-lg border border-stone-200 p-3 dark:border-stone-800'
const LEGEND = 'px-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400'
const HELP = 'text-xs text-stone-500 dark:text-stone-400'

/** A number field with its label above and its helper text under it, so the labels and the fields line up. */
function Field({ label, help, children }) {
  return (
    <label className="block space-y-1">
      <span className="block text-sm font-medium text-stone-800 dark:text-stone-200">{label}</span>
      {children}
      {help && <span className={`block ${HELP}`}>{help}</span>}
    </label>
  )
}

/**
 * The list options behind the toolbar's settings icon (owner brief 2026-12-10), in three groups: Recommendation criteria, Match thresholds and Listing availability. The
 * values stay in the one Settings file (data/ai/settings.json), which the server's list and the browser's own list read. Everything typed here is a draft: Apply
 * saves only these keys (a partial save, no paid call, no Re-scrape) and the Settings-saved event reloads the list; Cancel, Escape and a click outside discard the
 * draft; "Restore defaults" puts the application defaults into the draft and saves nothing. The four list-order adjustments are in Settings > Job search.
 */
export default function ListOptionsModal({ foreignHidden = null }) {
  const [saved, setSaved] = useState(null)
  const [form, setForm] = useState(null)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => loadGateUsage().then((usage) => setSaved(listOptionsForm(usage.settings)), () => setSaved(null)), [])
  useEffect(() => { load() }, [load])

  const close = useCallback(() => setOpen(false), [])
  // The icon is always there (a control's presence never depends on loading): until the saved options have been read the form shows the defaults and Apply waits.
  const draft = form ?? saved ?? listOptionsForm(LIST_OPTION_DEFAULTS)
  const set = (key) => (event) => setForm({ ...draft, [key]: event.target.value })
  const openModal = () => { setForm(saved); setMessage(saved ? null : 'The saved list options are still loading.'); setOpen(true); if (!saved) load() }
  const apply = async () => {
    if (!saved) return
    setBusy(true)
    const result = await saveGateSettings(listOptionsPatch(draft), false).catch((e) => ({ errors: [e.message] }))
    setBusy(false)
    if (result?.ok) { setSaved(listOptionsForm(result.settings)); setForm(null); setMessage(null); setOpen(false) }
    else setMessage(result?.needsConfirm ? 'This change needs a confirm in Settings.' : (result?.errors || ['Not saved']).join('; '))
  }

  return (
    <>
      <button
        type="button"
        aria-label="List options"
        title="List options"
        aria-haspopup="dialog"
        onClick={openModal}
        className="rounded-lg border border-stone-300 p-2 text-stone-600 hover:bg-stone-50 hover:text-teal-700 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
      >
        <Settings2 className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <Modal labelledBy="list-options-title" onClose={close} className="flex max-w-xl flex-col gap-3 rounded-xl border border-stone-200 bg-white p-5 shadow-xl dark:border-stone-700 dark:bg-stone-950">
          <div className="flex items-start justify-between gap-3">
            <h3 id="list-options-title" className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">List options</h3>
            <button type="button" onClick={close} className="rounded-lg p-1 hover:bg-stone-100 dark:hover:bg-stone-800" aria-label="Close"><X className="h-5 w-5" /></button>
          </div>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Recommendation criteria</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Minimum fit score" help="0 to 100. A starting value, not calibrated.">
                <input type="number" min="0" max="100" step="1" className={NUMBER} value={draft.minFitScore} onChange={set('minFitScore')} />
              </Field>
              <Field label="Top percent" help="1 to 100. Empty = off.">
                <input type="number" min="1" max="100" step="1" className={NUMBER} value={draft.recommendedPercentile} onChange={set('recommendedPercentile')} />
              </Field>
            </div>
            <p className={HELP}>A top percent, when set, replaces the minimum fit score: Recommended is then the best scored ads. Once ads are matched against your profile, Recommended is the ads at or above the lower match threshold instead.</p>
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Match thresholds</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Higher threshold (%)" help="The top match band.">
                <input type="number" min="0" max="100" step="1" className={NUMBER} value={draft.matchHighPercent} onChange={set('matchHighPercent')} />
              </Field>
              <Field label="Lower threshold (%)" help="Matched ads at or above it are Recommended.">
                <input type="number" min="0" max="100" step="1" className={NUMBER} value={draft.matchMainPercent} onChange={set('matchMainPercent')} />
              </Field>
            </div>
            <p className={HELP}>The lower threshold also decides how far Re-scrape reads: it reads until it has your target number of ads at or above it.</p>
          </fieldset>
          <fieldset className={GROUP}>
            <legend className={LEGEND}>Listing availability</legend>
            <label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
              <input type="checkbox" className="mt-1" checked={draft.rankExcludeClosed} onChange={(e) => setForm({ ...draft, rankExcludeClosed: e.target.checked })} />
              <span>
                Leave closed and expired ads out of Recommended
                <span className={`block ${HELP}`}>Saved, applied and Keep ads stay. All active still shows every ad.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200">
              <input type="checkbox" className="mt-1" checked={draft.hideForeignLanguageAds} onChange={(e) => setForm({ ...draft, hideForeignLanguageAds: e.target.checked })} />
              <span>
                Hide ads not in my languages{foreignHidden !== null && saved?.hideForeignLanguageAds ? ` (${foreignHidden} hidden)` : ''}
                <span className={`block ${HELP}`}>Left out of Recommended when the ad's text is clearly in another language than your profile's (Serbian, Croatian and Bosnian count as one). An ad whose language is unclear is never hidden; Saved and Keep ads stay. All active and History still show every ad. This hides ads from the list only; it blocks nothing.</span>
              </span>
            </label>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy} onClick={() => setForm(listOptionsForm(LIST_OPTION_DEFAULTS))} className="rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-700 hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800">Restore defaults</button>
            <span className="ml-auto flex items-center gap-2">
              <button type="button" disabled={busy} onClick={close} className="rounded-lg border border-stone-300 px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800">Cancel</button>
              <button type="button" disabled={busy || !saved} onClick={apply} className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50">Apply</button>
            </span>
          </div>
          {message && <p role="status" className="text-xs text-red-600">{message}</p>}
        </Modal>
      )}
    </>
  )
}
