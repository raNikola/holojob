import { useCallback, useEffect, useState } from 'react'
import { Loader2, Pencil, Trash2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Badge from '../ui/Badge'
import Alert from '../ui/Alert'
import Modal from '../ui/Modal'
import { Notify } from '../../context/ToastContext'
import { loadGateUsage } from '../../modules/ai/gateClient'
import { fetchSchedules, saveSchedules } from '../../modules/schedule/scheduleClient'
import { ACTION_LABELS, ACTIONS, DEFAULT_ZONE, MAX_COUNT, MAX_EVERY, NTH_LABELS, NTH_VALUES, clipSummary, summarizeRecurrence, scheduleTitle, validateSchedule, weekdayPosition } from '../../modules/schedule/recurrence'
import {
  WEEKDAYS, applyPreset, blankSchedule, costWords, customDefault, formatCompact, formatInZone, isIncluded, lastWords, nextFor, nextRunLine, overlapWarnings, presetOf, presetOptions, scheduleCost, toConfig, toggleAction, toggleWeekday, totalCost, withMonthRule, withRepeat, withStartDate,
} from '../../modules/schedule/scheduleDraft'

const INPUT = 'rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50'
const LABEL = 'block text-sm font-medium text-stone-800 dark:text-stone-200'
const HINT = 'mt-1 text-xs text-stone-500 dark:text-stone-400'
const ERROR = 'mt-1 text-xs text-red-700 dark:text-red-300'
const TIMES = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`)

function zoneNames() {
  try {
    return [...new Set([DEFAULT_ZONE, 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort()
  } catch {
    return [DEFAULT_ZONE, 'UTC']
  }
}
const ZONES = zoneNames()

const TIP = 'pointer-events-none absolute bottom-full left-1/2 z-30 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-stone-900 px-2 py-1 text-xs font-medium text-stone-50 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 dark:bg-stone-100 dark:text-stone-900'

/** The on/off switch of a schedule. No text and the same size either way; the thumb's side says the state as well as the colour; the tooltip and the label say it in words. */
function StateSwitch({ enabled, onToggle }) {
  const word = enabled ? 'Enabled' : 'Paused'
  return (
    <span className="group relative inline-flex">
      <button type="button" role="switch" aria-checked={enabled} aria-label={word} onClick={onToggle}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/60 hover:bg-stone-100 dark:hover:bg-stone-800">
        <span className={`relative inline-block h-6 w-11 shrink-0 rounded-full border transition-colors ${enabled ? 'border-teal-600 bg-teal-600 dark:border-teal-400 dark:bg-teal-500' : 'border-stone-400 bg-stone-200 dark:border-stone-500 dark:bg-stone-700'}`}>
          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all dark:bg-stone-50 ${enabled ? 'left-6' : 'left-0.5'}`} />
        </span>
      </button>
      <span role="tooltip" className={TIP}>{word}</span>
    </span>
  )
}

const TIP_WIDE = 'pointer-events-none absolute bottom-full left-0 z-30 mb-1 w-max max-w-[min(20rem,80vw)] rounded-md bg-stone-900 px-2 py-1 text-xs font-medium text-stone-50 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 dark:bg-stone-100 dark:text-stone-900'

/** Wraps a box whose text may be cut: the whole text shows in a tooltip on hover and keyboard focus. The box itself never lets text out of it. */
function Tip({ text, children, className = '' }) {
  return (
    <span className={`group relative block min-w-0 ${className}`}>
      {children}
      <span role="tooltip" className={TIP_WIDE}>{text}</span>
    </span>
  )
}

/** An icon-only action: the label is both the accessible name and the tooltip. */
function IconAction({ label, icon: Icon, onClick }) {
  return (
    <span className="group relative inline-flex">
      <button type="button" aria-label={label} onClick={onClick}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-stone-700 hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus:ring-2 focus:ring-teal-500/60 active:bg-stone-200 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50 dark:active:bg-stone-700">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </button>
      <span role="tooltip" className={TIP}>{label}</span>
    </span>
  )
}

