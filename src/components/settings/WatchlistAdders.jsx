import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Button from '../ui/Button'
import { addLinks, fetchPacks, importPack } from '../../modules/watchlist/watchlistStore'
import { resultLine } from '../../modules/watchlist/watchlistText'
import { Notify } from '../../context/ToastContext'

const AREA = 'w-full rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900'

/** What happened to each link or company, one line each. Nothing that was not added is left out. */
export function ResultList({ rows }) {
  if (!rows || rows.length === 0) return null
  const added = rows.filter((r) => r.state === 'added' || r.state === 'board_added').length
  return (
    <div className="mt-3 text-sm">
      <p className="font-medium text-stone-800 dark:text-stone-200">{added} of {rows.length} added</p>
      <ul className="mt-1 space-y-1 text-xs text-stone-600 dark:text-stone-400">
        {rows.map((row, i) => <li key={`${row.link || row.slug}-${i}`}>{resultLine(row)}</li>)}
      </ul>
    </div>
  )
}

/** Several board links at once, and the starter packs. Both only add companies to the watchlist; the boards are read by the next Re-scrape. */
export default function WatchlistAdders({ disabled = false }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(null)
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [packs, setPacks] = useState([])
  const [chosen, setChosen] = useState({})

  useEffect(() => {
    let cancelled = false
    fetchPacks().then((answer) => { if (!cancelled && answer.ok) setPacks(answer.segments) })
    return () => { cancelled = true }
  }, [])

  const finish = (answer, onOk) => {
    setBusy(null)
    if (answer.ok) { setError(null); setRows(answer.results); onOk?.() } else setError(answer.message)
  }
  const submitLinks = async (event) => {
    event.preventDefault()
    if (!text.trim()) return
    setBusy('links')
    finish(await addLinks(text), () => setText(''))
  }
  const ids = Object.keys(chosen).filter((id) => chosen[id])
  const submitPacks = async () => {
    setBusy('packs')
    finish(await importPack(ids), () => fetchPacks().then((answer) => answer.ok && setPacks(answer.segments)))
  }

  return (
    <div className="mb-4 space-y-5 rounded-xl border border-stone-200 p-3 dark:border-stone-800">
      <form onSubmit={submitLinks}>
        <label htmlFor="watch-links" className="block text-sm font-medium text-stone-800 dark:text-stone-200">Add companies by board link</label>
        <p className="mb-1 text-xs text-stone-500 dark:text-stone-400">
          Paste one or more links, one per line (up to 40): a job board or a job of Ashby, Greenhouse, Lever, Recruitee, Breezy, BambooHR, Pinpoint, Personio or Teamtailor. Each board is asked once and added only if it answers; a link that does not work is listed with the reason.
        </p>
        <textarea id="watch-links" className={AREA} rows={3} value={text} disabled={disabled || busy !== null} onChange={(e) => setText(e.target.value)} placeholder="https://boards.greenhouse.io/acme" />
        <Button type="submit" className="mt-2" disabled={disabled || busy !== null || !text.trim()}>
          {busy === 'links' && <Loader2 className="h-4 w-4 animate-spin" />}Add boards
        </Button>
      </form>
      {packs.length > 0 && (
        <div>
          <p className="text-sm font-medium text-stone-800 dark:text-stone-200">Starter packs</p>
          <p className="mb-1 text-xs text-stone-500 dark:text-stone-400">
            Hand-verified boards of companies by theme. Each board is asked once and added only if it has at least one posting now; the rest are listed with the reason. Adding only watches them: nothing is read until the next Re-scrape.
          </p>
          <ul className="space-y-1">
            {packs.map((pack) => (
              <li key={pack.id} className="text-sm">
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={!!chosen[pack.id]} disabled={disabled || busy !== null} onChange={(e) => setChosen({ ...chosen, [pack.id]: e.target.checked })} />
                  <span><span className="font-medium">{pack.label}</span> <span className="text-xs text-stone-500 dark:text-stone-400">{pack.total} companies, {pack.watched} already watched. {pack.blurb}</span></span>
                </label>
              </li>
            ))}
          </ul>
          <Button variant="secondary" className="mt-2" disabled={disabled || busy !== null || ids.length === 0} onClick={submitPacks}>
            {busy === 'packs' && <Loader2 className="h-4 w-4 animate-spin" />}Add the chosen packs
          </Button>
        </div>
      )}
      <ResultList rows={rows} />
      <Notify when={error} kind="failed" title="Watchlist failed">{error}</Notify>
    </div>
  )
}
