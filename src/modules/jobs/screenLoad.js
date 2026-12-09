import { isClosedAd } from './jobHistory'
import { fitBandCounts } from './fitTier'
import { fetchListCounts } from './jobListClient'
import { adoptRows, applyWorkedRows, fetchWorkedRows, refreshWorkedRows } from './workedRows'
import { ensureApiAvailable } from '../../utils/apiAvailability'
import { listNotices } from './jobListView'
import { probePipelineApi } from './pipelineRunner'
import { importJobsFromFile, loadJobs } from './jobStorage'
import { loadLatestScoredJobs } from './pipelineRunner'

/**
 * The notices above the server's list. A refusal is shown with its own words (a request that is too large says how many ads and what to do), a list that changed
 * says so, and the rest are the local list's notices on the server's counts.
 */
export function serverNotices({ list, mode, unlisted, hasServerOnly }) {
  const notices = []
  if (list.error?.tooLarge) {
    notices.push({ kind: 'error', text: list.error.message }) // its own words: how many ads, what was not done, what to do
  } else if (list.error) {
    // The same words as the route's list has: what failed, and that what is saved in this browser is shown and nothing was changed.
    notices.push(...listNotices({ mode, status: 'error', error: list.error.message, meta: null, rows: list.rows.length ? list.rows : null, copies: null, hasServerOnly, unlisted }))
  }
  if (list.notice) notices.push({ kind: 'info', text: list.notice })
  if (!list.error) {
    const loaded = list.status === 'ready' ? list.rows : null
    notices.push(...listNotices({ mode, status: 'ready', error: null, meta: list.meta, rows: loaded, copies: list.counts?.copies, hasServerOnly, unlisted }))
  }
  return notices
}

// What the screen does after a scoring run, and when it loads. With the server's list the whole scored list is NOT loaded into the browser: the rows the browser
// holds are brought up to date from the server (`workedRows.js`), `adopt` are rows the owner has just made theirs (tailored documents, a job imported by its
// address), and the numbers for the toast come from the server. Without it (demo data, no API) the scored file is imported, as ever.
export async function importLatestRun({ serverList, setState, adopt = [] }) {
  if (!serverList) {
    const jobs = await loadLatestScoredJobs()
    setState((prev) => importJobsFromFile(jobs, prev))
    const counts = fitBandCounts(jobs.jobs, null, (j) => !isClosedAd(j))
    return { total: jobs.jobs?.length || 0, scored: counts.scored }
  }
  const stored = loadJobs().jobs
  const ids = [...new Set([...stored.map((job) => job.jobId), ...adopt.map((row) => row.jobId)])]
  const got = ids.length ? await fetchWorkedRows(ids) : { ok: true, answer: { rows: [], missing: [] } }
  if (!got.ok) throw new Error(got.error)
  setState((prev) => applyWorkedRows({ ...prev, jobs: adoptRows(prev.jobs, adopt) }, got.answer))
  const counts = await fetchListCounts({ stored: adoptRows(stored, adopt) })
  if (!counts.ok) throw new Error(counts.message)
  return { total: counts.counts.stats.total, scored: counts.counts.stats.fitScored ?? 0 }
}

/** On load with the server's list: the rows the browser holds are brought up to date from the server. Nothing else is loaded. */
export async function refreshStoredRowsOnLoad(existing) {
  if (!(await ensureApiAvailable())) return { state: existing, source: 'local' }
  const probe = await probePipelineApi()
  if (!probe.available) return { state: existing, source: 'local' }
  const refreshed = await refreshWorkedRows(existing)
  return refreshed.error || !refreshed.changed ? { state: existing, source: 'local' } : { state: refreshed.state, source: 'refreshed' }
}

/** The rows of a scoring run's file that carry the owner's tailored documents: those ads are the owner's work now. */
export const tailoredRows = (payload) => (payload?.jobs ?? []).filter((job) => Object.keys(job?.tailoredAssets ?? {}).length > 0)
