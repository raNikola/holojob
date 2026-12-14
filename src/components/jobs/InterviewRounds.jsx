import { useState } from 'react'
import Button from '../ui/Button'
import RoundFields from '../applications/RoundFields'
import { cleanRoundName, roundText } from '../../modules/applications/interviewRounds'
import { isInterviewAt } from '../../modules/applications/localDay'
import { describeError, addRound, editRound, removeRound } from '../../modules/applications/trackerController'
import { foldApplication } from '../../modules/applications/foldApplication'
import { isInterviewStage } from '../../modules/applications/stageRegistry'

/**
 * The interview rounds of an application in the Interview stage, in date order (owner decision 2026-12-14): add a round, edit one (the new
 * round is written, then the old one is voided) or remove one. The user decides how many there are. Only a record of when: no calendar.
 */
export default function InterviewRounds({ app, settings }) {
  const folded = foldApplication(app)
  const [form, setForm] = useState(null) // { id|null, name, at }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!isInterviewStage(settings, folded.stage)) return null
  const open = !folded.outcome
  const rounds = [...folded.rounds].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  if (!rounds.length && !open) return null
  const valid = form && Boolean(cleanRoundName(form.name)) && isInterviewAt(form.at)

  const run = async (work) => {
    setBusy(true)
    setError('')
    try {
      await work()
      setForm(null)
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-stone-200 p-3 text-sm dark:border-stone-700">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-stone-800 dark:text-stone-200">Interview rounds</h3>
        {open && !form && <Button variant="secondary" disabled={busy} onClick={() => setForm({ id: null, name: '', at: '' })}>Add round</Button>}
      </div>
      {rounds.length === 0 && <p className="mt-1 text-xs text-stone-500">No round recorded for this stage.</p>}
      <ul className="mt-2 space-y-1">
        {rounds.map((round) => (
          <li key={round.id} className="flex items-center justify-between gap-2">
            <span className="text-stone-700 dark:text-stone-300">{roundText(round)}</span>
            {open && (
              <span className="flex gap-1">
                <Button variant="ghost" disabled={busy} onClick={() => setForm({ id: round.id, name: round.name, at: round.at })}>Edit</Button>
                <Button variant="ghost" disabled={busy} onClick={() => run(() => removeRound(app, round))}>Remove</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {form && (
        <div className="mt-3 space-y-3 border-t border-stone-200 pt-3 dark:border-stone-700">
          <RoundFields key={form.id ?? 'new'} value={form} onChange={(next) => setForm({ ...form, ...next })} idPrefix="round-form" />
          <div className="flex gap-2">
            <Button
              disabled={busy || !valid}
              onClick={() => run(() => (form.id
                ? editRound(app, rounds.find((r) => r.id === form.id), form)
                : addRound(app, form)))}
            >
              {form.id ? 'Save round' : 'Add round'}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => { setForm(null); setError('') }}>Cancel</Button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </div>
  )
}
