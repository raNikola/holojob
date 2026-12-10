import { useEffect, useState, useSyncExternalStore } from 'react'
import { BellOff } from 'lucide-react'
import Button from '../ui/Button'
import { canMute, getMutes, muteCompany, refreshMutes, subscribe, unmuteCompany } from '../../modules/mutes/mutesStore'
import { dayOf } from '../../modules/watchlist/watchlistText'
import { Notify } from '../../context/ToastContext'

const INPUT = 'w-64 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900'

/** The muted companies: mute by name, unmute with one click. A muted company's ads leave the Active list and are never sent to a paid step; the ones you saved, applied to or
 *  kept stay, no ad's status changes, and Unmute brings everything back. */
export default function MutedCompanies() {
  const state = useSyncExternalStore(subscribe, getMutes, getMutes)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (getMutes().status === 'idle') refreshMutes()
  }, [])

  const run = async (action, after) => {
    setBusy(true)
    setError(null)
    const result = await action()
    setBusy(false)
    if (result.ok) after?.()
    else setError(result.message)
  }
  const submit = (event) => {
    event.preventDefault()
    const text = name.trim()
    if (text) run(() => muteCompany(text), () => setName(''))
  }

  return (
    <div className="mt-6 rounded-xl border border-stone-200 p-3 dark:border-stone-800">
      <p className="flex items-center gap-1 text-sm font-medium text-stone-800 dark:text-stone-200"><BellOff className="h-4 w-4" aria-hidden="true" />Muted companies</p>
      <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">
        A muted company's ads leave your Jobs list and are never sent to a paid step, so they cost nothing. Ads you saved, applied to or kept stay visible, no ad's status changes, and Unmute brings everything back. You can also mute from the bell next to a company name on a job.
      </p>
      <form onSubmit={submit} className="mb-2 flex flex-wrap items-center gap-2">
        <label htmlFor="mute-name" className="sr-only">Company to mute</label>
        <input id="mute-name" className={INPUT} value={name} placeholder="Company name" maxLength={120} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy || !name.trim() || !canMute(name) || state.status !== 'ready'}>Mute</Button>
      </form>
      {state.muted.length === 0 ? (
        <p className="text-sm text-stone-500 dark:text-stone-400">No company is muted.</p>
      ) : (
        <ul className="divide-y divide-stone-200 dark:divide-stone-800">
          {state.muted.map((company) => (
            <li key={company.key} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>{company.name} <span className="text-xs text-stone-500 dark:text-stone-400">muted {dayOf(company.mutedAt)}</span></span>
              <Button variant="secondary" disabled={busy} onClick={() => run(() => unmuteCompany(company.key))}>Unmute</Button>
            </li>
          ))}
        </ul>
      )}
      <Notify when={error || state.error} kind="failed" title="Muted companies failed">{error || state.error}</Notify>
    </div>
  )
}
