export const SERVICE_TIER_OPTIONS = [
  { value: 'standard', label: 'Standard' },
  { value: 'flex', label: 'Flex (about half the price)' },
]

/**
 * The default service tier (the AI Provider selection's `serviceTier`; "Processing option" before 2026-12-01). It is the tier of every OpenAI call that has no
 * tier of its own: the browser AI features, and any paid step set to "As the default tier". Shown in Settings > Paid steps and service tiers, in one place with
 * the tiers of the steps. Flex 429 / 503 is never retried at Standard, with one exception: the job-ops fit score's own re-ask setting (owner, 2026-11-30).
 */
export default function AIServiceTierSelector({ value, onChange }) {
  return (
    <div>
      <select
        aria-label="Default service tier"
        value={value === 'flex' ? 'flex' : 'standard'}
        onChange={(e) => onChange(e.target.value === 'flex' ? 'flex' : 'standard')}
        className="rounded border border-stone-300 px-2 py-1 text-sm dark:border-stone-600 dark:bg-stone-800"
      >
        {SERVICE_TIER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <p className="mt-1 text-xs text-stone-500">
        Flex costs less but can be temporarily unavailable: the call then fails and is not retried at Standard. The one exception is the job-ops fit
        score, which can ask once more at Standard when its own setting below says so.
      </p>
    </div>
  )
}
