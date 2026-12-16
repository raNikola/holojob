import { useEffect } from 'react'
import { getApplicationsState, refreshApplications } from '../modules/applications/applicationsClient'
import { POLL_MS, refreshDecision } from '../modules/applications/refreshPolicy'
import { dirtyDraftLabels } from '../modules/jobs/draftGuard'
import { rereadJobs } from '../modules/jobs/jobsStore'
import { refreshChangedDomains } from '../modules/jobs/domainRevisions'
import { refreshJobState } from '../modules/jobs/jobStateClient'
import { refreshOwnerData } from '../modules/jobs/ownerDataClient'
import { candidateNeedsRead, hydrateCandidate } from '../modules/candidate/candidateClient'

/**
 * Keeps one tab in step with another: when the tab becomes visible or focused, and every 60 s while visible, the
 * server's per-domain revisions are looked at and only a domain that moved is fetched again (statuses, applications, the owner's data). A draft that would be replaced blocks it.
 */
export function useBackgroundRefresh() {
  useEffect(() => {
    let last = Date.now()
    const run = (trigger) => {
      const decision = refreshDecision({
        trigger,
        visible: document.visibilityState === 'visible',
        status: getApplicationsState().status,
        dirtyLabels: dirtyDraftLabels(),
        sinceLastMs: Date.now() - last,
      })
      if (decision !== 'refresh') return
      last = Date.now()
      rereadJobs() // the stored cache, read from this browser's own storage: nothing is fetched
      void refreshChangedDomains({
        applications: refreshApplications,
        state: refreshJobState,
        owner: () => refreshOwnerData(),
        profile: () => (candidateNeedsRead() ? hydrateCandidate({ domains: ['profile'] }) : undefined),
        intelligence: () => (candidateNeedsRead() ? hydrateCandidate({ domains: ['intelligence'] }) : undefined),
      })
    }
    const onVisibility = () => run('visible')
    const onFocus = () => run('focus')
    const timer = setInterval(() => run('poll'), POLL_MS)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
    }
  }, [])
}
