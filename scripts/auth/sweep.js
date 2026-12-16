/** Deletes sessions that can never be used again, once at start and then daily. A store that is not ready is skipped (the gate fails closed on its own). */
import { sweepSessions } from './store.js'

const DAY_MS = 24 * 60 * 60 * 1000

export function sweepOnce() {
  try { return sweepSessions() } catch { return 0 }
}

export function startSessionSweep() {
  sweepOnce()
  const timer = setInterval(sweepOnce, DAY_MS)
  timer.unref()
}
