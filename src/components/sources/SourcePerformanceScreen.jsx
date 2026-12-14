import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import Alert from '../ui/Alert'
import Button from '../ui/Button'
import Card from '../ui/Card'
import InfoTip from '../ui/InfoTip'
import { LoadingState } from '../ui/Loading'
import { Notify } from '../../context/ToastContext'
import { fetchSources, migrateLegacyDiscoveryOptions, saveSources } from '../../modules/sources/sourcesClient'
import {
  BOARD_HELP, CONSENT_LABEL, PERFORMANCE_COLUMNS, PERFORMANCE_PERIODS, boardLabel, boardSubtext, canSave, changesFrom, consentSummary, draftFrom, figureText, performanceColumnInfo, performanceRows, turningOn,
} from '../../modules/sources/jobBoards'

const SWITCH = 'relative inline-flex h-5 w-9 flex-none items-center rounded-full border transition-colors disabled:opacity-50'
const SWITCH_ON = 'border-teal-600 bg-teal-600'
const SWITCH_OFF = 'border-stone-300 bg-stone-200 dark:border-stone-600 dark:bg-stone-700'

/**
 * The table of sources and the consent lines under it; no fetching, so it renders the same in tests. One row per source with its figures and, when the source is a board
 * Run full pipeline searches, the switch for it (the same settings as the old Settings > Sources > Job boards): a board switched off is skipped and its ads stay as they are.
 * An opt-in board keeps its notice and its tooltip, and switching one on asks for the "I have read the terms" tick under the table before it can be saved.
 */
