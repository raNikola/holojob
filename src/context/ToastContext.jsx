import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { TOAST_AUTO_HIDE_MS, Toast, ToastStack } from '../components/ui/Toast'

/**
 * The one toast API for the whole app (owner brief 2026-12-09): `useToast()` gives `toast(opts)` and `dismiss(key)`; the provider owns the single
 * stack (bottom-right, newest at the bottom). No screen keeps toast state of its own.
 *
 * `toast({ kind, title, item, detail, extra, key, autoHideMs, closable, onClose, testId })`
 *   kind      added | edited | activated | deleted | failed | warn (older names: info, success, error)
 *   title     the small UPPERCASE line: what happened ("Added job")
 *   item      the bold line: the title or id it happened to
 *   detail    lighter text after " | "
 *   key       the same key replaces the toast (and restarts its timer); omit for a new one every call
 *   autoHideMs  default 15 s; `null` stays until closed. `failed` and `warn` default to staying.
 *   closable  false = no X (the toast goes only when `dismiss(key)` is called)
 *   onClose   called when the owner closes it or it times out, not when `dismiss` removes it
 */
const ToastContext = createContext(null)
let sequence = 0

const STAYS = new Set(['failed', 'error', 'warn'])

export function ToastProvider({ children }) {
  const [items, setItems] = useState([])

  const toast = useCallback((opts) => {
    const key = opts.key ?? `toast-${++sequence}`
    const autoHideMs = 'autoHideMs' in opts ? opts.autoHideMs : (STAYS.has(opts.kind) ? null : TOAST_AUTO_HIDE_MS)
    const item = { ...opts, key, autoHideMs, rev: ++sequence }
    setItems((prev) => [...prev.filter((t) => t.key !== key), item])
    return key
  }, [])

  const dismiss = useCallback((key) => {
    setItems((prev) => (prev.some((t) => t.key === key) ? prev.filter((t) => t.key !== key) : prev))
  }, [])

  const close = useCallback((item) => {
    setItems((prev) => prev.filter((t) => t.rev !== item.rev))
    item.onClose?.()
  }, [])

  const api = useMemo(() => ({ toast, dismiss }), [toast, dismiss])
  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastStack>
        {items.map((item) => (
          <Toast
            key={`${item.key}:${item.rev}`}
            kind={item.kind}
            title={item.title}
            item={item.item}
            detail={item.detail}
            extra={item.extra}
            testId={item.testId}
            autoHideMs={item.autoHideMs}
            onDismiss={item.closable === false ? null : () => close(item)}
          />
        ))}
      </ToastStack>
    </ToastContext.Provider>
  )
}

const OUTSIDE = { toast: () => null, dismiss: () => {} } // a component rendered alone (a test) raises nothing; the app always has the provider at its root

export function useToast() {
  return useContext(ToastContext) ?? OUTSIDE
}

const signatureOf = (kind, title, item, detail) => JSON.stringify([kind, title ?? null, item ?? null, typeof detail === 'string' ? detail : null])

/**
 * Declarative form of `toast()`, for where an inline banner used to sit: raises the toast when `when` becomes truthy and again when its text changes.
 * `token` (any value, e.g. the result object) raises it again when it changes even if the text is the same. Renders nothing. A toast already raised is not taken back when the component goes away (it is a message about something that happened).
 */
export function Notify(props) {
  const { when, kind = 'failed', title, item, children, detail = children, token = null, ...rest } = props
  const { toast } = useToast()
  const latest = useRef(null)
  useEffect(() => { latest.current = { detail, rest } })
  // `when` omitted means always on; an explicit undefined/null (e.g. `result?.errors` before any result) means off.
  const active = Object.hasOwn(props, 'when') ? Boolean(when) : true
  const signature = signatureOf(kind, title, item, detail)
  useEffect(() => {
    if (!active) return
    const { detail: text, rest: more } = latest.current
    toast({ ...more, kind, title, item, detail: text, key: `notify:${signature}` })
  }, [active, signature, token, kind, title, item, toast])
  return null
}

/**
 * A toast that lives exactly as long as `opts` is non-null (a run is going): no auto-hide, no X, removed when `opts` goes null or the component
 * unmounts. `opts` is `{ kind, title, item, detail, extra }`; only its text decides whether it is raised again.
 */
export function useStickyToast(key, opts) {
  const { toast, dismiss } = useToast()
  const latest = useRef(opts)
  useEffect(() => { latest.current = opts })
  const on = Boolean(opts)
  const signature = opts ? signatureOf(opts.kind, opts.title, opts.item, opts.detail) : ''
  useEffect(() => {
    if (!on) return undefined
    toast({ ...latest.current, key, autoHideMs: null, closable: false })
    return () => dismiss(key)
  }, [on, signature, key, toast, dismiss])
}
