/**
 * What this browser forgets when a session ends or the owner signs out (docs/plans/auth.md 4.9): the disposable read caches of private data.
 * The browser keeps no profile, intelligence or AI Memory. The job list cache always goes. Interface state (open screen, theme) stays: it holds no content.
 */
import { JOBS_STORAGE_KEY } from '../jobs/jobStorage.js'

export function clearPrivateCaches() {
  try {
    localStorage.removeItem(JOBS_STORAGE_KEY)
  } catch { /* storage not available: nothing to clear */ }
}
