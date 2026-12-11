import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import { fetchSources, saveSourceNumbers } from '../../modules/sources/sourcesClient'
import { numbersChanges, numbersDraftFrom } from '../../modules/sources/numberSettings'
import { Notify } from '../../context/ToastContext'

const INPUT = 'w-24 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900'

/** Two number fields; no fetching, so it renders the same in tests. */
export function SourceNumberFields({ data, draft, onChange, errors = {}, disabled = false }) {
  const limits = data?.limits ?? {}
  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="retry-max-total" className="block text-sm font-medium text-stone-800 dark:text-stone-200">Description retries per ad</label>
        <input id="retry-max-total" inputMode="numeric" className={INPUT} value={draft.maxTotal} disabled={disabled} onChange={(e) => onChange({ ...draft, maxTotal: e.target.value })} />
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          How many times an ad with an empty description is read again, one retry per full run (0 turns it off, up to {limits.retryMax}; default {limits.retryDefault}). An empty reply never means the ad has expired.
        </p>
        {errors.maxTotal && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{errors.maxTotal}</p>}
      </div>
      <div>
        <label htmlFor="repost-window-days" className="block text-sm font-medium text-stone-800 dark:text-stone-200">Repost window (days)</label>
        <input id="repost-window-days" inputMode="numeric" className={INPUT} value={draft.repostWindowDays} disabled={disabled} onChange={(e) => onChange({ ...draft, repostWindowDays: e.target.value })} />
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          Two ads of one company and title on the same board count as a repost when they were posted within this many days (1 to {limits.repostWindowMax}; default {limits.repostWindowDefault}). It only sets the count shown on a row; no row is merged.
        </p>
        {errors.repostWindowDays && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{errors.repostWindowDays}</p>}
      </div>
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-stone-800 dark:text-stone-200">
          <input type="checkbox" checked={draft.expiryEnabled !== false} disabled={disabled} onChange={(e) => onChange({ ...draft, expiryEnabled: e.target.checked })} />
          Check expired ads
        </label>
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          Reads the public page of the best ads and of your Saved and Keep ads from sources that cannot tell when an ad closes (Workable for now), at the end of each run and before the matching walk. An ad is closed only when its page says plainly that it is gone; an error, a timeout or an unclear answer never closes one. Free: no model call.
        </p>
        <div className="mt-2 flex flex-wrap gap-4">
          {[['expiryMax', 'expiry-max', 'Pages per run'], ['expiryDays', 'expiry-days', 'Ask an ad again after (days)'], ['expiryDelay', 'expiry-delay', 'Seconds between pages']].map(([field, id, text]) => (
            <div key={field}>
              <label htmlFor={id} className="block text-xs text-stone-600 dark:text-stone-400">{text}</label>
              <input id={id} inputMode="numeric" className={INPUT} value={draft[field]} disabled={disabled} onChange={(e) => onChange({ ...draft, [field]: e.target.value })} />
              {errors[field] && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{errors[field]}</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function SourceNumbersPanel() {
  const [data, setData] = useState(null)
  const [draft, setDraft] = useState({ maxTotal: '', repostWindowDays: '', expiryEnabled: true, expiryMax: '', expiryDays: '', expiryDelay: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  const apply = useCallback((answer) => {
    setData(answer)
    setDraft(numbersDraftFrom(answer))
    setError(null)
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchSources().then((result) => {
      if (cancelled) return
      if (result.ok) apply(result.data)
      else setError(result.data?.error || 'Pipeline API offline: these settings cannot be read or changed.')
    })
    return () => { cancelled = true }
  }, [apply])

  const { payload, errors } = data ? numbersChanges(draft, data) : { payload: null, errors: {} }

  const handleSave = async () => {
    if (!payload) return
    setBusy(true)
    setMessage(null)
    const result = await saveSourceNumbers(payload)
    setBusy(false)
    if (result.ok) {
      apply(result.data)
      setMessage('Saved. The next Run full pipeline and the next list read use these values.')
    } else {
      setError(result.data?.errors?.join('; ') || result.data?.error || 'Not saved.')
    }
  }

  return (
    <Card title="Retries and reposts" description="Two numbers the scan and the list read. They change no score and no filter.">
      {!data && !error && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {data && <SourceNumberFields data={data} draft={draft} errors={errors} disabled={busy} onChange={setDraft} />}
      <div className="mt-4 flex items-center gap-3">
        <Button onClick={handleSave} disabled={busy || !payload}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Save
        </Button>
        <Notify when={message} token={message} kind="activated" title="Saved source numbers">{message}</Notify>
      </div>
      <Notify when={error} kind="failed" title="Failed to save source numbers">{error}</Notify>
    </Card>
  )
}
