/**
 * The "applied" value of the Jobs status filter (docs/redesign/TRACKER_PLAN.md 2.3, decision 10):
 * a job is applied when the application store holds a non-voided application for it. Pure.
 */

import { isActive } from './foldApplication.js'

/** The filter value. It is not a job status, so `JOB_STATUSES` and `updateJobStatus` never see it. */
export const APPLIED_FILTER = 'applied'
export const LEGACY_APPLIED_STATUS = 'applied_manually'
/** The other two values that are not a stored status (owner brief 2026-12-14): "Just found" is the ledger flag `isNew` (first seen within NEW_WINDOW_DAYS), "Keep" is the Keep flag. */
export const JUST_FOUND_FILTER = 'justFound'
export const KEEP_FILTER = 'keep'

/** Ids of the jobs that have at least one non-voided application. */
export function appliedJobIds(store) {
  const ids = new Set()
  for (const app of Object.values(store?.applications ?? {})) {
    if (app.posting?.jobId && isActive(app)) ids.add(app.posting.jobId)
  }
  return ids
}

/** Ids of the jobs the store holds ANY application for, voided ones too: for these the store decides, and the browser's legacy `applied_manually` mark says nothing (owner decision 2026-12-16). */
export function jobIdsWithApplication(store) {
  const ids = new Set()
  for (const app of Object.values(store?.applications ?? {})) if (app.posting?.jobId) ids.add(app.posting.jobId)
  return ids
}

/** A key for the set of applied ads: it changes when an application is made, voided or restored, and not when one is edited. */
export const appliedKey = (store) => [...appliedJobIds(store)].sort().join('|')

/** True while some job is still `applied_manually` with no application in the store (not migrated yet). */
export function hasUnmigratedApplied(jobs, store) {
  const known = new Set(Object.values(store?.applications ?? {}).map((app) => app.posting?.jobId))
  return (jobs ?? []).some((job) => job.status === LEGACY_APPLIED_STATUS && !known.has(job.jobId))
}

/**
 * How the Status select and its chip word a value. Both applied values read "Applied". The legacy one is only offered while some job still carries it with no
 * application in the store; it then sits beside the tracker's own "Applied", so it says why it is a second entry. Other values keep their wording.
 */
export function statusFilterLabel(value, { legacyBesideTracker = false } = {}) {
  if (value === LEGACY_APPLIED_STATUS) return legacyBesideTracker ? 'Applied (not in tracker yet)' : 'Applied'
  if (value === APPLIED_FILTER) return 'Applied'
  if (value === JUST_FOUND_FILTER) return 'Just found'
  if (value === KEEP_FILTER) return 'Keep'
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value
}

/**
 * The values the Status select offers (owner brief 2026-12-14): Just found, Saved, Keep, Rejected; the default status `new` is not an option (it is no mark of the owner's).
 * The Active list holds no Applied ad (owner decision 2026-12-09), so with `active` the select offers neither Applied value: they find nothing there; History finds them,
 * with "applied" in place of the legacy one once it is not needed.
 */
export function statusFilterOptions(jobStatuses, jobs, store, { active = false } = {}) {
  const marks = [JUST_FOUND_FILTER, ...jobStatuses.filter((s) => s === 'saved'), KEEP_FILTER, ...jobStatuses.filter((s) => s === 'rejected')]
  if (active) return marks
  const keepLegacy = hasUnmigratedApplied(jobs, store)
  return [...marks, ...(keepLegacy ? [LEGACY_APPLIED_STATUS] : []), APPLIED_FILTER]
}
