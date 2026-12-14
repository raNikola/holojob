import { useEffect, useRef, useState } from 'react'
import Button from '../ui/Button'
import Modal from '../ui/Modal'
import { addEvent } from '../../modules/applications/applicationsClient'
import { dismissEvent, dismissGhostEvent, doneEvent, doneLabel, ghostEvent, snoozeEvent } from '../../modules/applications/nudges'
import { addDays } from '../../modules/applications/foldApplication'

/** The words of why a card has a reminder: "No reply in 26 days", else the rule's label. */
export const reminderReason = (entry) => entry.detail || entry.label

/** Whether a card has a reminder to act on: its next action is due (a task, a deadline or the ghost suggestion). Nothing else (waiting, "Next: [round]", closed, reminders off) does. */
export const hasReminder = (card) => card.next?.state === 'due'

function whenText(entry) {
  if (entry.when === 'overdue') return `${entry.daysOverdue} day${entry.daysOverdue === 1 ? '' : 's'} overdue`
  if (entry.when === 'today') return 'due today'
  return `due ${entry.dueDate}`
}

/**
 * The reminder of one card, with the actions the old Due now rows had (same events, same helpers from nudges.js): Sent (or Done where the
 * rule has it), Not needed, Snooze until a date, Mark as ghosted for the ghost suggestion, and "Ghost check not needed" for the ghost line
 * that rides on another reminder. `entry` is the card's next action with its company and title. Each action writes one event; the dialog closes
 * when it is saved and shows the error otherwise. `onWritten(result)` gets the server's answer (the follow-up email notice reads it).
 */
export default function ReminderDialog({ entry, today, onWritten, onClose }) {
  const [until, setUntil] = useState(addDays(today, 3))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const box = useRef(null)
  useEffect(() => { box.current?.querySelector('button:not(:disabled)')?.focus() }, [])
  const done = doneEvent(entry)
  const dismiss = dismissEvent(entry)
  const ghostable = entry.rule === 'N2' || Boolean(entry.ghostCheck)
  const dismissGhost = dismissGhostEvent(entry)
  const snooze = snoozeEvent(entry, until, today)

  const write = async (event) => {
    if (!event || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await addEvent(entry.appId, event)
      onWritten?.(result)
      onClose()
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }

  return (
    <Modal labelledBy="reminder-dialog-title" onClose={onClose} closeDisabled={busy} className="max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-stone-900">
      <div ref={box} className="space-y-4">
        <div>
          <h2 id="reminder-dialog-title" className="text-base font-semibold text-stone-900 dark:text-stone-50">{entry.company || '—'} · {reminderReason(entry)}</h2>
          <p className="text-sm text-stone-600 dark:text-stone-400">{entry.title || '—'}{entry.detail ? ` · ${entry.label}` : ''} · {whenText(entry)}</p>
          {entry.ghostCheck && <p className="mt-1 text-xs text-stone-500">Consider marking as ghosted ({entry.ghostCheck.toLowerCase()}). Nothing is changed unless you click.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {done && <Button variant="secondary" disabled={busy} onClick={() => write(done)} title={entry.rule === 'N0' ? 'Marks the follow-up date done' : 'Records the message you sent'}>{doneLabel(entry)}</Button>}
          {dismiss && <Button variant="secondary" disabled={busy} onClick={() => write(dismiss)} title="Hides this reminder for good. Nothing is recorded as sent; a new message, date or stage change can bring a new one.">Not needed</Button>}
          {ghostable && <Button variant="secondary" disabled={busy} onClick={() => write(ghostEvent())} title="Sets the outcome Ghosted. It stays on the board for the number of days in Settings, then shows under Closed.">Mark as ghosted</Button>}
          {dismissGhost && <Button variant="ghost" disabled={busy} onClick={() => write(dismissGhost)} title="Hides only the ghost suggestion">Ghost check not needed</Button>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm text-stone-700 dark:text-stone-300" htmlFor={`snooze-${entry.appId}-${entry.rule}`}>Snooze until</label>
          <input
            id={`snooze-${entry.appId}-${entry.rule}`} type="date" value={until} min={addDays(today, 1)} onChange={(e) => setUntil(e.target.value)}
            className="rounded-md border border-stone-300 px-2 py-1.5 text-xs dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50"
          />
          <Button variant="ghost" disabled={busy || !snooze} onClick={() => write(snooze)}>Snooze</Button>
        </div>
        {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
        <div className="flex justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Close</Button>
        </div>
      </div>
    </Modal>
  )
}
