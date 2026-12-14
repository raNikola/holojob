import { useState } from 'react'
import Button from '../ui/Button'
import Modal from '../ui/Modal'
import RoundFields from './RoundFields'
import { cleanRoundName } from '../../modules/applications/interviewRounds'
import { isInterviewAt } from '../../modules/applications/localDay'

/**
 * Asks for an interview round: its name and its exact date and time, both required, a past time is fine. Used when a card moves into the
 * Interview stage (the first round) and by "Add round". Nothing is written until the confirm button; Cancel, Escape and an incomplete form
 * leave everything as it was. It only records the round: no calendar entry is made.
 */
export default function InterviewRoundDialog({ title, intro, confirmLabel, onConfirm, onCancel }) {
  const [round, setRound] = useState({ name: '', at: '' })
  const valid = Boolean(cleanRoundName(round.name)) && isInterviewAt(round.at)
  return (
    <Modal
      labelledBy="interview-round-title"
      onClose={onCancel}
      as="form"
      noValidate
      onSubmit={(event) => { event.preventDefault(); if (valid) onConfirm({ name: cleanRoundName(round.name), at: round.at }) }}
      className="max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-stone-900"
    >
      <div>
        <h2 id="interview-round-title" className="text-base font-semibold text-stone-900 dark:text-stone-50">{title}</h2>
        {intro && <p className="text-sm text-stone-600 dark:text-stone-400">{intro}</p>}
      </div>
      <RoundFields value={round} onChange={setRound} idPrefix="interview-round" />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!valid}>{confirmLabel}</Button>
      </div>
    </Modal>
  )
}
