/**
 * What this browser forgets when a session ends or the owner signs out (docs/plans/auth.md 4.9): the disposable read caches of private data.
 * A copy of the profile, the intelligence or AI Memory is a cache only when the server is the master AND this browser's import was verified; otherwise it can hold edits the
 * server never saw and stays. The job list cache always goes. Interface state (open screen, theme) stays: it holds no content.
 */
import { aiMemoryImportVerified, getAiMemoryState, MEMORY_KEY } from '../ai/aiMemory.js'
import { candidateActive } from '../candidate/candidateClient.js'
import { candidateImportVerified } from '../candidate/legacyBrowserCopy.js'
import { JOBS_STORAGE_KEY } from '../jobs/jobStorage.js'

const PROFILE_KEY = 'job-dashboard-candidate-profile'
const INTELLIGENCE_KEY = 'job-dashboard-candidate-intelligence'

export function clearPrivateCaches() {
  try {
    localStorage.removeItem(JOBS_STORAGE_KEY)
    if (candidateActive() && candidateImportVerified()) {
      localStorage.removeItem(PROFILE_KEY)
      localStorage.removeItem(INTELLIGENCE_KEY)
    }
    if (getAiMemoryState().enabled && aiMemoryImportVerified()) localStorage.removeItem(MEMORY_KEY)
  } catch { /* storage not available: nothing to clear */ }
}
