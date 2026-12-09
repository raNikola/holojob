// What the Analytics tab shows, in four groups (owner brief 2026-12-09). Nothing is counted here: the list's numbers are `listFigures.js` (the whole Active list, and
// the rows after the owner's filters, kept apart), the application numbers are the tracker's, the run numbers are the last run's record.
import { CATEGORY_IDS, categoryLabels, filtersNarrow } from './listFigures.js'
import { lastPaidRun } from './pipelineView.js'
import { formatDuration, formatTime, paidSteps } from '../activity/runView.js'

const RUN_TYPE_WORDS = { full: 'Run full pipeline', pending: 'Process pending jobs' }

/** Group 1, Application performance: the tracker's counts. */
export const applicationFigures = (stats) => [
  { label: 'Applied', value: stats?.crmApplied ?? null },
  { label: 'Interviewing', value: stats?.crmInterviewing ?? null },
  { label: 'Offers', value: stats?.crmOffers ?? null },
  { label: 'Rejected', value: stats?.crmRejected ?? null },
  { label: 'Follow-ups due', value: stats?.crmFollowUpsDue ?? null },
]

/**
 * Group 2, Job inventory. The whole Active count comes first and is labelled as such; the count after the owner's filters is a second, labelled number shown only
 * when the filters narrow the list. The status counts are over the Active list too; Applied ads are not in it (owner decision 2026-12-09), so there is no Applied row here: Application performance counts them.
 */
export function inventoryFigures({ figures, stats }) {
  const rows = [
    { label: 'Active jobs', value: figures?.active?.total ?? null, note: 'the whole Active list, before any filter' },
    ...(filtersNarrow(figures) ? [{ label: 'Shown after your filters', value: figures.filtered.total, note: 'inside Active, with the filters set on the Jobs tab' }] : []),
    { label: 'New', value: stats?.new ?? null },
    { label: 'Saved', value: stats?.saved ?? null },
    { label: 'Rejected', value: stats?.rejected ?? null },
  ]
  return rows
}

/**
 * Group 3, Job quality: the six categories of the Active list, named with the thresholds in force, each once (they add up to the Active count); and Recommended as a
 * derived figure beside them, never one of them. `filtered` is the same counts after the owner's filters, shown only when they narrow the list.
 */
export function qualityFigures(figures) {
  if (!figures) return { categories: [], recommended: null, narrowed: false }
  const labels = categoryLabels(figures.cuts)
  const narrowed = filtersNarrow(figures)
  return {
    categories: CATEGORY_IDS.map((id) => ({ id, label: labels[id], value: figures.active[id], filtered: narrowed ? figures.filtered[id] : null })),
    recommended: figures.active.recommended ?? null,
    recommendedFiltered: narrowed ? figures.filtered.recommended ?? null : null,
    narrowed,
    total: figures.active.total,
  }
}

/** Group 4, the latest run's discovery and processing cost, from its record (the latest finished run that did paid work). Null without one. */
export function latestRunFigures(runs) {
  const run = lastPaidRun(runs)
  if (!run) return null
  const sources = run.sources ?? []
  const counted = (status) => sources.filter((source) => source.status === status).length
  return {
    title: `${RUN_TYPE_WORDS[run.runType] ?? 'Run'}, ${run.startedAt ? formatTime(run.startedAt) : 'time not recorded'}`,
    status: run.status,
    rows: [
      { label: 'New jobs', value: Number.isFinite(run.counts?.new) ? run.counts.new : null, note: run.runType === 'pending' ? 'a run with no search finds none' : null },
      { label: 'Sources read', value: run.runType === 'pending' ? null : sources.length, note: sources.length ? `${counted('ok')} complete, ${counted('partial') + counted('failed')} partly or not read, ${counted('skipped')} skipped` : null },
      { label: 'Ads sent to a paid step', value: Number.isFinite(run.paid?.ads) ? run.paid.ads : null },
      { label: 'Spent', value: Number.isFinite(run.paid?.spentUsd) ? `$${run.paid.spentUsd.toFixed(2)}` : null, note: run.paid?.limits ? `of $${run.paid.limits.usd} per run` : 'no run limit was set' },
      { label: 'Paid steps', value: paidSteps(run).length || null },
      { label: 'Duration', value: Number.isFinite(run.durationSeconds) ? formatDuration(run.durationSeconds) : null },
    ],
  }
}
