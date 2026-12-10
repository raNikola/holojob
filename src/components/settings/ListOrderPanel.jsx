import { useCallback, useEffect, useState } from 'react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import { listOrderForm, listOrderPatch, loadGateUsage, saveGateSettings } from '../../modules/ai/gateClient'

const WEIGHTS = [
  ['rankWeightAdAge', 'per 30 days since the ad was first seen'],
  ['rankWeightReposts', 'per repost of the ad'],
  ['rankWeightAuthUnconfirmed', 'when work authorization is unconfirmed'],
  ['rankWeightModeNotStated', 'when the ad does not state a work mode'],
]
const NUMBER = 'w-20 rounded border border-stone-300 px-2 py-1 text-sm dark:border-stone-600 dark:bg-stone-800'

/**
 * The four list-order adjustments (owner decision 2026-12-10: they moved here from the Jobs page's List options). Same behaviour and stored values as before: the
 * four `rankWeight*` keys of the one Settings file (data/ai/settings.json). This panel saves only these keys (a partial save), and saving reloads the Jobs list
 * through the Settings-saved event.
 */
export default function ListOrderPanel() {
  const [form, setForm] = useState(null)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => loadGateUsage().then((usage) => setForm(listOrderForm(usage.settings)), () => setForm(null)), [])
  useEffect(() => { load() }, [load])

  const save = async () => {
    setBusy(true)
    const result = await saveGateSettings(listOrderPatch(form), false).catch((e) => ({ errors: [e.message] }))
    setBusy(false)
    if (result?.ok) { setForm(listOrderForm(result.settings)); setMessage({ ok: true, text: 'Saved. The list order is updated.' }) }
    else setMessage({ ok: false, text: result?.needsConfirm ? 'This change needs a confirm in Settings.' : (result?.errors || ['Not saved']).join('; ') })
  }

  return (
    <Card
      title="List order adjustments"
      description="Points taken off the job-ops score for the order of the Jobs list and the Recommended cut only (0 = off). The score shown stays the job-ops score; Job Details names every adjustment. Not calibrated."
    >
      {!form ? (
        <p className="text-sm text-stone-500">The list order settings could not be read.</p>
      ) : (
        <div className="space-y-2 text-sm">
          {WEIGHTS.map(([key, words]) => (
            <label key={key} className="flex items-center gap-2">
              <input type="number" min="0" max="100" step="0.5" className={NUMBER} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
              <span>points {words}</span>
            </label>
          ))}
          <div className="flex items-center gap-3 pt-1">
            <Button type="button" disabled={busy} onClick={save}>Save</Button>
            {message && <span role="status" className={`text-xs ${message.ok ? 'text-teal-700 dark:text-teal-300' : 'text-red-600'}`}>{message.text}</span>}
          </div>
        </div>
      )}
    </Card>
  )
}
