import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import Alert from '../ui/Alert'
import Button from '../ui/Button'
import Card from '../ui/Card'
import { LoadingState } from '../ui/Loading'

const COLS = [
  ['collected', 'Collected'], ['unique', 'Unique'], ['duplicates', 'Duplicates'], ['passedFilters', 'Passed filters'],
  ['recommended', 'Recommended'], ['saved', 'Saved'], ['rejected', 'Rejected'], ['applied', 'Applied'],
]

/** One row per source, read from the run records and the ledger (no AI call): read it before switching an aggregator on or off. */
export default function SourcePerformanceScreen() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => {
    setBusy(true)
    setError(null)
    fetch('/api/source-analytics').then((r) => r.json()).then((d) => (d.ok ? setData(d) : setError(d.error || 'The source performance could not be read.'))).catch((e) => setError(e.message)).finally(() => setBusy(false))
  }, [])
  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-4">
      <Card
        title="Source performance"
        description="What each source gave you: ads collected, how many were new, and what became of them. Read from the run records and the ledger; nothing here costs anything."
        action={
          <Button variant="secondary" onClick={load} disabled={busy}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Refresh
          </Button>
        }
      >
        {error && <Alert variant="error" title="Not available">{error}</Alert>}
        {!error && !data && <LoadingState label="Reading the ledger…" />}
        {data && (
          <>
            <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">Recommended means a JobOps score of {data.minFitScore} or more (your current line).</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-stone-500"><th className="py-1 pr-3">Source</th>{COLS.map(([k, label]) => <th key={k} className="px-2 text-right">{label}</th>)}</tr></thead>
                <tbody>
                  {data.sources.map((row) => (
                    <tr key={row.source} className="border-t border-stone-200 dark:border-stone-800">
                      <td className="py-1 pr-3">{row.source}</td>
                      {COLS.map(([k]) => <td key={k} className="px-2 text-right tabular-nums">{row[k]}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.sources.length === 0 && <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">No run has recorded a source yet. Run Re-scrape on the Jobs screen and the rows appear here.</p>}
            <ul className="mt-3 list-disc pl-5 text-xs text-stone-500 dark:text-stone-400">{data.limits.map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        )}
      </Card>
    </div>
  )
}
