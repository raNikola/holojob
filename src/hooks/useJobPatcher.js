import { useCallback } from 'react'
import { useToast } from '../context/ToastContext'
import { patchJob, patchJobFromCopy } from '../modules/jobs/jobsStore'
import { clearPending, writeJobState } from '../modules/jobs/jobStateClient'

/**
 * The `onJobUpdated` / `onStatusChange` pair for the components in Job Details. `job` is the copy they render and
 * spread into what they pass back, so only the fields they changed are written, on top of the latest stored record.
 * A status goes to the server first (owner decision 2026-12-16: the server is the only place a write goes); the stored row, a read cache, takes it after the
 * server did. A write the server did not take is said so, in a notice that stays, and changes nothing.
 */
export function useJobPatcher(job) {
  const jobId = job?.jobId
  const { toast } = useToast()
  const onJobUpdated = useCallback((next) => {
    if (jobId) patchJobFromCopy(jobId, job, next)
  }, [jobId, job])
  const onStatusChange = useCallback(async (id, status) => {
    const target = job // the drawer and the page change the ad they show
    if (!target || target.jobId !== id) return
    try {
      await writeJobState(target, { status }, { optimistic: true })
    } catch (e) {
      toast({ kind: 'failed', title: 'The status was not saved', item: target.title || id, detail: e.message, key: `status-${id}` })
      return
    }
    patchJob(id, { status })
    clearPending(target)
  }, [job, toast])
  return { onJobUpdated, onStatusChange }
}
