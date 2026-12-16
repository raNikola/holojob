import { useState, useSyncExternalStore } from 'react'
import { Loader2 } from 'lucide-react'
import Part from './MigrationPart'
import Button from '../ui/Button'
import { loadJobs, jobMatchKey } from '../../modules/jobs/jobStorage'
import { getOwnerDataState, pendingOwnerCount, previewOwnerImport, refreshOwnerData, runOwnerImport, subscribeOwnerData } from '../../modules/jobs/ownerDataClient'
import { Notify } from '../../context/ToastContext'

const COUNT_LABELS = [
  ['withOwnerData', 'Ads with your own data here'],
  ['toAdd', 'To add'],
  ['alreadyThere', 'Already on the server'],
  ['conflicts', 'Differ (server kept unless you choose)'],
]

/**
 * Settings: the one-time copy of this browser's per-ad data (notes, links, outreach, AI answers, tailored-file index) to the server (TD-02).
 * Order: dry run (counts, nothing written), a choice per differing ad (default: keep the server's), confirm, then the server reads everything back
 * and says whether it is verified. This browser's copy is not deleted: it stays as the read cache, refreshed from the server at every page load.
 */
export default function OwnerDataPanel() {
  const owner = useSyncExternalStore(subscribeOwnerData, getOwnerDataState)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [plan, setPlan] = useState(null)
  const [choices, setChoices] = useState({})
  const [done, setDone] = useState(null)

  const guarded = (fn) => async () => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handlePreview = guarded(async () => {
    await refreshOwnerData()
    const { jobs } = loadJobs()
    const preview = await previewOwnerImport(jobs)
    const titles = new Map(jobs.map((job) => [job.jobId, { key: jobMatchKey(job), title: job.title || job.jobId }]))
    setPlan({ jobs, ...preview, conflicts: preview.conflicts.map((c) => ({ ...c, ...(titles.get(c.jobId) ?? {}) })) })
    setChoices(Object.fromEntries(preview.conflicts.map((c) => [titles.get(c.jobId)?.key, 'server'])))
    setDone(null)
  })
  const handleRun = guarded(async () => {
    setDone(await runOwnerImport(plan.jobs, plan.previewSha, choices))
    setPlan(null)
  })

  return (
    <Part title="Your notes, links and AI answers per ad">
      {!owner.enabled ? (
        <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">
          The server does not hold these yet, so this browser does. They move when the server&apos;s owner-data switch is turned on (the deploy steps say how); this panel then copies them.
        </p>
      ) : (
        <>
          <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">
            The server holds these now and this browser keeps a copy to read. Step 1 is a dry run that writes nothing. Step 2 adds what the server lacks; where the
            server already holds a different value for an ad, it keeps its own unless you choose this browser&apos;s for that ad. The server then reads everything back and
            says whether it is verified. Nothing is deleted from this browser.
          </p>
          <div className="flex flex-col gap-3">
            <Button variant="secondary" onClick={handlePreview} disabled={busy}>
              {busy && !plan ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              1. Dry run
            </Button>
            <Notify when={error} kind="failed" title="Owner-data migration failed">{error}</Notify>
            {plan && (
              <>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
                  {COUNT_LABELS.map(([key, label]) => (
                    <div key={key} className="flex justify-between gap-2">
                      <dt className="text-stone-600 dark:text-stone-400">{label}</dt>
                      <dd className="font-medium">{plan.counts[key]}</dd>
                    </div>
                  ))}
                </dl>
                {plan.conflicts.length > 0 && (
                  <ul className="space-y-1 text-sm">
                    {plan.conflicts.map((c) => (
                      <li key={c.jobId} className="flex items-center justify-between gap-2">
                        <span className="truncate">{c.title} <span className="text-stone-500">({c.fields.join(', ')})</span></span>
                        <select aria-label={`Which copy to keep for ${c.title}`} value={choices[c.key] ?? 'server'} onChange={(e) => setChoices({ ...choices, [c.key]: e.target.value })}>
                          <option value="server">Keep the server&apos;s</option>
                          <option value="browser">Use this browser&apos;s</option>
                        </select>
                      </li>
                    ))}
                  </ul>
                )}
                <Button onClick={handleRun} disabled={busy}>2. I reviewed the dry run: copy to the server</Button>
              </>
            )}
            <Notify
              when={done}
              token={done}
              kind={done?.verified ? 'added' : 'failed'}
              title={done?.verified ? 'Owner data verified on the server' : 'Owner data not fully verified'}
            >
              {done && `${done.written} written, ${done.verifiedAds} ads verified, ${done.unresolvedConflicts} unresolved, ${done.invalid} invalid.`}
            </Notify>
            {pendingOwnerCount() > 0 && <p className="text-sm text-amber-700 dark:text-amber-400">{pendingOwnerCount()} change(s) are waiting to reach the server; they are sent at the next page load.</p>}
            {owner.conflicts > 0 && <p className="text-sm text-amber-700 dark:text-amber-400">{owner.conflicts} edit(s) from this session were replaced by a newer value another tab had saved.</p>}
          </div>
        </>
      )}
    </Part>
  )
}
