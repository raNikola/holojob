import { useState } from 'react'
import Button from '../ui/Button'
import Modal from '../ui/Modal'
import RoundFields from './RoundFields'
import { moveChoices } from '../../modules/applications/boardModel'
import { cleanRoundName, roundIsComplete } from '../../modules/applications/interviewRounds'
import { isInterviewStage } from '../../modules/applications/stageRegistry'

const SELECT_CLASS = 'w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50'

/**
 * Move a card from its menu button (owner correction 2026-12-15): a dropdown of the board's columns (the card's own column and the
 * removed ones are not listed: the same `moveChoices` the drag and drop uses). Choosing Interview shows the round fields in this dialog,
 * and Move stays disabled until the round has a name and an exact date and time. It only reports the choice: the board runs the same
 * `handleMove` as a drop, so both paths write the same events. Nothing is written until Move.
 */
export default function MoveDialog({ card, settings, onConfirm, onCancel }) {
  const [toStage, setToStage] = useState('')
  const [round, setRound] = useState({ name: '', at: '' })
  const options = moveChoices(settings, card.column)
  const interview = Boolean(toStage) && isInterviewStage(settings, toStage)
  const valid = Boolean(toStage) && (!interview || roundIsComplete(round))
  return (
    <Modal
      labelledBy="move-dialog-title"
      onClose={onCancel}
      as="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) onConfirm(toStage, interview ? { name: cleanRoundName(round.name), at: round.at } : undefined)
      }}
      className="max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl dark:bg-stone-900"
    >
      <div>
        <h2 id="move-dialog-title" className="text-base font-semibold text-stone-900 dark:text-stone-50">{card.company || card.title || 'Application'}</h2>
        {card.company && card.title && <p className="text-sm text-stone-600 dark:text-stone-400">{card.title}</p>}
      </div>
      <div>
        <label htmlFor="move-dialog-column" className="mb-1.5 block text-sm font-medium text-stone-700 dark:text-stone-300">Move to</label>
        <select id="move-dialog-column" autoFocus className={SELECT_CLASS} value={toStage} onChange={(e) => setToStage(e.target.value)}>
          <option value="">Choose a column…</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      {interview && <RoundFields value={round} onChange={setRound} idPrefix="move-round" />}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!valid}>Move</Button>
      </div>
    </Modal>
  )
}
