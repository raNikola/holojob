/**
 * The Board's Closed segment: the applications that are on no board column, newest closed first, as an open list. The list is computed
 * (boardModel.buildBoard), never stored; a click opens Job Details. All records on the Records tab is unchanged.
 */
export default function ClosedList({ closedList, onOpen }) {
  if (!closedList.length) {
    return <p className="text-sm text-stone-600 dark:text-stone-400">Nothing is closed yet. A Rejected or Ghosted application moves here after the number of days set in Settings → Applications; the other outcomes (Withdrawn, Position closed, Offer declined, Offer accepted) move here at once.</p>
  }
  return (
    <ul aria-label="Closed applications" className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white px-3 py-1 text-sm dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-950/40">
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
  )
}
