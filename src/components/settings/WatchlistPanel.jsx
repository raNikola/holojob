import { useEffect, useState, useSyncExternalStore } from 'react'
import { Loader2, Star } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import { followCompany, getWatchlist, refreshWatchlist, resolveCompany, subscribe, unfollowCompany } from '../../modules/watchlist/watchlistStore'
import { boardLine, linkedinLine } from '../../modules/watchlist/watchlistText'
import { Notify } from '../../context/ToastContext'

const INPUT = 'w-64 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900'

export function WatchlistRows({ companies, busyKey, onLookUp, onRemove }) {
  if (companies.length === 0) return <p className="text-sm text-stone-500 dark:text-stone-400">No company is watched yet. Click the star next to a company name in the Jobs list, or add one above.</p>
  return (
    <ul className="divide-y divide-stone-200 dark:divide-stone-800">
      {companies.map((company) => (
        <li key={company.key} className="flex flex-wrap items-start justify-between gap-3 py-3">
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-medium text-stone-900 dark:text-stone-100"><Star className="mr-1 inline h-4 w-4 text-amber-500" fill="currentColor" aria-hidden="true" />{company.name}</p>
            <p className="text-xs text-stone-600 dark:text-stone-400">LinkedIn: {linkedinLine(company)}</p>
            <p className="text-xs text-stone-600 dark:text-stone-400">Boards: {boardLine(company)}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={busyKey !== null} onClick={() => onLookUp(company.key)}>
              {busyKey === company.key && <Loader2 className="h-4 w-4 animate-spin" />}
              {company.resolvedAt ? 'Look up again' : 'Look up'}
            </Button>
            <Button variant="secondary" disabled={busyKey !== null} onClick={() => onRemove(company.key)}>Remove</Button>
          </div>
        </li>
      ))}
    </ul>
  )
}

export default function WatchlistPanel() {
  const state = useSyncExternalStore(subscribe, getWatchlist, getWatchlist)
  const [name, setName] = useState('')
  const [busyKey, setBusyKey] = useState(null)
  const [message, setMessage] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    refreshWatchlist()
  }, [])

  const run = async (key, action, done) => {
    setBusyKey(key)
    setMessage(null)
    setError(null)
    const result = await action()
    setBusyKey(null)
    if (result.ok) setMessage(done)
    else setError(result.message)
  }

  const add = (event) => {
    event.preventDefault()
    const text = name.trim()
    if (!text) return
    run('', () => followCompany(text), `${text} is on the watchlist. Use "Look up" to find its LinkedIn id and boards.`).then(() => setName(''))
  }

  return (
    <Card
      title="Watched companies"
      description="Every Re-scrape also searches these companies' LinkedIn ads (by their company id) and reads their ATS boards. Their ads go through the same filters, regional rules and scoring as any other. Looking a company up sends only its public name to LinkedIn and the boards."
    >
      <form onSubmit={add} className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="watch-name" className="sr-only">Company name</label>
        <input id="watch-name" className={INPUT} value={name} placeholder="Company name" maxLength={120} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" disabled={busyKey !== null || !name.trim() || state.status !== 'ready'}>Watch</Button>
      </form>
      {state.status === 'idle' && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {state.status !== 'idle' && (
        <WatchlistRows
          companies={state.companies}
          busyKey={busyKey}
          onLookUp={(key) => run(key, () => resolveCompany(key), 'Looked up. Only a verified LinkedIn id and a board that answered are used by Re-scrape.')}
          onRemove={(key) => run(key, () => unfollowCompany(key), 'Removed.')}
        />
      )}
      <Notify when={message} token={message} kind="activated" title="Watchlist">{message}</Notify>
      <Notify when={error || state.error} kind="failed" title="Watchlist failed">{error || state.error}</Notify>
    </Card>
  )
}
