import { Loader2 } from 'lucide-react'

/** The app's one loader for a screen or list area that has nothing to show yet: the spinner icon and a line of text (owner brief 2026-12-09). */
export function LoadingState({ label = 'Loading…', className = '' }) {
  return (
    <div role="status" className={`flex items-center justify-center gap-2 px-4 py-12 text-sm text-stone-600 dark:text-stone-400 ${className}`}>
      <Loader2 className="h-5 w-5 animate-spin text-teal-600" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

/** A line of text with the spinner, for a wait inside a screen that already shows something. */
export function InlineLoading({ label, className = '' }) {
  return (
    <p role="status" className={`flex items-center gap-2 text-sm text-stone-600 dark:text-stone-400 ${className}`}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {label}
    </p>
  )
}

/**
 * Lays a wait over content that stays on screen: the content is dimmed and not clickable, a thin moving bar runs along the top and a spinner sits over it.
 * `active` false renders the content as it is (same wrapper, so nothing shifts).
 */
export function BusyArea({ active, label = 'Updating…', children, className = '' }) {
  return (
    <div className={`relative ${className}`} aria-busy={active}>
      {active && (
        <>
          <div role="progressbar" aria-label={label} className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden rounded bg-teal-100 dark:bg-teal-950">
            <div className="h-full w-1/3 animate-holojob-bar bg-teal-600" />
          </div>
          <div role="status" className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
            <span className="flex items-center gap-2 rounded-full bg-white/90 px-3 py-1 text-xs text-stone-700 shadow dark:bg-stone-900/90 dark:text-stone-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" aria-hidden="true" />
              {label}
            </span>
          </div>
        </>
      )}
      <div className={active ? 'pointer-events-none select-none opacity-50 transition-opacity' : 'transition-opacity'} inert={active}>
        {children}
      </div>
    </div>
  )
}