export function SourcePerformanceTable({ rows, boards, draft, consent, onToggle, onConsent, disabled = false, minFitScore = null }) {
  const pending = turningOn(draft, boards)
  const info = performanceColumnInfo(minFitScore)
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-stone-500">
              <th className="py-1 pr-3">Source</th>
              <th className="px-2">Search it</th>
              {PERFORMANCE_COLUMNS.map((key) => (
                <th key={key} className="px-2 align-bottom text-right">
                  <span className="inline-flex items-center justify-end gap-1">{info[key].label}<InfoTip text={info[key].help} label={`About ${info[key].label}`} /></span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const on = row.board ? draft[row.board.name] === true : false
              const sub = boardSubtext(row.board, on)
              return (
                <tr key={row.key} className="border-t border-stone-200 align-top dark:border-stone-800">
                  <td className="py-1.5 pr-3">
                    <span className="flex items-center gap-1">
                      <span className="font-medium text-stone-800 dark:text-stone-200">{row.label}</span>
                      {row.board && BOARD_HELP[row.board.name] && <InfoTip text={BOARD_HELP[row.board.name]} label={`About ${boardLabel(row.board.name)}`} />}
                    </span>
                    {sub && <span className="block text-xs text-stone-500 dark:text-stone-400">{sub}</span>}
                    {row.board && row.board.optIn && consentSummary(row.board) && <span className="block text-xs text-stone-500 dark:text-stone-400">{consentSummary(row.board)}</span>}
                  </td>
                  <td className="px-2 py-1.5">
                    {row.board ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={`Search ${row.label}`}
                        disabled={disabled}
                        onClick={() => onToggle(row.board.name, !on)}
                        className={`${SWITCH} ${on ? SWITCH_ON : SWITCH_OFF}`}
                      >
                        <span aria-hidden="true" className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
                      </button>
                    ) : <span className="text-stone-400" title="Not a source Run full pipeline searches, so there is nothing to switch">—</span>}
                  </td>
                  {PERFORMANCE_COLUMNS.map((key) => <td key={key} className="px-2 py-1.5 text-right tabular-nums">{row.figures ? figureText(row.figures[key]) : '—'}</td>)}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {pending.map((name) => (
        <label key={name} className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
          <input
            type="checkbox"
            checked={consent[name] === true}
            disabled={disabled}
            onChange={(e) => onConsent(name, e.target.checked)}
            className="rounded border-stone-300 text-teal-600 focus:ring-teal-500"
          />
          {boardLabel(name)}: {CONSENT_LABEL}
        </label>
      ))}
    </div>
  )
}

/** Sources > Performance: what each source gave you, read from the run records and the ledger (no AI call), with the switch that decides whether Run full pipeline searches it. */
export default function SourcePerformanceScreen() {
  const [data, setData] = useState(null)
  const [boards, setBoards] = useState(null)
  const [draft, setDraft] = useState({})
  const [consent, setConsent] = useState({})
  const [error, setError] = useState(null)
  const [boardsError, setBoardsError] = useState(null)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [days, setDays] = useState(30)
  const daysRef = useRef(30)

  const applyBoards = useCallback((answer) => {
    setBoards(answer.boards || [])
    setDraft(draftFrom(answer.boards))
    setConsent({})
    setBoardsError(answer.error || null)
  }, [])

  // The figures follow the period; the switches are the owner's unsaved edits, so a period change reads the figures only.
  const loadFigures = useCallback(async () => {
    const period = daysRef.current
    setError(null)
    await fetch(period === null ? '/api/source-analytics' : `/api/source-analytics?days=${period}`).then((r) => r.json()).then((d) => (d.ok ? setData(d) : setError(d.error || 'The source performance could not be read.'))).catch((e) => setError(e.message))
  }, [])

  const load = useCallback(async () => {
    setBusy(true)
    const figures = loadFigures()
    const switches = fetchSources().then((result) => {
      if (result.ok) applyBoards(result.data)
      else setBoardsError(result.data?.error || 'Pipeline API offline: the source switches cannot be read or changed.')
    })
    await Promise.all([figures, switches])
    setBusy(false)
  }, [applyBoards, loadFigures])

  const changePeriod = async (value) => {
    const period = value === 'all' ? null : Number(value)
    daysRef.current = period
    setDays(period)
    setBusy(true)
    await loadFigures()
    setBusy(false)
  }

  useEffect(() => {
    let cancelled = false
    migrateLegacyDiscoveryOptions().then((moved) => {
      if (!cancelled && moved.migrated) setMessage('Joberty was switched on from the old Jobs-screen checkbox; the move is recorded as consent.')
      if (!cancelled) load()
    })
    return () => { cancelled = true }
  }, [load])

  const save = async () => {
    const changes = changesFrom(draft, boards, consent)
    if (!changes) return
    setSaving(true)
    setMessage(null)
    const result = await saveSources(changes)
    setSaving(false)
    if (result.ok) {
      applyBoards(result.data)
      setMessage('Sources saved. The next Run full pipeline uses them.')
    } else {
      setBoardsError(result.data?.needsConsent ? `Tick "${CONSENT_LABEL}" first.` : result.data?.errors?.join('; ') || result.data?.error || 'Not saved.')
    }
  }

  const rows = data || boards ? performanceRows(data, boards) : null

  return (
    <div className="space-y-4">
      <Card
        title="Source performance"
        description="What each source gave you: ads fetched, how many were new, and what became of them. Read from the run records, the ledger and the Jobs list's own Recommended window; nothing here costs anything. Hover the (i) beside a column for its definition; the period applies to the columns that say so. The switch says whether Run full pipeline searches the source (Process pending jobs does no search); a source switched off is skipped and its ads stay as they are."
        action={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-sm text-stone-600 dark:text-stone-300">
              Period
              <select
                value={days === null ? 'all' : String(days)}
                onChange={(e) => changePeriod(e.target.value)}
                disabled={busy}
                className="rounded border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900"
              >
                {PERFORMANCE_PERIODS.map((p) => <option key={String(p.days)} value={p.days === null ? 'all' : String(p.days)}>{p.label}</option>)}
              </select>
            </label>
            <Button variant="secondary" onClick={load} disabled={busy}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
              Refresh
            </Button>
          </div>
        }
      >
        {error && <Alert variant="error" title="Not available">{error}</Alert>}
        {!error && !data && !rows && <LoadingState label="Reading the ledger…" />}
        {rows && (
          <>
            {data && <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">Fit {data.minFitScore} or more counts ads by their JobOps score alone. The Jobs list shows a fixed window of the best matched ads instead; that is the In the Recommended window column.</p>}
            <SourcePerformanceTable
              rows={rows}
              boards={boards ?? []}
              draft={draft}
              consent={consent}
              disabled={saving || busy}
              minFitScore={data?.minFitScore ?? null}
              onToggle={(name, on) => {
                setDraft((d) => ({ ...d, [name]: on }))
                if (!on) setConsent((c) => ({ ...c, [name]: false }))
              }}
              onConsent={(name, ok) => setConsent((c) => ({ ...c, [name]: ok }))}
            />
            {data && data.sources.length === 0 && <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">No run has recorded a source yet. Run Re-scrape on the Jobs screen and the figures appear here.</p>}
            <div className="mt-4 flex items-center gap-3">
              <Button onClick={save} disabled={saving || !boards || !canSave(draft, boards, consent)}>
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Save sources
              </Button>
              <Notify when={message} token={message} kind="activated" title="Saved job boards">{message}</Notify>
            </div>
            {data && <ul className="mt-3 list-disc pl-5 text-xs text-stone-500 dark:text-stone-400">{data.limits.map((l) => <li key={l}>{l}</li>)}</ul>}
          </>
        )}
        <Notify when={boardsError} kind="failed" title="Failed to save job boards">{boardsError}</Notify>
      </Card>
    </div>
  )
}
