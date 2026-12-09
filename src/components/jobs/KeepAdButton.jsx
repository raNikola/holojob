import { useState } from 'react'
import { Bookmark, Loader2, Pin } from 'lucide-react'
import { KEEP_FAILED, keepAd } from '../../modules/jobs/keepAd'
import { writeJobState } from '../../modules/jobs/jobStateClient'
import { Notify, useToast } from '../../context/ToastContext'

/** Keeps a row only the server holds. Nothing else stores one; opening it does not. On success the stored row takes over everywhere. */
export default function KeepAdButton({ row, iconOnly = false }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const { toast } = useToast()
  const keep = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    const result = await keepAd(row).catch(() => ({ ok: false, message: KEEP_FAILED }))
    if (!result.ok) setError(result.message)
    // Mirror the flag to the server. A failure leaves the ad kept here and shows the "not on the server yet" notice until it is imported.
    else {
      writeJobState(result.job, { keep: true }).catch(() => {})
      toast({ kind: 'edited', title: 'Kept ad', item: row.title || row.jobId })
    }
    setBusy(false)
  }
  if (iconOnly) {
    // List rows: one icon in the row of the other actions, same handler.
    return (
      <>
        <button type="button" disabled={busy} onClick={(e) => { e.stopPropagation(); keep() }} title="Keep this ad" aria-label="Keep this ad" className="rounded-md p-1.5 text-teal-700 hover:bg-teal-50 disabled:opacity-50 dark:text-teal-300 dark:hover:bg-teal-950">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Pin className="h-4 w-4" aria-hidden="true" />}
        </button>
        <Notify when={error} kind="failed" title="Failed to keep ad">{error}</Notify>
      </>
    )
  }
  return (
    <span className="inline-flex flex-col items-start gap-1" onClick={(e) => e.stopPropagation()}>
      <button type="button" disabled={busy} onClick={keep} className="inline-flex items-center gap-1 rounded-md border border-teal-600 px-2 py-1 text-xs font-medium text-teal-700 hover:bg-teal-50 disabled:opacity-50 dark:text-teal-300 dark:hover:bg-teal-950">
        {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Bookmark className="h-3 w-3" aria-hidden="true" />}
        Keep this ad
      </button>
      <Notify when={error} kind="failed" title="Failed to keep ad">{error}</Notify>
    </span>
  )
}
