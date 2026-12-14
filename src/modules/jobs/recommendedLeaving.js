// A Dismiss (Rejected) takes an ad out of Recommended (owner decision 2026-12-14). The server's list says so once it has been read again (seconds on the real data);
// until then this shows it at once: the row leaves the Recommended view and the counters go down by one. Display only, nothing is stored; the next list read replaces it.
import { jobMatchKey } from './jobStorage.js'

/** The ids of the shown rows the owner has just Dismissed that the last list read still had in Recommended (`inRecommended`, from `queryJobList`). */
export function leavingRecommended(rows, pending) {
  const out = new Set()
  if (!rows || !pending) return out
  for (const row of rows) {
    if (row?.inRecommended === true && row.status !== 'rejected' && pending[jobMatchKey(row)]?.status === 'rejected') out.add(row.jobId)
  }
  return out
}

/** The list's counts with `n` ads taken out of Recommended; `inRecommendedView` also takes them out of the shown view's own total. Returns the same object for n = 0. */
export function countsWithout(counts, n, { inRecommendedView = false } = {}) {
  if (!counts || !n) return counts
  const down = (value) => (Number.isInteger(value) ? Math.max(0, value - n) : value)
  const figures = counts.figures
  return {
    ...counts,
    ...(inRecommendedView ? { viewTotal: down(counts.viewTotal) } : {}),
    stats: counts.stats ? { ...counts.stats, recommended: down(counts.stats.recommended) } : counts.stats,
    fit: counts.fit ? { ...counts.fit, recommended: down(counts.fit.recommended), ...(inRecommendedView ? { shown: down(counts.fit.shown) } : {}) } : counts.fit,
    figures: figures ? {
      ...figures,
      active: { ...figures.active, recommended: down(figures.active?.recommended) },
      filtered: figures.filtered ? { ...figures.filtered, recommended: down(figures.filtered.recommended) } : figures.filtered,
    } : figures,
  }
}
