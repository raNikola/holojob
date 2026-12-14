import { useState } from 'react'
import Button from '../ui/Button'
import Badge from '../ui/Badge'
import { addEvent } from '../../modules/applications/applicationsClient'
import { dismissEvent, dismissGhostEvent, doneEvent, doneLabel, ghostEvent, snoozeEvent } from '../../modules/applications/nudges'
import { addDays } from '../../modules/applications/foldApplication'

const SECTIONS = [
  { key: 'overdue', title: 'Overdue', tone: 'text-red-700 dark:text-red-300' },
  { key: 'today', title: 'Due today', tone: 'text-amber-700 dark:text-amber-300' },
  { key: 'soon', title: 'Coming up', tone: 'text-stone-600 dark:text-stone-400' },
  { key: 'suggestions', title: 'Suggestions', tone: 'text-stone-600 dark:text-stone-400' },
]

function whenText(entry) {
  if (entry.state === 'upcoming') return ''
  if (entry.when === 'overdue') return `${entry.daysOverdue} day${entry.daysOverdue === 1 ? '' : 's'} overdue`
  if (entry.when === 'today') return 'due today'
  return `due ${entry.dueDate}`
}

function Row({ entry, today, onOpen, onWritten }) {
  const [until, setUntil] = useState(addDays(today, 3))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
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
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }

  return (
    <li className="rounded-lg border border-stone-200 bg-white p-3 text-sm dark:border-stone-700 dark:bg-stone-900">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <button type="button" onClick={() => onOpen(entry)} className="text-left">
          <span className="block font-medium text-stone-900 dark:text-stone-100">{entry.company || '—'} · {entry.title || '—'}</span>
          <span className="block text-stone-700 dark:text-stone-300">{entry.label}{entry.detail ? ` — ${entry.detail}` : ''}</span>
          <span className="block text-xs text-stone-500">{whenText(entry)}</span>
          {entry.ghostCheck && <span className="block text-xs text-stone-500">Consider marking as ghosted ({entry.ghostCheck.toLowerCase()}). Nothing is changed unless you click.</span>}
        </button>
        {entry.state !== 'upcoming' && <div className="flex flex-wrap items-center gap-2">
          {done && <Button variant="secondary" disabled={busy} onClick={() => write(done)} title={entry.rule === 'N0' ? 'Marks the follow-up date done' : 'Records the message you sent'}>{doneLabel(entry)}</Button>}
          {dismiss && <Button variant="secondary" disabled={busy} onClick={() => write(dismiss)} title="Hides this reminder for good. Nothing is recorded as sent; a new message, date or stage change can bring a new one.">Not needed</Button>}
          {ghostable && <Button variant="secondary" disabled={busy} onClick={() => write(ghostEvent())} title="Sets the outcome Ghosted. It stays on the board for the number of days in Settings, then shows under Closed.">Mark as ghosted</Button>}
          {dismissGhost && <Button variant="ghost" disabled={busy} onClick={() => write(dismissGhost)} title="Hides only the ghost suggestion">Ghost check not needed</Button>}
          <label className="sr-only" htmlFor={`snooze-${entry.appId}-${entry.rule}`}>Snooze until</label>
          <input
            id={`snooze-${entry.appId}-${entry.rule}`} type="date" value={until} min={addDays(today, 1)} onChange={(e) => setUntil(e.target.value)}
            className="rounded-md border border-stone-300 px-2 py-1.5 text-xs dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50"
          />
          <Button variant="ghost" disabled={busy || !snooze} onClick={() => write(snooze)}>Snooze</Button>
        </div>}
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </li>
  )
}

/** The Board's "Due now" list: overdue and due-today tasks, a deadline coming up, and ghost suggestions apart. In-app only. */
export default function DueNowPanel({ due, today, onOpen, onWritten }) {
  const shown = SECTIONS.filter((s) => due[s.key].length)
  return (
    <section aria-label="Due now" className="rounded-xl border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-950/40">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-stone-800 dark:text-stone-200">
        Due now
        <Badge variant={due.count ? 'medium' : 'default'}>{due.count}</Badge>
      </h3>
      {!shown.length && <p className="text-sm text-stone-500">Nothing is due. Applications that wait for an answer show "Waiting for response" on their card.</p>}
      {shown.map((section) => (
        <div key={section.key} className="mb-2">
          <h4 className={`mb-1 text-xs font-semibold uppercase tracking-wide ${section.tone}`}>{section.title} ({due[section.key].length})</h4>
          <ul className="space-y-2">
            {due[section.key].map((entry) => <Row key={`${entry.appId}:${entry.rule}`} entry={entry} today={today} onOpen={onOpen} onWritten={onWritten} />)}
          </ul>
        </div>
      ))}
    </section>
  )
}
