/**
 * What this browser forgets when a session ends or the owner signs out (docs/plans/auth.md 4.9): the disposable read caches of private data.
 * A copy of AI Memory is a cache only when the server is the master AND this browser's import was verified; otherwise it can hold items the
 * server never saw and stays. The browser keeps no profile or intelligence. The job list cache always goes. Interface state (open screen, theme) stays: it holds no content.
 */
import { aiMemoryImportVerified, getAiMemoryState, MEMORY_KEY } from '../ai/aiMemory.js'
import { JOBS_STORAGE_KEY } from '../jobs/jobStorage.js'

export function clearPrivateCaches() {
  try {
    localStorage.removeItem(JOBS_STORAGE_KEY)
    if (getAiMemoryState().enabled && aiMemoryImportVerified()) localStorage.removeItem(MEMORY_KEY)
  } catch { /* storage not available: nothing to clear */ }
}
