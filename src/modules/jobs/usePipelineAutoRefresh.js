import { useEffect, useRef } from 'react'
import { fetchPipelineHealth, loadLatestScoredJobs } from './pipelineRunner'
import { importJobsFromFile } from './jobStorage'
import { derivePipelineStateFromHealth, updatePipelineState } from './pipelineState'
import { isApiAvailable } from '../../utils/apiAvailability.js'

// `refreshRows`: with the server's list the browser holds only the ads the owner worked on, so a new scoring brings those rows up to date (and the list is read
// again) instead of loading the whole scored file. Without it the file is imported, as ever.
export function usePipelineAutoRefresh({ enabled, state, onImport, refreshRows = null }) {
  const lastScoredAt = useRef(null)
  // The poll reads the latest state and handlers from here, so the effect below depends on `enabled` alone. It used to depend on `state` and `refreshRows`: every
  // change to the list state (a filter, a status, a note) restarted it and made one more /api/pipeline/health call at once (measured 2026-12-16: 3 extra calls per filter change).
  const latest = useRef({ state, onImport, refreshRows })
  useEffect(() => { latest.current = { state, onImport, refreshRows } })

  useEffect(() => {
    if (!enabled || !isApiAvailable()) return undefined

    const poll = async () => {
      try {
        const health = await fetchPipelineHealth()
        const scoredAt = health?.scoring?.generatedAt
        if (scoredAt && scoredAt !== lastScoredAt.current) {
          lastScoredAt.current = scoredAt
          const { state: current, onImport: importRows, refreshRows: refresh } = latest.current
          if (refresh) {
            await refresh(health)
            return
          }
          const payload = await loadLatestScoredJobs()
          const next = importJobsFromFile(payload, current)
          importRows({ ...next, meta: payload.meta || next.meta })
          updatePipelineState(derivePipelineStateFromHealth(health, next.jobs))
        }
      } catch {
        // ignore polling errors
      }
    }

    poll()
    const id = setInterval(poll, 30000)
    return () => clearInterval(id)
  }, [enabled])
}
