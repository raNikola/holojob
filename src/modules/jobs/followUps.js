import { TERMINAL_STAGES, normalizeApplicationTracking } from './applicationTracking.js'

import { todayLocal } from '../applications/localDay.js'

/**
 * Whether a job has a follow-up due. A tracking object derived from the application store carries `followUpDue` (the derived next
 * action, `nudges.js`), the one count every screen reads. Only an old-format record that was never migrated (no store application)
 * still falls back to its own follow-up date, counted on the same local day.
 */
export function isFollowUpDue(tracking) {
  if (typeof tracking?.followUpDue === 'boolean') return tracking.followUpDue
  const t = normalizeApplicationTracking({ applicationTracking: tracking })
  if (!t.followUpDate) return false
  if (t.interviewStage && TERMINAL_STAGES.has(t.interviewStage)) return false
  return t.followUpDate <= todayLocal()
}

export function countDueFollowUps(jobs) {
  return (jobs || []).filter((j) => isFollowUpDue(j.applicationTracking)).length
}

export function getJobsWithDueFollowUps(jobs) {
  return (jobs || []).filter((j) => isFollowUpDue(j.applicationTracking))
}
