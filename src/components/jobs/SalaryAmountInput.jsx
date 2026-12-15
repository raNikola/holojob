import { useLayoutEffect, useRef } from 'react'
import { editAmount, pastedAmount } from '../../modules/jobs/salaryFilter'

/**
 * One salary figure field (owner brief 2026-12-15), the same for every salary field in the Jobs filters. It shows the digits with a dot as the thousands separator while
 * typing (1.000.000); the caller keeps the text and reads the number with `parseAmount`, so the stored and filtered value is a plain number. Digits only, no decimals;
 * a paste drops a decimal part; Backspace and Delete step over a separator instead of getting stuck on it; empty stays empty.
 */
export default function SalaryAmountInput({ value, onValue, onBlur, className, ...rest }) {
  const ref = useRef(null)
  const caret = useRef(null)

  // The browser puts the caret at the end of a re-written value: put it back where the digits were.
  useLayoutEffect(() => {
    if (caret.current !== null && ref.current && document.activeElement === ref.current) ref.current.setSelectionRange(caret.current, caret.current)
    caret.current = null
  })

  const apply = (raw, at) => {
    const next = editAmount(raw, at)
    caret.current = next.caret
    onValue(next.text)
  }
  const onChange = (e) => apply(e.target.value, e.target.selectionStart)
  const onPaste = (e) => {
    e.preventDefault()
    const el = e.target
    const digits = pastedAmount(e.clipboardData.getData('text'))
    const start = el.selectionStart
    const end = el.selectionEnd
    const raw = el.value.slice(0, start) + digits + el.value.slice(end)
    apply(raw, start + digits.length)
  }
  const onKeyDown = (e) => {
    const el = e.target
    if (el.selectionStart !== el.selectionEnd || e.ctrlKey || e.metaKey || e.altKey) return
    const at = el.selectionStart
    if (e.key === 'Backspace' && el.value[at - 1] === '.') { e.preventDefault(); el.setSelectionRange(at - 1, at - 1) }
    if (e.key === 'Delete' && el.value[at] === '.') { e.preventDefault(); el.setSelectionRange(at + 1, at + 1) }
  }

  return <input ref={ref} type="text" inputMode="numeric" autoComplete="off" value={value} onChange={onChange} onPaste={onPaste} onKeyDown={onKeyDown} onBlur={onBlur} className={className} {...rest} />
}
