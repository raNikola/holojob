import { useState } from 'react'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Modal from '../ui/Modal'
import { isInterviewAt } from '../../modules/applications/localDay'

/**
 * Moving a card into an interview-flagged stage asks for the exact date and time first (a past time is fine). Nothing is written
 * until Move; Cancel, Escape and an empty field leave the card where it was. It only records when: no calendar entry is made.
 */
export default function InterviewTimeDialog({ stageLabel, company, onConfirm, onCancel }) {
  const [at, setAt] = useState('')
  const valid = isInterviewAt(at)
  return (
    <Modal
      labelledBy="interview-time-title"
      onClose={onCancel}
      as="form"
      noValidate
      onSubmit={(event) => { event.preventDefault(); if (valid) onConfirm(at) }}
      className="max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-stone-900"
    >
      <div>
        <h2 id="interview-time-title" className="text-base font-semibold text-stone-900 dark:text-stone-50">Interview date and time</h2>
        <p className="text-sm text-stone-600 dark:text-stone-400">{company ? `${company}: ` : ''}moving to {stageLabel}. A past time is fine.</p>
      </div>
      <Input label="Date and time" id="interview-time-input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} required />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!valid}>Move</Button>
      </div>
    </Modal>
  )
}
