import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Loader2, RefreshCw, Search } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Badge from '../ui/Badge'
import SortableTh, { useTableSort } from '../ui/SortableTh'
import { sortRows } from '../../modules/tableSort'
import WatchlistAdders from './WatchlistAdders'
import MutedCompanies from './MutedCompanies'
import { followCompany, getWatchlist, refreshWatchlist, reprobeCompany, resolveCompany, subscribe, unfollowCompany } from '../../modules/watchlist/watchlistStore'
import { boardLine, dayOf, healthHelp, healthOf, linkedinLine } from '../../modules/watchlist/watchlistText'
import { Notify } from '../../context/ToastContext'

const INPUT = 'w-64 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900'
const TH = 'px-2 py-2 text-left text-xs font-medium text-stone-500 dark:text-stone-400'
const TD = 'px-2 py-2 align-top text-sm text-stone-800 dark:text-stone-200'

// Quiet and Failed sort apart: failed first, then failing, quiet, ok, unchecked.
const COLUMNS = {
  name: { type: 'text', value: (c) => c.name },
  state: { type: 'rank', order: ['failed', 'failing', 'quiet', 'ok', 'unchecked', 'no_boards'], value: (c) => c.health?.state },
  lastSuccess: { type: 'date', value: (c) => c.health?.lastSuccessAt },
  postings: { type: 'number', value: (c) => c.health?.postings },
}

/** The table of watched companies. No fetching, so it renders the same in tests. */
export function WatchlistTable({ companies, busyKey, onLookUp, onReprobe, onRemove, sort, onSort }) {
  if (companies.length === 0) return <p className="text-sm text-stone-500 dark:text-stone-400">No company is watched yet. Click the star next to a company name in the Jobs list, or add one above or below.</p>
  const rows = sortRows(companies, sort, COLUMNS)
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-stone-200 dark:divide-stone-800">
        <thead>
          <tr>
            <SortableTh className={TH} label="Company" sortKey="name" sort={sort} onSort={onSort} />
            <SortableTh className={TH} label="Health" sortKey="state" sort={sort} onSort={onSort} />
            <SortableTh className={TH} label="Last good check" sortKey="lastSuccess" sort={sort} onSort={onSort} />
            <SortableTh className={TH} label="Postings" sortKey="postings" sort={sort} onSort={onSort} />
            <th className={TH}>Boards and LinkedIn</th>
            <th className={TH}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-200 dark:divide-stone-800">
          {rows.map((company) => {
            const health = healthOf(company)
            const busy = busyKey === company.key
            return (
              <tr key={company.key}>
                <td className={`${TD} font-medium`}>{company.name}</td>
                <td className={TD}>
                  <span title={healthHelp(company)}><Badge variant={health.variant}>{health.label}</Badge></span>
                  {company.health?.state === 'quiet' && <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">Last posting {dayOf(company.health.lastPostingsAt)}</p>}
                </td>
                <td className={TD}>{dayOf(company.health?.lastSuccessAt)}</td>
                <td className={TD}>{company.health?.postings ?? '—'}</td>
                <td className={`${TD} max-w-md text-xs text-stone-600 dark:text-stone-400`}>
                  <p>Boards: {boardLine(company)}</p>
                  <p>LinkedIn: {linkedinLine(company)}</p>
                </td>
                <td className={TD}>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" disabled={busyKey !== null} onClick={() => onLookUp(company.key)}>
                      {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                      <Search className="h-4 w-4" aria-hidden="true" />
                      {company.resolvedAt ? 'Look up again' : 'Look up'}
                    </Button>
                    <Button variant="secondary" disabled={busyKey !== null || (company.boards || []).length === 0} title="Asks the stored boards once more. No AI call, no LinkedIn request." onClick={() => onReprobe(company.key)}>
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      Re-probe
                    </Button>
                    <Button variant="secondary" disabled={busyKey !== null} onClick={() => onRemove(company.key)}>Remove</Button>
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export default function CompaniesScreen() {
  const state = useSyncExternalStore(subscribe, getWatchlist, getWatchlist)
  const [name, setName] = useState('')
  const [busyKey, setBusyKey] = useState(null)
  const [message, setMessage] = useState(null)
  const [error, setError] = useState(null)
  const [sort, onSort] = useTableSort({ key: 'state', dir: 'asc' }, COLUMNS)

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
    return result
  }

  const add = (event) => {
    event.preventDefault()
    const text = name.trim()
    if (!text) return
    run('', () => followCompany(text), `${text} is on the watchlist. Use "Look up" to find its LinkedIn id and boards.`).then(() => setName(''))
  }

  const counts = useMemo(() => {
    const by = {}
    for (const c of state.companies) by[c.health?.state] = (by[c.health?.state] || 0) + 1
    return by
  }, [state.companies])

  return (
    <div className="space-y-4">
    <Card
      title="Watched companies"
      description="Every Re-scrape also searches these companies' LinkedIn ads (by their company id) and reads their ATS boards. Their ads go through the same filters, regional rules and scoring as any other. Looking a company up sends only its public name to LinkedIn and the boards. Quiet means the board answers but has had no posting for 14 days; Failed means it could not be read on two checks in a row."
    >
      <form onSubmit={add} className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="watch-name" className="sr-only">Company name</label>
        <input id="watch-name" className={INPUT} value={name} placeholder="Company name" maxLength={120} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" disabled={busyKey !== null || !name.trim() || state.status !== 'ready'}>Watch</Button>
        {state.companies.length > 0 && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            {state.companies.length} watched · {counts.failed || 0} failed · {counts.quiet || 0} quiet
          </span>
        )}
      </form>
      {state.status === 'idle' && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {state.status !== 'idle' && (
        <WatchlistTable
          companies={state.companies}
          busyKey={busyKey}
          sort={sort}
          onSort={onSort}
          onLookUp={(key) => run(key, () => resolveCompany(key), 'Looked up. Only a verified LinkedIn id and a board that answered are used by Re-scrape.')}
          onReprobe={(key) => run(key, () => reprobeCompany(key), 'Boards checked again. No AI call and no LinkedIn request was made.')}
          onRemove={(key) => run(key, () => unfollowCompany(key), 'Removed.')}
        />
      )}
      <Notify when={message} token={message} kind="activated" title="Watchlist">{message}</Notify>
      <Notify when={error || state.error} kind="failed" title="Watchlist failed">{error || state.error}</Notify>
    </Card>
    <Card title="Add companies" description="Paste several board links at once, or start from a pack of companies. Each is checked once with the vendor before it is added; every link says what happened.">
      <WatchlistAdders disabled={busyKey !== null || state.status !== 'ready'} />
    </Card>
    <Card title="Muted companies" description="A muted company's unprotected ads leave the Active list and every paid step. Saved, Applied and Keep ads stay. Muted companies stay on the watchlist.">
      <MutedCompanies />
    </Card>
    </div>
  )
}
