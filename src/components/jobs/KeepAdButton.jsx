import { useState } from 'react'
import { Bookmark, Loader2, Pin } from 'lucide-react'
import { KEEP_FAILED, keepAd } from '../../modules/jobs/keepAd'
import { clearPending, markPending, writeJobState } from '../../modules/jobs/jobStateClient'
import { useToast } from '../../context/ToastContext'

/** Keeps a row only the server holds. Nothing else stores one; opening it does not. On success the stored row takes over everywhere. */
export default function KeepAdButton({ row, iconOnly = false }) {
  const [busy, setBusy] = useState(false)
  const { toast } = useToast()
  const keep = async () => {
    if (busy) return
    setBusy(true)
    markPending(row, { keep: true })
    // The row shows as kept at once; a failure at any step takes that off again (the icon rolls back) and says so once.
    // The order: read the ad from the ledger, write Keep to the server (the master), then store the ad in the browser. Nothing is half done.
    const result = await keepAd(row, { beforeStore: (r) => writeJobState(r, { keep: true }, { optimistic: true }) }).catch(() => ({ ok: false, message: KEEP_FAILED }))
    if (!result.ok) {
      clearPending(row)
      // A toast raised here, not through a component: the icon unmounts while the row shows as kept, and the message must outlive it.
      toast({ kind: 'failed', title: 'Failed to keep ad', detail: result.message, key: `keep-failed:${row.jobId}` })
    } else {
      clearPending(row) // the stored row now carries the Keep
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
      </>
    )
  }
  return (
    <span className="inline-flex flex-col items-start gap-1" onClick={(e) => e.stopPropagation()}>
      <button type="button" disabled={busy} onClick={keep} className="inline-flex items-center gap-1 rounded-md border border-teal-600 px-2 py-1 text-xs font-medium text-teal-700 hover:bg-teal-50 disabled:opacity-50 dark:text-teal-300 dark:hover:bg-teal-950">
        {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Bookmark className="h-3 w-3" aria-hidden="true" />}
        Keep this ad
      </button>
    </span>
  )
}
