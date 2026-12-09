// The one definition of the Jobs list's categories, thresholds and counts (owner brief 2026-12-09). The Jobs screen, the server's list counts
// (`queryJobList`) and Analytics all count through this file, so a number means one thing wherever it is shown.
//
// What is counted, and over what:
//   - `active`   the WHOLE Active list: every row of it, before any filter the owner picked. This is the number Analytics shows.
//   - `filtered` the rows shown after the owner's filters (search, status, source, ...), still inside Active. The Jobs list shows it, labelled as such.
// Both are the same function over different rows, so the two can never be mixed up by a different rule. The rows are counted once each:
// the six categories below partition them, and `total` is their sum.
//
// The categories are the match bands of `qualification.js` (`matchBandOf`), unchanged: the thresholds come from the Jobs settings (Settings
// matchHighPercent / matchMainPercent) and are never written here; the boundary stays "at or above". "Recommended" is NOT a category: it is a derived
// figure (the ads at or above the lower threshold, at most Settings matchTarget, or, before any ad is matched, the ads at or above minFitScore).
// It is passed in, worked out by `recommendedCountOf` from the same Active rows.
//
// History of the old numbers (why they differed, and which one stays): docs/DECISIONS.md, "One definition of the Jobs counts".
import { DEFAULT_MATCH_CUTS, matchBandOf, withMatchCuts } from './qualification.js'

/** The ids of the categories, in the order they are shown. */
export const CATEGORY_IDS = ['high', 'main', 'low', 'unclear', 'notMatched', 'blocked']

/** The label of each category, from the thresholds in force (never numbers of its own). */
export function categoryLabels(cuts = DEFAULT_MATCH_CUTS) {
  const { high, main } = cuts ?? DEFAULT_MATCH_CUTS
  return {
    high: `Match ${high}% or more`,
    main: `Match ${main}% to ${Math.max(main, high - 1)}%`,
    low: `Match below ${main}%`,
    unclear: 'Unclear',
    notMatched: 'Not matched yet',
    blocked: 'Blocked',
  }
}

/** The category of one row: its match band, or "notMatched" for an ad no match has been worked out for. The row is read as it is (see `withMatchCuts`). */
export const categoryOf = (row) => matchBandOf(row) ?? 'notMatched'

/** `{ high, main, low, unclear, notMatched, blocked, total }` over `rows` (every row once; `total` is the sum). `cuts` are the Settings thresholds. */
export function categoryCounts(rows, cuts = null) {
  const counts = { high: 0, main: 0, low: 0, unclear: 0, notMatched: 0, blocked: 0, total: 0 }
  for (const row of withMatchCuts(rows || [], cuts)) {
    counts[categoryOf(row)] += 1
    counts.total += 1
  }
  return counts
}

/**
 * The figures of a list: `{ cuts, active, filtered }`, each a `categoryCounts` result plus `recommended` (the derived figure; null when it is not known for
 * those rows). `filtered` is null when the caller has no filtered rows (the same as the whole list).
 * @param {object[]} input.active          every row of the Active list, the server's statuses and the tracking laid over
 * @param {object[]|null} input.filtered   the rows shown after the owner's filters, inside Active
 * @param {object|null} input.cuts         `{ high, main }` from Settings, or null (the defaults of `qualification.js` stand in)
 * @param {number|null} input.recommended  the derived figure for the whole Active list (`recommendedCountOf`)
 * @param {number|null} input.filteredRecommended  the same for the filtered rows
 */
export function listFigures({ active, filtered = null, cuts = null, recommended = null, filteredRecommended = null }) {
  return {
    cuts: cuts ?? DEFAULT_MATCH_CUTS,
    active: { ...categoryCounts(active, cuts), recommended },
    filtered: filtered ? { ...categoryCounts(filtered, cuts), recommended: filteredRecommended } : null,
  }
}

/** Whether the filters narrow the list: the two numbers differ. Both are shown only then. */
export const filtersNarrow = (figures) => Boolean(figures?.filtered && figures.filtered.total !== figures.active.total)

/** The owner's status counts over the SAME rows as the total (the Active list, the saved ads that left the scored file included): New, Saved, Rejected, Applied manually. */
export function statusCounts(rows) {
  const counts = { new: 0, saved: 0, rejected: 0, applied_manually: 0 }
  for (const row of rows || []) {
    const status = row?.status || 'new'
    if (status in counts) counts[status] += 1
  }
  return counts
}
