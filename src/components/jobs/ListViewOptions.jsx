import { useCallback, useEffect, useState } from 'react'
import { listOptionsForm, listOptionsPatch, loadGateUsage, saveGateSettings } from '../../modules/ai/gateClient'

const WEIGHTS = [
  ['rankWeightAdAge', 'per 30 days since the ad was first seen'],
  ['rankWeightReposts', 'per repost of the ad'],
  ['rankWeightAuthUnconfirmed', 'when work authorization is unconfirmed'],
  ['rankWeightModeNotStated', 'when the ad does not state a work mode'],
]
const NUMBER = 'w-20 rounded border border-stone-300 px-2 py-1 text-sm dark:border-stone-600 dark:bg-stone-800'

/**
 * The list-view options of the Recommended list (owner decision 2026-12-01: they moved here from Settings > AI budget): the minimum fit score, the two match thresholds, the top-N-percent
 * cut, the closed/expired switch and the four list-order adjustments. The values stay in the one Settings file (data/ai/settings.json), which the server's list and
 * the browser's own list read; this panel saves only these keys (a partial save), and saving reloads the list through the Settings-saved event.
 */
export default function ListViewOptions() {
  const [form, setForm] = useState(null)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => loadGateUsage().then((usage) => setForm(listOptionsForm(usage.settings)), () => setForm(null)), [])
  useEffect(() => { load() }, [load])

  if (!form) return null
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value })
  const save = async () => {
    setBusy(true)
    const result = await saveGateSettings(listOptionsPatch(form), false).catch((e) => ({ errors: [e.message] }))
    setBusy(false)
    if (result?.ok) { setForm(listOptionsForm(result.settings)); setMessage({ ok: true, text: 'Saved. The list is updated.' }) }
    else setMessage({ ok: false, text: result?.needsConfirm ? 'This change needs a confirm in Settings.' : (result?.errors || ['Not saved']).join('; ') })
  }

  return (
    <div className="w-full">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="text-xs font-medium text-teal-700 underline dark:text-teal-300">
        {open ? 'Hide list options' : 'List options'}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-stone-200 p-3 text-sm dark:border-stone-700">
          <label className="flex items-center gap-2">
            <input type="number" min="0" max="100" step="1" className={NUMBER} value={form.minFitScore} onChange={set('minFitScore')} />
            <span>Minimum fit score for Recommended (0 to 100; a starting value, not calibrated)</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="number" min="0" max="100" step="1" className={NUMBER} value={form.matchHighPercent} onChange={set('matchHighPercent')} />
            <span>Higher match threshold in percent (the top band)</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="number" min="0" max="100" step="1" className={NUMBER} value={form.matchMainPercent} onChange={set('matchMainPercent')} />
            <span>Lower match threshold in percent: matched ads at or above it are Recommended, and Re-scrape reads until it has your target number of them</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="number" min="1" max="100" step="1" className={NUMBER} value={form.recommendedPercentile} onChange={set('recommendedPercentile')} />
            <span>Or recommend the top N percent of the scored ads (1 to 100; empty = use the minimum)</span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={form.rankExcludeClosed} onChange={(e) => setForm({ ...form, rankExcludeClosed: e.target.checked })} />
            <span>Leave closed and expired ads out of Recommended (Saved, applied and Keep ads stay; All active still shows every ad)</span>
          </label>
          <fieldset className="space-y-1 rounded border border-stone-200 p-2 dark:border-stone-700">
            <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-stone-500">List order adjustments (0 = off)</legend>
            <p className="text-xs text-stone-500">Points taken off the job-ops score for the order and the Recommended cut only. The score shown stays the job-ops score; Job Details names every adjustment. Not calibrated.</p>
            {WEIGHTS.map(([key, words]) => (
              <label key={key} className="flex items-center gap-2">
                <input type="number" min="0" max="100" step="0.5" className={NUMBER} value={form[key]} onChange={set(key)} />
                <span>points {words}</span>
              </label>
            ))}
          </fieldset>
          <div className="flex items-center gap-3">
            <button type="button" disabled={busy} onClick={save} className="rounded bg-teal-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">Save list options</button>
            {message && <span role="status" className={`text-xs ${message.ok ? 'text-teal-700 dark:text-teal-300' : 'text-red-600'}`}>{message.text}</span>}
          </div>
        </div>
      )}
    </div>
  )
}