/** The form of one schedule (Google Calendar's "Custom recurrence"). No fetching: it renders the same in tests. */
export function ScheduleForm({ draft, onChange, errors = {}, runtime = null, costHistory = null, now, disabled = false }) {
  const zones = ZONES
  const repeating = draft.repeat.type === 'repeat'
  const preset = presetOf(draft)
  const [customOpen, setCustomOpen] = useState(() => preset === 'custom' || draft.ends.type !== 'never')
  const showCustom = customOpen || preset === 'custom'
  const position = weekdayPosition(draft.startDate)
  const monthRule = draft.repeat.on?.type === 'nth' ? 'nth' : 'day'
  const choosePreset = (id) => {
    if (id === 'custom') {
      setCustomOpen(true)
      onChange(customDefault(draft)) // every 1 week on the start date's weekday, whatever it was before
      return
    }
    setCustomOpen(false)
    onChange(applyPreset(draft, id))
  }
  const set = (patch) => onChange({ ...draft, ...patch })
  const ready = Object.keys(errors).length === 0 // an invalid draft has no next run and no cost: nothing is computed from it
  const cost = ready ? scheduleCost(draft, costHistory, now, runtime?.seriesKey ? runtime.evaluated : 0) : null
  return (
    <div className="space-y-4" data-testid="schedule-form">
      <div>
        <label htmlFor="sched-name" className={LABEL}>Name (optional)</label>
        <input id="sched-name" className={`${INPUT} w-full max-w-sm`} value={draft.name} maxLength={80} disabled={disabled} onChange={(e) => set({ name: e.target.value })} />
        {errors.name && <p className={ERROR}>{errors.name}</p>}
      </div>

      <div className="flex flex-wrap gap-4">
        <div>
          <label htmlFor="sched-start" className={LABEL}>Start date</label>
          <input id="sched-start" type="date" className={INPUT} value={draft.startDate} disabled={disabled} onChange={(e) => onChange(withStartDate(draft, e.target.value, { custom: showCustom }))} />
          {errors.startDate && <p className={ERROR}>{errors.startDate}</p>}
        </div>
        <div>
          <label htmlFor="sched-time" className={LABEL}>Time</label>
          <select id="sched-time" className={INPUT} value={draft.time} disabled={disabled} onChange={(e) => set({ time: e.target.value })}>
            {!TIMES.includes(draft.time) && <option value={draft.time}>{draft.time}</option>}
            {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {errors.time && <p className={ERROR}>{errors.time}</p>}
        </div>
        <div>
          <label htmlFor="sched-zone" className={LABEL}>Time zone</label>
          <select id="sched-zone" className={`${INPUT} max-w-[16rem]`} value={draft.zone} disabled={disabled} onChange={(e) => set({ zone: e.target.value })}>
            {!zones.includes(draft.zone) && <option value={draft.zone}>{draft.zone}</option>}
            {zones.map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
          {errors.zone && <p className={ERROR}>{errors.zone}</p>}
        </div>
      </div>
      <p className={HINT}>The time is kept in this zone through clock changes. A time the clock skips runs when the clock jumps; a time that happens twice runs once, the first time.</p>

      <fieldset className="space-y-2">
        <legend className={LABEL}>Repeat</legend>
        <Tip text={summarizeRecurrence(draft, { full: true, time: false })} className="max-w-full sm:max-w-md">
          <select aria-label="Repeat" className={`${INPUT} w-full min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap`} value={showCustom ? 'custom' : preset} disabled={disabled} onChange={(e) => choosePreset(e.target.value)}>
            {presetOptions(draft.startDate).map((o) => (
              // While Custom is chosen, its closed line is the rule itself in the short form (no time, no zone), cut by the shared 40-character rule.
              <option key={o.id} value={o.id}>{o.id === 'custom' && showCustom ? clipSummary(summarizeRecurrence(draft, { time: false })) : o.label}</option>
            ))}
          </select>
        </Tip>
        {errors.repeat && <p className={ERROR}>{errors.repeat}</p>}

        {showCustom && repeating && (
          <div className="space-y-3 rounded-lg border border-stone-200 p-3 dark:border-stone-700" data-testid="custom-recurrence">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">Repeat every</span>
              <input aria-label="Repeat every (number)" inputMode="numeric" className={`${INPUT} w-20`} value={draft.repeat.every} disabled={disabled}
                onChange={(e) => set({ repeat: { ...draft.repeat, every: e.target.value === '' ? '' : Number(e.target.value) } })} />
              <select aria-label="Repeat unit" className={INPUT} value={draft.repeat.unit} disabled={disabled} onChange={(e) => onChange(withRepeat(draft, e.target.value))}>
                <option value="day">{draft.repeat.every === 1 ? 'day' : 'days'}</option>
                <option value="week">{draft.repeat.every === 1 ? 'week' : 'weeks'}</option>
                <option value="month">{draft.repeat.every === 1 ? 'month' : 'months'}</option>
              </select>
            </div>
            <p className={HINT}>Every 1 to {MAX_EVERY}.</p>
            {errors.every && <p className={ERROR}>{errors.every}</p>}
            {errors.unit && <p className={ERROR}>{errors.unit}</p>}

            {draft.repeat.unit === 'week' && (
              <div>
                <div className="flex flex-wrap gap-1" role="group" aria-label="Repeat on">
                  {WEEKDAYS.map(({ day, short, long }) => {
                    const on = (draft.repeat.weekdays ?? []).includes(day)
                    return (
                      <button key={day} type="button" aria-pressed={on} aria-label={long} title={long} disabled={disabled} onClick={() => onChange(toggleWeekday(draft, day))}
                        className={`h-11 w-11 rounded-full border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-500/40 ${on ? 'border-teal-600 bg-teal-600 text-white hover:bg-teal-700 dark:border-teal-500 dark:bg-teal-500 dark:text-stone-950 dark:hover:bg-teal-400' : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-stone-600 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800'}`}>
                        {short}
                      </button>
                    )
                  })}
                </div>
                <p className={HINT}>Weeks start on Monday. At least one weekday.</p>
                {errors.weekdays && <p className={ERROR}>{errors.weekdays}</p>}
              </div>
            )}

            {draft.repeat.unit === 'month' && (
              <div className="space-y-2" role="radiogroup" aria-label="Monthly on">
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" name="sched-month" checked={monthRule === 'day'} disabled={disabled} onChange={() => onChange(withMonthRule(draft, 'day'))} />
                  On day {position?.day ?? 'N'}
                </label>
                <p className={`${HINT} !mt-0 pl-6`}>A month without that day is skipped.</p>
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  <input type="radio" name="sched-month" checked={monthRule === 'nth'} disabled={disabled} onChange={() => onChange(withMonthRule(draft, 'nth'))} />
                  On the
                  <select aria-label="Which weekday of the month" className={INPUT} value={draft.repeat.on?.nth ?? ''} disabled={disabled || monthRule !== 'nth'} onChange={(e) => onChange(withMonthRule(draft, 'nth', { nth: e.target.value === 'last' ? 'last' : Number(e.target.value), weekday: draft.repeat.on.weekday }))}>
                    {NTH_VALUES.map((n) => <option key={n} value={n}>{NTH_LABELS[n]}</option>)}
                  </select>
                  <select aria-label="Weekday of the month" className={INPUT} value={draft.repeat.on?.weekday ?? ''} disabled={disabled || monthRule !== 'nth'} onChange={(e) => onChange(withMonthRule(draft, 'nth', { nth: draft.repeat.on.nth, weekday: Number(e.target.value) }))}>
                    {WEEKDAYS.map(({ day, long }) => <option key={day} value={day}>{long}</option>)}
                  </select>
                </label>
                {errors.on && <p className={ERROR}>{errors.on}</p>}
              </div>
            )}

            <fieldset className="space-y-2">
              <legend className={LABEL}>Ends</legend>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="sched-ends" checked={draft.ends.type === 'never'} disabled={disabled} onChange={() => set({ ends: { type: 'never' } })} />Never</label>
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <input type="radio" name="sched-ends" checked={draft.ends.type === 'date'} disabled={disabled} onChange={() => set({ ends: { type: 'date', date: draft.ends.date ?? draft.startDate } })} />
                On
                <input type="date" aria-label="End date" className={INPUT} value={draft.ends.type === 'date' ? draft.ends.date : ''} disabled={disabled || draft.ends.type !== 'date'} onChange={(e) => set({ ends: { type: 'date', date: e.target.value } })} />
              </label>
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <input type="radio" name="sched-ends" checked={draft.ends.type === 'count'} disabled={disabled} onChange={() => set({ ends: { type: 'count', count: draft.ends.count ?? 10 } })} />
                After
                <input inputMode="numeric" aria-label="Number of occurrences" className={`${INPUT} w-20`} value={draft.ends.type === 'count' ? draft.ends.count : ''} disabled={disabled || draft.ends.type !== 'count'}
                  onChange={(e) => set({ ends: { type: 'count', count: e.target.value === '' ? '' : Number(e.target.value) } })} />
                occurrences
              </label>
              {errors.ends && <p className={ERROR}>{errors.ends}</p>}
              <p className={HINT}>After 1 to {MAX_COUNT} occurrences. "After N" counts the runs this schedule started or skipped on purpose. Times the server was down are not counted and not made up.</p>
            </fieldset>
          </div>
        )}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className={LABEL}>What to run</legend>
        {ACTIONS.map((action) => (
          <label key={action} className={`flex items-center gap-2 text-sm ${isIncluded(draft, action) ? 'text-stone-400 dark:text-stone-500' : ''}`}>
            <input type="checkbox" checked={draft.actions.includes(action) || isIncluded(draft, action)} disabled={disabled || isIncluded(draft, action)} onChange={() => onChange(toggleAction(draft, action))} />
            {ACTION_LABELS[action]}
            {isIncluded(draft, action) && <span className="text-xs">(included in the full pipeline)</span>}
          </label>
        ))}
        {errors.actions && <p className={ERROR}>{errors.actions}</p>}
        <p className={HINT}>One run is started. The full pipeline already checks expired ads, processes what waits and recalculates the scores; Process pending jobs checks expired ads first and ends with the scores; Check expired ads ends with the scores too. Same limits and same order of paid steps as a run you start yourself.</p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={draft.freeOnlyWhenBudgetUsed} disabled={disabled} onChange={(e) => set({ freeOnlyWhenBudgetUsed: e.target.checked })} />
          <span>When the paid budget is used up, continue with the free steps only
            <span className={`block ${HINT}`}>On: a used-up daily or monthly budget skips the paid steps and the run goes on with discovery, the free filters, the expiry check and the scores. Process pending jobs is all paid, so it is skipped. Off: the whole run is skipped. Activity says which.</span>
          </span>
        </label>
      </fieldset>

      <div className="space-y-1 text-sm" aria-live="polite">
        <p data-testid="next-run">{ready ? nextRunLine(draft, runtime, now) : 'Next run: fix the fields marked above to see it.'}</p>
        {cost && <p className="text-stone-600 dark:text-stone-400" data-testid="cost-line">{costWords(cost)}</p>}
      </div>
    </div>
  )
}

export default function ScheduledRunsPanel() {
  const [server, setServer] = useState(null)
  const [opened] = useState(() => Date.now()) // the clock until the server's own time arrives
  const [drafts, setDrafts] = useState([])
  const [editor, setEditor] = useState(null) // the open dialog: { key, isNew, value }; closed by Cancel, Escape or the backdrop with no change
  const [limit, setLimit] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)
  const [overlapNote, setOverlapNote] = useState(null)

  const apply = useCallback((data) => {
    setServer(data)
    setDrafts(data.schedules.map((s) => ({ ...s, _key: s.id })))
    setError(null)
  }, [])

  // The runtime part (last run, next run) is read again from the server and never written back; the configuration is the draft.
  const refreshRuntime = useCallback(async () => {
    const result = await fetchSchedules()
    if (result.ok) setServer((old) => (old ? { ...old, state: result.data.state, costHistory: result.data.costHistory, now: result.data.now } : result.data))
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchSchedules().then((result) => {
      if (cancelled) return
      if (result.ok) apply(result.data)
      else setError(result.data?.error || 'Pipeline API offline: scheduled runs cannot be read or changed.')
    })
    loadGateUsage().then((usage) => {
      const monthly = Number(usage?.settings?.monthlyLimit)
      if (!cancelled && Number.isFinite(monthly)) setLimit(monthly)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [apply])

  const now = server?.now ? Date.parse(server.now) : opened
  const runtimeOf = (s) => server?.state?.[s.id] ?? null
  const saved = server ? server.schedules.map(toConfig) : []
  const dirty = server !== null && JSON.stringify(drafts.map(toConfig)) !== JSON.stringify(saved)
  const problems = drafts.map((s) => validateSchedule(s).errors)
  const valid = problems.map((e) => Object.keys(e).length === 0)
  const invalid = valid.includes(false)
  const usable = drafts.filter((_, i) => valid[i]).map(toConfig) // warnings and the cost look only at schedules that can be computed
  const evaluatedById = Object.fromEntries(drafts.map((s) => [s.id || '', runtimeOf(s)?.evaluated ?? 0]))
  const clashes = server ? overlapWarnings(usable, now, evaluatedById) : []
  const total = server ? totalCost(usable, server.costHistory, limit, now, (s) => runtimeOf(s)?.evaluated ?? 0) : null

  const update = (key, next) => setDrafts((list) => list.map((s) => (s._key === key ? { ...next, _key: key } : s)))
  const add = () => setEditor({ key: `new-${Date.now()}-${drafts.length}`, isNew: true, value: blankSchedule(now) })
  const edit = (schedule) => setEditor({ key: schedule._key, isNew: false, value: schedule })
  // The dialog's Add and Save change the page draft only; nothing is persisted until the page's own Save.
  const commit = () => {
    if (!editor) return
    setDrafts((list) => (editor.isNew ? [...list, { ...editor.value, _key: editor.key }] : list.map((s) => (s._key === editor.key ? { ...editor.value, _key: editor.key } : s))))
    setEditor(null)
  }
  const remove = (key) => setDrafts((list) => list.filter((s) => s._key !== key))

  const handleSave = async () => {
    if (!dirty || invalid) return
    setBusy(true)
    setMessage(null)
    setOverlapNote(null)
    const result = await saveSchedules(drafts, toConfig)
    setBusy(false)
    if (!result.ok) {
      setError(result.data?.errors ? 'Some schedules are not valid. Check the fields marked above.' : result.data?.error || 'Not saved.')
      return
    }
    setError(null)
    setMessage('Saved. The scheduler uses the new times from now on.')
    if (result.data.overlaps?.length) setOverlapNote(`Two schedules fall at the same moment (${formatInZone(result.data.overlaps[0].at, DEFAULT_ZONE)} is the first). One starts; the other is skipped and Activity says so.`)
    const fresh = await fetchSchedules()
    if (fresh.ok) apply(fresh.data)
    else await refreshRuntime()
  }


  return (
    <Card title="Scheduled runs" description="Runs started for you at set times while Holojob is running. A run that cannot start (another run is active, or the paid budget is used up) is skipped, never queued, and Activity shows why.">
      {!server && !error && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {error && <Alert variant="error">{error}</Alert>}
      {server && (
        <div className="space-y-4">
          {drafts.length === 0 ? (
            <p className="text-sm text-stone-600 dark:text-stone-400">No scheduled runs yet.</p>
          ) : (
            <div>
              {/* The table always fits the panel: a fixed layout, only the Schedule column is flexible, one line and one height per row. */}
              <table className="w-full table-fixed text-left text-sm" data-testid="schedule-table">
                <colgroup><col /><col className="w-28" /><col className="w-40" /><col className="w-16" /><col className="w-24" /></colgroup>
                <thead className="text-xs uppercase tracking-wide text-stone-500 dark:text-stone-400">
                  <tr><th className="whitespace-nowrap py-2 pr-3">Schedule</th><th className="whitespace-nowrap py-2 pr-3">Last run</th><th className="whitespace-nowrap py-2 pr-3">Next run</th><th className="whitespace-nowrap py-2 pr-3">State</th><th className="py-2"><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {drafts.map((s, i) => {
                    const runtime = runtimeOf(s)
                    const words = lastWords(runtime?.last)
                    const next = valid[i] ? nextFor(toConfig(s), runtime, now) : null
                    const dim = s.enabled ? '' : 'opacity-60' // a paused row is dimmed; the switch and the actions stay at full strength
                    const cell = 'h-14 whitespace-nowrap py-1 pr-3 align-middle'
                    const lastNote = [runtime?.last?.scheduledAt && formatInZone(Date.parse(runtime.last.scheduledAt), s.zone), runtime?.last?.outcome === 'skipped' && 'See Activity for the reason.'].filter(Boolean).join('. ')
                    return (
                      <tr key={s._key} className="border-t border-stone-200 dark:border-stone-800" data-testid="schedule-row" data-state={s.enabled ? 'enabled' : 'paused'}>
                        <td className={`${cell} ${dim}`}>
                          <Tip text={valid[i] ? `${scheduleTitle(s)}: ${summarizeRecurrence(s, { full: true })}` : `${scheduleTitle(s)}: open it to see what is missing.`}>
                            {/* Two lines, one under the other, each on one line and each cut by the 40-character rule; the row keeps its height. */}
                            <div className="flex min-w-0 flex-col justify-center leading-tight">
                              <span className="block truncate font-medium" data-testid="schedule-name">{clipSummary(`${scheduleTitle(s)}${valid[i] ? '' : ' (not valid)'}`)}</span>
                              <span className="block truncate text-xs text-stone-600 dark:text-stone-400" data-testid="summary">{valid[i] ? clipSummary(summarizeRecurrence(s)) : 'Open it to see what is missing.'}</span>
                            </div>
                          </Tip>
                        </td>
                        <td className={`${cell} ${dim}`}>
                          <Tip text={lastNote || 'Not run yet'}><Badge variant={words.tone}>{words.text}</Badge></Tip>
                        </td>
                        <td className={`${cell} ${dim}`} data-testid="next-cell">{!s.enabled ? '\u2014' : next ? formatCompact(next.at, s.zone) : <span className="text-stone-600 dark:text-stone-400">None</span>}</td>
                        <td className={cell}><StateSwitch enabled={s.enabled} onToggle={() => update(s._key, { ...s, enabled: !s.enabled })} /></td>
                        <td className="h-14 whitespace-nowrap py-1 align-middle">
                          <div className="flex justify-end gap-1">
                            <IconAction label="Edit schedule" icon={Pencil} onClick={() => edit(s)} />
                            <IconAction label="Remove schedule" icon={Trash2} onClick={() => remove(s._key)} />
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {editor && (
            <Modal labelledBy="schedule-dialog-title" onClose={() => setEditor(null)} closeLabel="Cancel" className="rounded-xl border border-stone-200 bg-white p-5 shadow-xl dark:border-stone-700 dark:bg-stone-900 sm:max-w-2xl">
              <h4 id="schedule-dialog-title" className="mb-4 font-display text-lg font-semibold">{editor.isNew ? 'Add schedule' : 'Edit schedule'}</h4>
              <ScheduleForm draft={editor.value} onChange={(value) => setEditor({ ...editor, value })} errors={validateSchedule(editor.value).errors} runtime={editor.isNew ? null : runtimeOf(editor.value)} costHistory={server.costHistory} now={now} />
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setEditor(null)}>Cancel</Button>
                <Button onClick={commit} disabled={!validateSchedule(editor.value).ok}>{editor.isNew ? 'Add' : 'Save'}</Button>
              </div>
            </Modal>
          )}

          <div><Button variant="secondary" onClick={add} disabled={busy}>Add schedule</Button></div>

          {clashes.length > 0 && (
            <p className="text-sm text-amber-800 dark:text-amber-300" data-testid="overlap-warning">
              Two schedules fall at the same moment (first on {formatInZone(clashes[0].at, DEFAULT_ZONE)}, {DEFAULT_ZONE} time). You can still save: one starts and the other is skipped, and Activity says so.
            </p>
          )}

          {total && total.count > 0 && (
            <div className="text-sm" data-testid="cost-total">
              <p className="text-stone-700 dark:text-stone-300">
                {total.partial ? `At least about $${total.usd.toFixed(2)} a month for the schedules with an estimate; some have none yet.` : `About $${total.usd.toFixed(2)} a month for all enabled schedules.`} This is an estimate from the last finished runs, not a promise: the real limits are the ones in AI budget.
              </p>
              {total.overLimit && <p className="mt-1 text-amber-800 dark:text-amber-300" data-testid="cost-warning">That is more than the monthly limit of ${total.limit.toFixed(2)}. You can still save; a run that finds the budget used up goes on with the free steps only, or is skipped.</p>}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={handleSave} disabled={busy || !dirty || invalid}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Save
            </Button>
            {invalid && <span className="text-sm text-red-700 dark:text-red-300">Fix the schedules marked not valid to save.</span>}
            {!invalid && dirty && <span className="text-sm text-stone-600 dark:text-stone-400">Unsaved changes.</span>}
          </div>
          {overlapNote && <p className="text-sm text-amber-800 dark:text-amber-300">{overlapNote}</p>}
          <p className={HINT}>Nothing runs while Holojob is down, and what was missed is not made up.</p>
        </div>
      )}
      <Notify when={message} token={message} kind="activated" title="Saved scheduled runs">{message}</Notify>
    </Card>
  )
}
