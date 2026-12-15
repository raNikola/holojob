import { useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Lock, Trash2 } from 'lucide-react'
import Modal from '../ui/Modal'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Alert from '../ui/Alert'
import { changeStages, changeSwitches } from '../../modules/applications/applicationsClient'
import { activeStages, DAY_SETTINGS, DELETE_HELD_MESSAGE, dayRangeText, daySetting, isDaySetting, reorderDecision, retiredStages } from '../../modules/applications/stageRegistry'
import { INTERVIEW_STAGE } from '../../modules/applications/applicationEnums'
import { buildBoard, openCardsIn } from '../../modules/applications/boardModel'
import { useApplications } from '../../hooks/useApplications'
import { Notify } from '../../context/ToastContext'
import { todayLocal } from '../../modules/applications/localDay'

const INPUT = 'min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50'

function FixedRow({ label }) {
  return (
    <li className="flex items-center gap-2 rounded-lg bg-stone-50 px-3 py-2 text-sm text-stone-600 dark:bg-stone-900 dark:text-stone-400">
      <Lock className="h-3.5 w-3.5" aria-hidden />
      <span className="flex-1">{label}</span>
      <span className="text-xs">fixed</span>
    </li>
  )
}

/** Settings > Applications: the tracking switch and the board columns (TRACKER_PLAN 1.6, 1.7). */
export default function ApplicationSettingsPanel() {
  const applications = useApplications()
  const [drafts, setDrafts] = useState({})
  const [newLabel, setNewLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [offerRestore, setOfferRestore] = useState(null)
  const [dragKey, setDragKey] = useState(null)
  const [overKey, setOverKey] = useState(null)
  const [pendingKey, setPendingKey] = useState(null)
  const [rowError, setRowError] = useState(null)
  // Local draft of the two switches and the two numbers; one Save writes it once. Keys absent from it show the saved value.
  const [form, setForm] = useState({})
  // The removed column whose permanent delete is being confirmed ({ stage, error }), and the one a delete was refused for (the message is shown on its row).
  const [deleting, setDeleting] = useState(null)
  const [heldKey, setHeldKey] = useState(null)
  const trashRefs = useRef({})

  const { settings } = applications
  // counted from the cached store, so a move made on the board is already in it
  const counts = useMemo(() => {
    if (applications.status !== 'ready') return null
    const board = buildBoard(applications.store, settings, todayLocal())
    return Object.fromEntries(board.columns.map((c) => [c.key, c.cards.length]))
  }, [applications.status, applications.store, settings])
  if (applications.status === 'error') {
    return <Card title="Applications"><Alert variant="error">The application tracker could not be loaded: {applications.error}</Alert></Card>
  }
  if (!settings) return <Card title="Applications"><p className="text-sm text-stone-500">Loading…</p></Card>

  const savedEnabled = settings.trackingEnabled
  const switchValue = (key) => (form[key] !== undefined ? form[key] : key === 'followUpReminders' ? settings.followUpReminders !== false : settings[key])
  const enabled = switchValue('trackingEnabled')
  const reminders = switchValue('followUpReminders')
  const dayText = (key) => (form[key] !== undefined ? form[key] : String(daySetting(settings, key)))
  const dayValue = (key) => (dayText(key).trim() === '' ? NaN : Number(dayText(key)))
  const dayInvalid = (key) => !isDaySetting(key, dayValue(key))
  const saved = (key) => (key === 'followUpReminders' ? settings.followUpReminders !== false : DAY_SETTINGS[key] ? daySetting(settings, key) : settings[key])
  const changes = {}
  for (const key of ['trackingEnabled', 'followUpReminders', ...Object.keys(DAY_SETTINGS)]) {
    if (form[key] === undefined) continue
    const value = DAY_SETTINGS[key] ? dayValue(key) : form[key]
    if (value !== saved(key)) changes[key] = value
  }
  const dirty = Object.keys(changes).length > 0
  const invalidDay = Object.keys(DAY_SETTINGS).some((key) => form[key] !== undefined && dayInvalid(key))
  // Stage actions write at once and the server refuses them while tracking is off, so they follow the saved switch as well.
  const stagesOn = enabled && savedEnabled
  const active = activeStages(settings)
  const retired = retiredStages(settings)

  const run = async (call) => {
    setBusy(true)
    setError(null)
    setOfferRestore(null)
    try {
      await call()
      return true
    } catch (e) {
      setError(e.message)
      if (e.extra?.retiredKey) setOfferRestore(e.extra.retiredKey)
      return false
    } finally {
      setBusy(false)
    }
  }

  const rename = async (stage) => {
    const label = drafts[stage.key]
    if (label === undefined || label.trim() === stage.label) return
    if (await run(() => changeStages({ op: 'rename', key: stage.key, label }))) {
      setDrafts(({ [stage.key]: _done, ...rest }) => rest)
    }
  }

  const save = async () => {
    if (await run(() => changeSwitches(changes))) setForm({})
  }

  const decide = (toKey) => dragKey && reorderDecision(settings, dragKey, toKey, { busy, trackingEnabled: stagesOn })

  const endDrag = () => {
    setDragKey(null)
    setOverKey(null)
  }

  // The order on screen changes only as the server answers each single-step move.
  const reorder = async (fromKey, toKey) => {
    const decision = reorderDecision(settings, fromKey, toKey, { busy, trackingEnabled: stagesOn })
    if (decision.action !== 'move') return
    setBusy(true)
    setPendingKey(fromKey)
    setError(null)
    setRowError(null)
    try {
      for (const op of decision.ops) await changeStages(op)
    } catch (e) {
      setRowError({ key: fromKey, message: e.message })
    } finally {
      setPendingKey(null)
      setBusy(false)
    }
  }

  // Delete a removed column for good. A column that still holds applications is refused here and by the server alike; nothing asks to confirm then.
  const askDelete = (stage) => {
    setError(null)
    if (openCardsIn(applications.store, stage.key) > 0) { setHeldKey(stage.key); return }
    setHeldKey(null)
    setDeleting({ stage, error: null })
  }
  const closeDelete = () => {
    const key = deleting?.stage.key
    setDeleting(null)
    setTimeout(() => trashRefs.current[key]?.focus(), 0)
  }
  const confirmDelete = async () => {
    const { stage } = deleting
    setBusy(true)
    try {
      await changeStages({ op: 'delete', key: stage.key })
      setDeleting(null)
    } catch (e) {
      if (e.status === 409) { setDeleting(null); setHeldKey(stage.key) } else setDeleting({ stage, error: e.message })
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    if (await run(() => changeStages({ op: 'add', label: newLabel }))) setNewLabel('')
  }

  return (
    <Card title="Applications">
      <div className="space-y-5">
        <label className="flex items-start gap-2 text-sm text-stone-700 dark:text-stone-300">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(e) => setForm((d) => ({ ...d, trackingEnabled: e.target.checked }))}
            className="mt-0.5 rounded border-stone-300 text-teal-600 focus:ring-teal-500"
          />
          <span>
            Application tracking
            <span className="block text-xs text-stone-500">Off hides the board and refuses new changes. Nothing is deleted; switching it on again shows everything as it was.</span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm text-stone-700 dark:text-stone-300">
          <input
            type="checkbox"
            checked={reminders}
            disabled={busy || !enabled}
            onChange={(e) => setForm((d) => ({ ...d, followUpReminders: e.target.checked }))}
            className="mt-0.5 rounded border-stone-300 text-teal-600 focus:ring-teal-500"
          />
          <span>
            Follow-up reminders
            <span className="block text-xs text-stone-500">Shows what to do next on the Board and in "Due now" (follow up after 7 days without a reply, a ghost suggestion after long silence, deadlines, your own follow-up dates). In the app only: nothing is sent and nothing is written. Off hides them; switching it on again shows the same reminders.</span>
          </span>
        </label>

        <div className="space-y-3">
          <h3 className="text-sm font-medium text-stone-800 dark:text-stone-200">Days</h3>
          {Object.entries(DAY_SETTINGS).map(([key, spec]) => {
            const off = busy || !enabled || (key === 'reminderGhostDays' && !reminders)
            const bad = form[key] !== undefined && dayInvalid(key)
            return (
              <div key={key}>
                <label htmlFor={`day-setting-${key}`} className="block text-sm text-stone-700 dark:text-stone-300">{spec.label}</label>
                <input
                  id={`day-setting-${key}`} type="number" min={spec.min} max={spec.max} step={1}
                  value={dayText(key)} disabled={off}
                  aria-invalid={bad || undefined}
                  onChange={(e) => setForm((d) => ({ ...d, [key]: e.target.value }))}
                  className="mt-1 w-24 rounded-lg border border-stone-300 px-3 py-2 text-sm disabled:opacity-50 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50"
                />
                <span className="ml-2 text-xs text-stone-500">{spec.min}–{spec.max}, default {spec.def}</span>
                {bad && <p role="alert" className="text-xs text-red-700 dark:text-red-300">Enter {dayRangeText(key)}.</p>}
              </div>
            )
          })}
          <p className="text-xs text-stone-500">Rejected and Ghosted move to Closed after the first number of days; the ghost suggestion shows after the second.</p>
        </div>

        <div className="flex items-center gap-3">
          <Button disabled={busy || !dirty || invalidDay} onClick={save}>{busy ? 'Saving…' : 'Save'}</Button>
          {dirty && <span className="text-xs text-stone-500">Unsaved changes</span>}
          {dirty && !busy && <Button variant="ghost" onClick={() => setForm({})}>Discard</Button>}
        </div>
        {enabled && !savedEnabled && <p className="text-xs text-stone-500">Save to switch tracking on; the columns can be changed after that.</p>}

        <Notify when={error} kind="failed" title="Failed to save application settings">{error}</Notify>
        {offerRestore && (
          <Button variant="secondary" disabled={busy} onClick={() => run(() => changeStages({ op: 'unretire', key: offerRestore }))}>
            Restore the retired column instead
          </Button>
        )}

        <div>
          <h3 className="mb-2 text-sm font-medium text-stone-800 dark:text-stone-200">Board columns</h3>
          {!stagesOn && !(enabled && !savedEnabled) && <p className="mb-2 text-xs text-stone-500">Switch tracking on to change the columns.</p>}
          <ul className="space-y-2">
            <FixedRow label="Applied" />
            {active.map((stage, i) => {
              const count = counts?.[stage.key] ?? 0
              const draft = drafts[stage.key] ?? stage.label
              return (
                <li
                  key={stage.key}
                  onDragOver={(e) => {
                    if (decide(stage.key)?.action !== 'move') return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    if (overKey !== stage.key) setOverKey(stage.key)
                  }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && overKey === stage.key) setOverKey(null) }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const from = dragKey
                    endDrag()
                    if (from) reorder(from, stage.key)
                  }}
                  aria-busy={pendingKey === stage.key || undefined}
                  className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 ${overKey === stage.key
                    ? 'border-teal-500 bg-teal-50 ring-2 ring-teal-300 dark:bg-teal-950/30 dark:ring-teal-700'
                    : 'border-stone-200 dark:border-stone-700'} ${pendingKey === stage.key ? 'opacity-60' : ''}`}
                >
                  <span
                    role="img"
                    aria-label={`Drag ${stage.label} to reorder`}
                    draggable={!busy && stagesOn}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', stage.key)
                      e.dataTransfer.setDragImage(e.currentTarget.closest('li'), 0, 0)
                      setDragKey(stage.key)
                    }}
                    onDragEnd={endDrag}
                    className={busy || !stagesOn ? 'text-stone-300 dark:text-stone-700' : 'cursor-grab text-stone-500'}
                  >
                    <GripVertical className="h-4 w-4" />
                  </span>
                  <input
                    aria-label={`Name of the ${stage.label} column`}
                    className={INPUT}
                    value={draft}
                    disabled={busy || !stagesOn}
                    onChange={(e) => setDrafts((d) => ({ ...d, [stage.key]: e.target.value }))}
                    onKeyDown={(e) => e.key === 'Enter' && rename(stage)}
                  />
                  <Button variant="secondary" className="!min-h-0 !px-3 !py-1.5" disabled={busy || !stagesOn || draft.trim() === stage.label} onClick={() => rename(stage)}>Rename</Button>
                  <Button variant="ghost" className="!min-h-0 !px-2 !py-1.5" aria-label={`Move ${stage.label} up`} disabled={busy || !stagesOn || i === 0} onClick={() => run(() => changeStages({ op: 'move', key: stage.key, dir: 'up' }))}><ArrowUp className="h-4 w-4" /></Button>
                  <Button variant="ghost" className="!min-h-0 !px-2 !py-1.5" aria-label={`Move ${stage.label} down`} disabled={busy || !stagesOn || i === active.length - 1} onClick={() => run(() => changeStages({ op: 'move', key: stage.key, dir: 'down' }))}><ArrowDown className="h-4 w-4" /></Button>
                  <span className="w-24 text-right text-xs text-stone-500">{count} open</span>
                  {/* the Interview stage is fixed: the server refuses to retire it, so no button is offered */}
                  {stage.key !== INTERVIEW_STAGE && <Button variant="ghost" className="!min-h-0 !px-3 !py-1.5" disabled={busy || !stagesOn} onClick={() => run(() => changeStages({ op: 'retire', key: stage.key }))}>Remove</Button>}
                  {rowError?.key === stage.key && <p role="alert" className="w-full text-xs text-red-700 dark:text-red-300">{rowError.message}</p>}
                </li>
              )
            })}
            <FixedRow label="Rejected" />
            <FixedRow label="Ghosted" />
          </ul>
          <p className="mt-2 text-xs text-stone-500">
            Remove hides a column; it never deletes data. Applications already in it must be moved out first, and the
            history keeps its name. A removed column can be restored or deleted permanently below.
          </p>
          <div className="mt-3 flex gap-2">
            <input
              aria-label="New column name"
              className={INPUT}
              placeholder="New column name"
              value={newLabel}
              disabled={busy || !stagesOn}
              onChange={(e) => setNewLabel(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && newLabel.trim() && add()}
            />
            <Button variant="secondary" disabled={busy || !stagesOn || !newLabel.trim()} onClick={add}>Add column</Button>
          </div>
        </div>

        {retired.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium text-stone-800 dark:text-stone-200">Removed columns</h3>
            <ul className="space-y-1">
              {retired.map((stage) => (
                <li key={stage.key} className="flex flex-wrap items-center gap-2 text-sm text-stone-600 dark:text-stone-400">
                  <span className="flex-1">{stage.label}</span>
                  <Button variant="ghost" className="!min-h-0 !px-3 !py-1.5" disabled={busy || !stagesOn} onClick={() => run(() => changeStages({ op: 'unretire', key: stage.key }))}>Restore</Button>
                  <Button
                    variant="ghost" className="!min-h-0 !px-2 !py-1.5" disabled={busy || !stagesOn}
                    aria-label="Delete column permanently" title="Delete column permanently"
                    ref={(el) => { trashRefs.current[stage.key] = el }}
                    onClick={() => askDelete(stage)}
                  ><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                  {heldKey === stage.key && <p role="alert" className="w-full text-xs text-red-700 dark:text-red-300">{DELETE_HELD_MESSAGE}</p>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {deleting && (
        <Modal labelledBy="delete-column-title" onClose={closeDelete} closeDisabled={busy} className="max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-stone-900">
          <div>
            <h2 id="delete-column-title" className="text-base font-semibold text-stone-900 dark:text-stone-50">Delete “{deleting.stage.label}” permanently?</h2>
            <p className="text-sm text-stone-600 dark:text-stone-400">This cannot be undone, and the column cannot be restored. Past history keeps showing its name.</p>
          </div>
          {deleting.error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{deleting.error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" autoFocus disabled={busy} onClick={closeDelete}>Cancel</Button>
            <Button type="button" variant="danger" disabled={busy} onClick={confirmDelete}>Delete permanently</Button>
          </div>
        </Modal>
      )}
    </Card>
  )
}
