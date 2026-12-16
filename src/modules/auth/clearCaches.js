/**
 * What this browser forgets when a session ends or the owner signs out (docs/plans/auth.md 4.9): the disposable read caches of private data.
 * With the server as master (the profile switch is on) the profile and intelligence copies are caches and go too; with the browser still the master they stay,
 * because they are the only copy. The job list cache always goes. Interface state (open screen, theme) stays: it holds no content.
 */
import { candidateActive } from '../candidate/candidateClient.js'
import { JOBS_STORAGE_KEY } from '../jobs/jobStorage.js'

const PROFILE_KEY = 'job-dashboard-candidate-profile'
const INTELLIGENCE_KEY = 'job-dashboard-candidate-intelligence'

export function clearPrivateCaches() {
  try {
    localStorage.removeItem(JOBS_STORAGE_KEY)
    if (candidateActive()) {
      localStorage.removeItem(PROFILE_KEY)
      localStorage.removeItem(INTELLIGENCE_KEY)
    }
  } catch { /* storage not available: nothing to clear */ }
}
