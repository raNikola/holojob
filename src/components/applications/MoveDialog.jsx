import { useEffect, useRef, useState } from 'react'
import Button from '../ui/Button'
import Modal from '../ui/Modal'
import RoundFields from './RoundFields'
import { moveDialogChoices, moveDialogReady } from '../../modules/applications/boardModel'
import { isInterviewStage } from '../../modules/applications/stageRegistry'

function Group({ legend, options, value, onChange, first }) {
  if (!options.length) return null
  return (
    <fieldset className="space-y-1">
      <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">{legend}</legend>
      {options.map((o, i) => (
        <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-stone-800 hover:bg-stone-50 dark:text-stone-200 dark:hover:bg-stone-800">
          <input
            ref={first && i === 0 ? first : undefined}
            type="radio" name="move-target" value={o.value} checked={value === o.value}
            onChange={() => onChange(o.value)} className="text-teal-600"
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  )
}

/**
 * "Move [company]" on a card (owner brief 2026-12-14): the active stages and the outcomes in one list, the keyboard and touch way to what a drag
 * does. Choosing Interview shows the round's name and exact date and time in this same dialog (the same fields and rules as Add round), and the
 * button stays off until both are given. Nothing is written until Move; Cancel and Escape change nothing. Focus starts on the first option; the
 * board puts it back on the card's Move button when the dialog closes.
 */
export default function MoveDialog({ card, settings, onConfirm, onCancel }) {
  const { stages, outcomes } = moveDialogChoices(settings, card)
  const [choice, setChoice] = useState('')
  const [round, setRound] = useState({ name: '', at: '' })
  const first = useRef(null)
  useEffect(() => { first.current?.focus() }, [])
  const asksRound = Boolean(choice) && isInterviewStage(settings, choice)
  const ready = moveDialogReady(settings, card, choice, round)
  return (
    <Modal
      labelledBy="move-dialog-title"
      onClose={onCancel}
      as="form"
      noValidate
      onSubmit={(event) => { event.preventDefault(); if (ready) onConfirm(choice, asksRound ? round : null) }}
      className="max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-stone-900"
    >
      <h2 id="move-dialog-title" className="text-base font-semibold text-stone-900 dark:text-stone-50">Move {card.company || 'application'}</h2>
      <Group legend="Stage" options={stages} value={choice} onChange={setChoice} first={first} />
      <Group legend="Outcome" options={outcomes} value={choice} onChange={setChoice} />
      {asksRound && (
        <div className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-700">
          <p className="text-sm text-stone-600 dark:text-stone-400">First interview round. A past time is fine.</p>
          <RoundFields value={round} onChange={setRound} idPrefix="move-round" />
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!ready}>Move</Button>
      </div>
    </Modal>
  )
}
