// What the Jobs toolbar's view tabs and result count say (owner brief 2026-12-10). Pure: the boundaries come from the configured thresholds (`fit.matchCuts`, the
// Settings matchHighPercent / matchMainPercent), never from numbers written here, and the counts come from the list's own answer.
import { DEFAULT_MATCH_CUTS, MATCH_VIEWS } from './qualification.js'

/** The label of the band between the two thresholds: "65-89%" at the defaults (a single value when the thresholds meet). */
export function middleBandRange(cuts = DEFAULT_MATCH_CUTS) {
  const { high, main } = cuts ?? DEFAULT_MATCH_CUTS
  const top = Math.max(main, high - 1)
  return top === main ? `${main}%` : `${main}-${top}%`
}

/**
 * The tabs of Active, in order: Recommended, Match high+, Match main band, Unclear, Below main, All active. The four band tabs show once ads have been matched (or when one
 * is the open view). Recommended is not exclusive: an ad in a band tab may be in Recommended too. "Not matched yet" and Blocked are not tabs (see `FitCountTags`).
 * @returns {{ id: string, label: string }[]}
 */
export function fitTabs(fit, { loading = false } = {}) {
  if (!fit) return []
  const c = fit.counts
  const cuts = fit.matchCuts ?? DEFAULT_MATCH_CUTS
  const bands = c?.matching || MATCH_VIEWS.includes(fit.view)
  return [
    { id: 'recommended', label: `Recommended${loading ? ' (…)' : c ? ` (${c.recommended})` : ''}` },
    ...(bands ? [
      { id: 'high', label: `Match ${cuts.high}%+ (${loading ? '…' : c?.matchHigh ?? 0})` },
      { id: 'main', label: `Match ${middleBandRange(cuts)} (${loading ? '…' : c?.matchMain ?? 0})` },
      { id: 'unclear', label: `Unclear (${loading ? '…' : c?.unclear ?? 0})` },
      { id: 'low', label: `Below ${cuts.main}% (${loading ? '…' : c?.matchLow ?? 0})` },
    ] : []),
    { id: 'all', label: `All active${loading ? ' (…)' : c ? ` (${c.all})` : ''}` },
  ]
}

const jobs = (n) => `${n} ${n === 1 ? 'job' : 'jobs'}`

/**
 * "Showing N of M jobs": N the results after the owner's filters, M the jobs the selected view holds before them. "Showing M jobs" when no filter leaves anything out.
 * Both are counts of the whole list, not of the rows drawn so far. Without M (not loaded yet) only N is said.
 */
export function shownCountText(total, viewTotal, { loading = false } = {}) {
  if (loading) return 'Showing … jobs'
  if (!Number.isInteger(total)) return null
  if (!Number.isInteger(viewTotal) || total >= viewTotal) return `Showing ${jobs(total)}`
  return `Showing ${total} of ${jobs(viewTotal)}`
}
