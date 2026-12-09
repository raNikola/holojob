import { useCallback, useEffect, useRef } from 'react'
import { X } from 'lucide-react'

export const TOAST_AUTO_HIDE_MS = 15000

/**
 * The look of each kind (owner's reference design, light theme; the dark values are own translations). The solid kinds are white text on a colour;
 * `failed` is a white card with the title in red; `warn` stays amber. `info`, `success` and `error` are the older names and map onto the new set.
 */
export const TOAST_KIND_ALIASES = { info: 'edited', success: 'activated', error: 'failed' }
export const TOAST_KINDS = ['added', 'edited', 'activated', 'deleted', 'failed', 'warn']

const SOLID = 'text-white'
const kindStyles = {
  added: { card: `${SOLID} bg-[#3b72e8] hover:bg-[#2f63d4] dark:bg-[#3466d1] dark:hover:bg-[#2b58b8]`, title: 'text-white/90', detail: 'text-white/80' },
  edited: { card: `${SOLID} bg-[#6b6b6b] hover:bg-[#575757] dark:bg-stone-600 dark:hover:bg-stone-500`, title: 'text-white/90', detail: 'text-white/80' },
  activated: { card: `${SOLID} bg-[#26a69a] hover:bg-[#1f8f85] dark:bg-teal-700 dark:hover:bg-teal-600`, title: 'text-white/90', detail: 'text-white/85' },
  deleted: { card: `${SOLID} bg-[#e53935] hover:bg-[#cf2f2c] dark:bg-red-700 dark:hover:bg-red-600`, title: 'text-white/90', detail: 'text-white/85' },
  failed: {
    card: 'border border-stone-100 bg-white text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100',
    title: 'text-red-600 dark:text-red-400',
    detail: 'text-stone-500 dark:text-stone-400',
  },
  warn: {
    card: 'border border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100',
    title: 'text-amber-800 dark:text-amber-300',
    detail: 'text-amber-900/80 dark:text-amber-200/80',
  },
}

export const toastKindOf = (kind) => {
  const name = TOAST_KIND_ALIASES[kind] ?? kind
  return kindStyles[name] ? name : 'edited'
}

// The edge under each card: a narrow strip of the next card in the stack, then the soft drop shadow.
const EDGE = 'shadow-[0_5px_0_-2px_rgba(0,0,0,0.16),0_10px_18px_-6px_rgba(0,0,0,0.35)]'

/** Bottom-right stack, outside the page flow, newest last (at the bottom). Renders nothing when it has no toasts. */
export function ToastStack({ children }) {
  const items = [children].flat(Infinity).filter(Boolean)
  if (!items.length) return null
  return (
    <div className="pointer-events-none fixed bottom-20 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-3 md:bottom-4" data-testid="toast-stack">
      {items}
    </div>
  )
}

/**
 * One toast: a small UPPERCASE `title` (what happened), a bold `item` (the title or id it happened to) and, after " | ", a lighter `detail`.
 * With none of the three it shows `children` as plain content. `extra` is a node under the text (a link or a button).
 *
 * `autoHideMs` (omit for none) counts down only while the pointer and the keyboard focus are both away: hovering or focusing it pauses the
 * timer, leaving resumes with the time that was left. `onDismiss` omitted means no X (a notice that cannot be closed); the X shows on hover
 * and on focus. Escape on the toast dismisses it.
 */
export function Toast({ children, kind = 'info', title = null, item = null, detail = null, extra = null, autoHideMs = null, onDismiss = null, className = '', testId }) {
  const name = toastKindOf(kind)
  const style = kindStyles[name]
  const left = useRef(autoHideMs)
  const startedAt = useRef(0)
  const timer = useRef(null)
  const dismissRef = useRef(onDismiss)
  const hovered = useRef(false)
  const focused = useRef(false)
  useEffect(() => { dismissRef.current = onDismiss })

  const stop = useCallback(() => {
    if (timer.current === null) return
    clearTimeout(timer.current)
    timer.current = null
    left.current = Math.max(0, left.current - (Date.now() - startedAt.current))
  }, [])
  const start = useCallback(() => {
    if (autoHideMs === null || timer.current !== null || hovered.current || focused.current) return
    startedAt.current = Date.now()
    timer.current = setTimeout(() => { timer.current = null; dismissRef.current?.() }, left.current)
  }, [autoHideMs])

  useEffect(() => {
    start()
    return () => { if (timer.current !== null) clearTimeout(timer.current); timer.current = null }
  }, [start])

  const structured = title || item || detail
  return (
    <div
      role={name === 'failed' ? 'alert' : 'status'}
      data-testid={testId}
      data-toast-kind={name}
      className={`group pointer-events-auto relative flex items-start gap-2 rounded-xl px-4 py-3 text-sm transition-colors ${EDGE} ${style.card} ${className}`}
      onMouseEnter={() => { hovered.current = true; stop() }}
      onMouseLeave={() => { hovered.current = false; start() }}
      onFocus={() => { focused.current = true; stop() }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) { focused.current = false; start() } }}
      onKeyDown={(event) => { if (event.key === 'Escape' && onDismiss) { event.stopPropagation(); onDismiss() } }}
    >
      <div className="min-w-0 flex-1 break-words">
        {title && <p className={`text-[11px] font-semibold uppercase tracking-wider ${style.title}`}>{title}</p>}
        {item && (
          <p className="font-bold">
            {item}
            {detail && <span className={`font-normal ${style.detail}`}> | {detail}</span>}
          </p>
        )}
        {!item && detail && <p className={title ? '' : 'font-medium'}>{detail}</p>}
        {!structured && children}
        {extra && <div className="mt-1.5">{extra}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="shrink-0 rounded p-1 text-current opacity-0 transition-opacity hover:bg-black/10 focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-white/60 group-hover:opacity-80 group-hover:hover:opacity-100"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}
