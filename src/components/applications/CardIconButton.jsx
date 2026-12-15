/**
 * An icon-only action on a Board card (the bell, Move). The accessible name is `label`; the tooltip is the project's own, not the
 * browser's `title`, because a native tooltip cannot follow the dark theme. Every hover, focus and active colour has its `dark:`
 * pair, so the button is readable in both themes (owner correction 2026-12-15).
 */
const TONES = {
  amber: 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 hover:text-amber-900 active:bg-amber-200 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-900/60 dark:hover:text-amber-100 dark:active:bg-amber-900',
  neutral: 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100 hover:text-stone-900 active:bg-stone-200 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800 dark:hover:text-stone-50 dark:active:bg-stone-700',
}

export default function CardIconButton({ label, detail = null, tone = 'neutral', icon: Icon, className = '', ...props }) {
  return (
    <span className="group relative inline-flex shrink-0">
      <button
        type="button"
        aria-label={label}
        className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors focus:outline-none focus:ring-2 focus:ring-teal-500/40 disabled:opacity-60 ${TONES[tone]} ${className}`}
        {...props}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full right-0 z-30 mb-1 hidden w-max max-w-[16rem] rounded-lg border border-stone-200 bg-white px-2 py-1 text-xs font-normal leading-snug text-stone-700 shadow-lg group-focus-within:block group-hover:block dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
      >
        {label}
        {detail && <span className="block text-stone-500 dark:text-stone-400">{detail}</span>}
      </span>
    </span>
  )
}
