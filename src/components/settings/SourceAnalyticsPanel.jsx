import { useEffect, useState } from 'react'

const COLS = [
  ['collected', 'Collected'], ['unique', 'Unique'], ['duplicates', 'Duplicates'], ['passedFilters', 'Passed filters'],
  ['recommended', 'Recommended'], ['saved', 'Saved'], ['rejected', 'Rejected'], ['applied', 'Applied'],
]

/** One row per source, read from the run records and the ledger (no AI call): read it before switching an aggregator on or off. */
export default function SourceAnalyticsPanel() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    fetch('/api/source-analytics').then((r) => r.json()).then((d) => (d.ok ? setData(d) : setError(d.error || 'The analytics could not be read.'))).catch((e) => setError(e.message))
  }, [])
  if (error) return <p role="alert" className="text-sm text-red-600">{error}</p>
  if (!data) return <p className="text-sm text-stone-500">Reading the ledger…</p>
  return (
    <div>
      <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">Recommended means a JobOps score of {data.minFitScore} or more (your current line). Nothing here costs anything.</p>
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
      <ul className="mt-3 list-disc pl-5 text-xs text-stone-500 dark:text-stone-400">{data.limits.map((l) => <li key={l}>{l}</li>)}</ul>
    </div>
  )
}
