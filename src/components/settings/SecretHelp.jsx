import { INSTRUCTIONS } from '../../modules/secrets/instructions'

/** The text link that opens or closes an instruction panel. */
export function HelpToggle({ label, open, onToggle }) {
  return (
    <button type="button" className="text-teal-700 underline hover:no-underline dark:text-teal-400" aria-expanded={open} onClick={onToggle}>
      {label}
    </button>
  )
}

export function HelpPanel({ id }) {
  const { steps, note, warning, link } = INSTRUCTIONS[id]
  return (
    <div data-help={id} className="space-y-2 rounded-lg bg-stone-50 p-3 text-xs text-stone-700 dark:bg-stone-950 dark:text-stone-300">
      <ol className="list-decimal space-y-1 pl-4">{steps.map((step) => <li key={step}>{step}</li>)}</ol>
      {note && <p>{note}</p>}
      {warning && <p className="font-medium text-red-700 dark:text-red-400">{warning}</p>}
      <p>
        <a className="text-teal-700 underline hover:no-underline dark:text-teal-400" href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a>
      </p>
    </div>
  )
}
