/**
 * The filled segmented switch of the Jobs toolbar (Active / History), one component for every screen that needs one: a group of buttons,
 * the open one `aria-pressed` and filled teal. `options` is [{ id, label }]; `label` names the group for assistive tech.
 */
export default function SegmentedControl({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} className="inline-flex overflow-hidden rounded-lg border border-stone-300 dark:border-stone-700">
      {options.map(({ id, label: text }) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={`px-4 py-1.5 text-sm font-semibold ${value === id ? 'bg-teal-600 text-white' : 'bg-white text-stone-700 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800'}`}
        >
          {text}
        </button>
      ))}
    </div>
  )
}
