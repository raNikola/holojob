import Card from '../ui/Card'
import StatCard from '../ui/StatCard'
import StatusBadge from '../ui/Badge'
import { useRunHistory } from '../../modules/activity/useRunHistory'
import { applicationFigures, inventoryFigures, latestRunFigures, qualityFigures } from '../../modules/jobs/analyticsView'
import { STATUS_LABELS } from '../../modules/activity/runView'

const show = (value) => (value === null || value === undefined ? '—' : typeof value === 'number' ? value.toLocaleString() : value)

function Grid({ rows }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      {rows.map((row) => <StatCard key={row.label} label={row.label} value={show(row.value)} subtext={row.note} />)}
    </div>
  )
}

/**
 * Analytics (owner brief 2026-12-09), four groups: Application performance, Job inventory, Job quality, and the latest run's discovery and processing cost.
 * Every list number is the shared definition (`listFigures.js`): the WHOLE Active list, with the count after the owner's filters as its own labelled number.
 */
export default function AnalyticsTab({ figures, stats, hasJobs }) {
  const history = useRunHistory()
  const quality = qualityFigures(figures)
  const latest = latestRunFigures(history.runs)
  return (
    <div className="space-y-6">
      <Card title="Application performance" description="Your applications, from the application tracker." className="!p-4">
        <Grid rows={applicationFigures(stats)} />
      </Card>

      {hasJobs ? (
        <>
          <Card title="Job inventory" description="The Active list: the ads the Jobs tab lists by default." className="!p-4">
            <Grid rows={inventoryFigures({ figures, stats })} />
          </Card>

          <Card title="Job quality" description="Every Active ad is in exactly one category. The thresholds are the ones set on the Jobs tab (the settings icon)." className="!p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              {quality.categories.map((category) => (
                <StatCard key={category.id} label={category.label} value={show(category.value)} subtext={category.filtered !== null ? `${category.filtered.toLocaleString()} after your filters` : null} />
              ))}
            </div>
            <p className="mt-3 text-sm text-stone-600 dark:text-stone-400">
              Recommended: <strong>{show(quality.recommended)}</strong>
              {quality.recommendedFiltered !== null && <> ({quality.recommendedFiltered.toLocaleString()} after your filters)</>}
              {' '}— not a category: the matched ads at or above the lower threshold, at most the target set in Settings.
            </p>
          </Card>
        </>
      ) : (
        <p className="text-sm text-stone-600 dark:text-stone-400">No job data yet. Run the pipeline or import jobs.</p>
      )}

      <Card title="Latest run" description="Discovery and processing cost of the latest run that searched or processed jobs, from its record." className="!p-4">
        {latest ? (
          <div className="space-y-3">
            <p className="flex flex-wrap items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
              {latest.title}
              <StatusBadge variant="derived">{STATUS_LABELS[latest.status] ?? latest.status}</StatusBadge>
            </p>
            <Grid rows={latest.rows} />
          </div>
        ) : (
          <p className="text-sm text-stone-600 dark:text-stone-400">{history.status === 'loading' ? 'Reading the run history…' : 'No run yet.'}</p>
        )}
      </Card>
    </div>
  )
}
