import { timeline } from '../../modules/applications/trackerController'

/** Every event of one application, newest first. Read only: a correction is a new entry, and the entry it replaces stays here, marked voided. */
export default function ApplicationTimeline({ app, settings }) {
  const lines = timeline(app, settings)
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-stone-600 dark:text-stone-400">History ({lines.length})</summary>
      <ul className="mt-2 space-y-1 text-stone-700 dark:text-stone-300">
        {lines.map((line) => (
          <li key={line.id} className={line.voided ? 'text-stone-400 line-through dark:text-stone-500' : undefined}>
            <span className="text-xs text-stone-500">{line.date}</span> <span className="font-medium">{line.title}</span>
            {line.detail ? <span className="text-stone-600 dark:text-stone-400"> · {line.detail}</span> : null}
            {line.voided ? <span className="no-underline"> (voided)</span> : null}
          </li>
        ))}
      </ul>
    </details>
  )
}
