// What the Pipeline tab shows, worked out from data the app already has (owner brief 2026-12-09). Nothing is decided here: the sources are the discovery
// config's (`GET /api/sources`), the limits are Settings', the counts are `listFigures.js`, the last run is the run record's.
import { sourceLabel } from '../sources/sourceLabel.js'
import { waitingFigures } from '../activity/runView.js'

/** The run types that read the list's work (Activity names them): a record of Recalculate scores says nothing about the paid steps or the reading target. */
const PAID_RUN_TYPES = ['full', 'pending']

/**
 * The sources a Run full pipeline searches, from the answer of `GET /api/sources` (`boards`): the standard run's sources, and any opt-in source the owner has switched
 * on (it joins the standard run). `off` is a source Settings has switched off: it is shown, unticked and not changeable here (Settings > Sources owns that switch).
 */
export function runSources(boards) {
  return (boards ?? [])
    .filter((row) => row.inStandardRun || (row.optIn && row.active))
    .map((row) => ({ name: row.name, label: sourceLabel(row.name), off: !row.active }))
}

/**
 * The names to leave out of ONE run: the sources the owner unticked here. A source Settings has already switched off is not named (the run skips it by itself and
 * records it as skipped). The server records each as skipped, and a skipped source closes and drops nothing.
 */
export function excludedFor(sources, unticked) {
  return sources.filter((source) => !source.off && unticked.has(source.name)).map((source) => source.name)
}

/** The run limits as Settings holds them; a field that is not a number is null ("not set": the paid steps then run no call). */
export function limitsOf(settings) {
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null)
  return { usd: number(settings?.runLimitUsd), ads: number(settings?.runLimitAds), target: number(settings?.matchTarget) }
}

/** The latest finished run that did paid work (a full run or Process pending jobs), or null. A run still going is not "the last run". */
export const lastPaidRun = (runs) => (runs ?? []).find((run) => PAID_RUN_TYPES.includes(run.runType) && run.status !== 'running') ?? null

/** The reading target of a run, "x of 200": how many ads were in the list at the end of the walk, and the target. Null when the run did not walk. */
export function readingTarget(run) {
  const steps = Object.values(run?.paid?.groups?.rank ?? {})
  const reading = run?.paid?.groups?.rank?.reading ?? steps.find((step) => Number.isFinite(step?.target))
  return Number.isFinite(reading?.target) ? { inList: Number.isFinite(reading.inList) ? reading.inList : 0, target: reading.target } : null
}

/**
 * The strip at the top: when the last run was, the whole Active count, the ads not matched yet, the ads waiting behind a limit, and the target of the last run.
 * The counts are `figures.active` (one definition); "waiting" is the last run's own record. Every part is null when it is not known.
 */
export function stripOf({ figures, run }) {
  return {
    lastRunAt: run?.finishedAt ?? run?.startedAt ?? null,
    lastRunType: run?.runType ?? null,
    total: figures?.active?.total ?? null,
    notMatched: figures?.active?.notMatched ?? null,
    waiting: run ? waitingFigures(run).queue : null,
    target: readingTarget(run),
  }
}

/** The tile of Pipeline health: whether a stage is ready, and a count. Stale tiles are gone: no Documents (generation is per ad in Job Details), no running state of the old chain. */
export function healthTiles(health) {
  return [
    { id: 'profile', label: 'Profile', ready: Boolean(health?.profile?.exists), count: null },
    { id: 'intelligence', label: 'Candidate intelligence', ready: Boolean(health?.intelligence?.exists), count: null },
    { id: 'list', label: 'Job list', ready: Boolean(health?.discovery?.jobCount), count: health?.discovery?.jobCount ? `${health.discovery.jobCount.toLocaleString()} ads` : null },
    { id: 'scoring', label: 'Scored list', ready: Boolean(health?.scoring?.jobCount), count: health?.scoring?.jobCount ? `${health.scoring.jobCount.toLocaleString()} scored` : null },
  ]
}
