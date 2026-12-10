import { useCallback, useEffect, useState } from 'react'
import { Settings2, X } from 'lucide-react'
import { listOptionsForm, listOptionsPatch, loadGateUsage, saveGateSettings } from '../../modules/ai/gateClient'

const NUMBER = 'w-20 rounded border border-stone-300 px-2 py-1 text-sm dark:border-stone-600 dark:bg-stone-800'

/**
 * The list options behind the toolbar's settings icon (owner decision 2026-12-10, replacing the "List options" link): the minimum fit score, the two match
 * thresholds, the top-N-percent cut and the closed/expired switch. The values stay in the one Settings file (data/ai/settings.json), which the server's list and the
 * browser's own list read; Apply saves only these keys (a partial save) and the Settings-saved event reloads the list. The four list-order adjustments are in
 * Settings > Job search.
 */
export default function ListOptionsModal() {
  const [form, setForm] = useState(null)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => loadGateUsage().then((usage) => setForm(listOptionsForm(usage.settings)), () => setForm(null)), [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!form) return null
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value })
  const apply = async () => {
    setBusy(true)
    const result = await saveGateSettings(listOptionsPatch(form), false).catch((e) => ({ errors: [e.message] }))
    setBusy(false)
    if (result?.ok) { setForm(listOptionsForm(result.settings)); setMessage(null); setOpen(false) }
    else setMessage(result?.needsConfirm ? 'This change needs a confirm in Settings.' : (result?.errors || ['Not saved']).join('; '))
  }

  return (
    <>
      <button
        type="button"
        aria-label="List options"
        title="List options"
        aria-haspopup="dialog"
        onClick={() => { setMessage(null); setOpen(true) }}
        className="rounded-lg border border-stone-300 p-2 text-stone-600 hover:bg-stone-50 hover:text-teal-700 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
      >
        <Settings2 className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="list-options-title">
          <button type="button" className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} aria-label="Close" />
          <div className="relative flex max-h-[90vh] w-full max-w-xl flex-col gap-3 overflow-y-auto rounded-xl border border-stone-200 bg-white p-5 shadow-xl dark:border-stone-700 dark:bg-stone-950">
            <div className="flex items-start justify-between gap-3">
              <h3 id="list-options-title" className="font-display text-lg font-semibold text-stone-900 dark:text-stone-100">List options</h3>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1 hover:bg-stone-100 dark:hover:bg-stone-800" aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <div className="space-y-3 text-sm text-stone-800 dark:text-stone-200">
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
                <span>Lower match threshold in percent: matched ads at or above it are Recommended</span>
              </label>
              <label className="flex items-center gap-2">
                <input type="number" min="1" max="100" step="1" className={NUMBER} value={form.recommendedPercentile} onChange={set('recommendedPercentile')} />
                <span>Or recommend the top N percent of the scored ads (1 to 100; empty = use the minimum)</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={form.rankExcludeClosed} onChange={(e) => setForm({ ...form, rankExcludeClosed: e.target.checked })} />
                <span>Leave closed and expired ads out of Recommended (Saved, applied and Keep ads stay; All active still shows every ad)</span>
              </label>
              <p className="text-xs text-stone-500 dark:text-stone-400">The lower match threshold also decides how far Re-scrape reads: it reads until it has your target number of ads at or above it.</p>
            </div>
            <div className="flex items-center gap-3">
              <button type="button" disabled={busy} onClick={apply} className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50">Apply</button>
              {message && <span role="status" className="text-xs text-red-600">{message}</span>}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
