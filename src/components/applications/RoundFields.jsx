import { useState } from 'react'
import Input from '../ui/Input'
import { CUSTOM_ROUND, MAX_ROUND_NAME, ROUND_NAMES, roundChoice } from '../../modules/applications/interviewRounds'

const SELECT_CLASS = 'w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50'

/**
 * The two fields of an interview round (owner decision 2026-12-14), both required: the name (a dropdown, "Custom" opens a text box for a
 * free name) and the exact date and time (a past time is fine). `value` is { name, at } with the name as it will be stored.
 */
export default function RoundFields({ value, onChange, idPrefix }) {
  const [custom, setCustom] = useState(roundChoice(value.name) === CUSTOM_ROUND)
  const choice = custom ? CUSTOM_ROUND : roundChoice(value.name)
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${idPrefix}-name`} className="mb-1.5 block text-sm font-medium text-stone-700 dark:text-stone-300">Round</label>
        <select
          id={`${idPrefix}-name`} className={SELECT_CLASS} value={choice}
          onChange={(e) => {
            const next = e.target.value
            setCustom(next === CUSTOM_ROUND)
            onChange({ ...value, name: next === CUSTOM_ROUND || next === '' ? '' : next })
          }}
        >
          <option value="">Choose a round…</option>
          {ROUND_NAMES.map((n) => <option key={n} value={n}>{n}</option>)}
          <option value={CUSTOM_ROUND}>{CUSTOM_ROUND}</option>
        </select>
      </div>
      {custom && (
        <Input
          label="Round name" id={`${idPrefix}-custom`} value={value.name} maxLength={MAX_ROUND_NAME} required
          onChange={(e) => onChange({ ...value, name: e.target.value })}
        />
      )}
      <Input label="Date and time" id={`${idPrefix}-at`} type="datetime-local" value={value.at} required onChange={(e) => onChange({ ...value, at: e.target.value })} />
    </div>
  )
}
