import { useState } from 'react'
import { X } from 'lucide-react'
import { MAX_TERMS } from '../../modules/jobs/jobFilters'

// One colour per position (owner mock 2026-12-10: 1st teal, 2nd amber, 3rd purple), square-cornered, light and dark.
const COLOURS = [
  'border-teal-300 bg-teal-50 text-teal-900 dark:border-teal-700 dark:bg-teal-950 dark:text-teal-100',
  'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100',
  'border-purple-300 bg-purple-50 text-purple-900 dark:border-purple-700 dark:bg-purple-950 dark:text-purple-100',
]
const ORDINAL = ['1st', '2nd', '3rd']

export const LIMIT_HINT = `Up to ${MAX_TERMS} terms. Remove one to add another.`

/**
 * Up to MAX_TERMS terms, each added with Enter and shown as a square tag; the x shows on hover (and on keyboard focus, and always on a touch screen) and
 * Backspace on the empty input removes the last one. A fourth term is refused with a short hint. Nothing is committed on blur: a half-typed word is not a filter.
 */
export default function TermsInput({ id, label, terms, onChange, placeholder, noun = 'term' }) {
  const [draft, setDraft] = useState('')
  const [hint, setHint] = useState(false)
  const full = terms.length >= MAX_TERMS

  const add = () => {
    const word = draft.trim()
    if (!word) return
    if (terms.some((t) => t.toLowerCase() === word.toLowerCase())) { setDraft(''); setHint(false); return }
    if (full) { setHint(true); return }
    onChange([...terms, word])
    setDraft('')
    setHint(false)
  }
  const remove = (index) => { onChange(terms.filter((_, i) => i !== index)); setHint(false) }
  const onKeyDown = (event) => {
    if (event.key === 'Enter') { event.preventDefault(); add() }
    else if (event.key === 'Backspace' && draft === '' && terms.length) { event.preventDefault(); remove(terms.length - 1) }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <div className="flex min-h-[2.5rem] flex-wrap items-center gap-1 rounded-lg border border-stone-300 bg-white px-2 py-1 focus-within:ring-2 focus-within:ring-teal-500/30 dark:border-stone-700 dark:bg-stone-950">
        {terms.map((term, i) => (
          <span key={term} title={`${ORDINAL[i]} ${noun}`} className={`group inline-flex max-w-full items-center gap-1 rounded-none border px-1.5 py-0.5 text-xs font-medium ${COLOURS[i % COLOURS.length]}`}>
            <span className="truncate">{term}</span>
            <button
              type="button"
              aria-label={`Remove ${label} ${term}`}
              onClick={() => remove(i)}
              className="rounded-none opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          id={id}
          aria-label={label}
          title={label}
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (hint) setHint(false) }}
          onKeyDown={onKeyDown}
          placeholder={terms.length ? (full ? '' : 'Add another…') : placeholder}
          className="min-w-[6rem] flex-1 bg-transparent px-1 py-1 text-sm outline-none dark:text-stone-50"
        />
      </div>
      {hint && <p role="status" className="absolute left-0 top-full z-10 mt-1 rounded bg-stone-800 px-2 py-1 text-xs text-white shadow dark:bg-stone-100 dark:text-stone-900">{LIMIT_HINT}</p>}
    </div>
  )
}
