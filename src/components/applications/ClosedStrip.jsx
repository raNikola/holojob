/**
 * The applications that are on no board column: collapsed to "Closed (n)", opened to a list, newest closed first. The list is
 * computed (boardModel.buildBoard), never stored; a click opens Job Details. All records on the Records tab is unchanged.
 */
export default function ClosedStrip({ closedList, onOpen }) {
  if (!closedList.length) return null
  return (
    <details className="rounded-xl border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-950/40">
      <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-stone-800 dark:text-stone-200">Closed ({closedList.length})</summary>
      <ul className="divide-y divide-stone-100 px-3 pb-2 text-sm dark:divide-stone-800">
        {closedList.map((entry) => (
          <li key={entry.appId}>
            <button type="button" onClick={() => onOpen(entry)} className="grid w-full grid-cols-[1fr_1fr_auto_auto] items-baseline gap-3 py-2 text-left hover:bg-stone-50 dark:hover:bg-stone-900/50">
              <span className="font-medium text-stone-900 dark:text-stone-100">{entry.company || '—'}</span>
              <span className="text-stone-600 dark:text-stone-400">{entry.title || '—'}</span>
              <span className="text-stone-700 dark:text-stone-300">{entry.outcomeLabel}</span>
              <span className="text-xs text-stone-500">{entry.closedDate ?? 'no date'}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
