/**
 * The keys the browser held the profile and the intelligence in before they moved to the server (TD-02). They are removed once the server holds the documents, so a browser that
 * never reached the server is not wiped. The one-time import that copied them is gone: deploy the cleanup only after every browser was imported.
 */
import { getCandidateState } from './candidateClient.js'

const LEGACY_KEYS = [
  'job-dashboard-candidate-profile',
  'job-dashboard-candidate-intelligence',
  'job-dashboard-intelligence-stale',
  'job-dashboard-profile-sync-pending',
  'job-dashboard-candidate-import-verified',
]

export function scrubLegacyCandidateKeys() {
  const state = getCandidateState()
  if (!state.enabled || !state.reachable || state.profile.doc === null) return 0
  let removed = 0
  for (const key of LEGACY_KEYS) {
    try { if (globalThis.localStorage?.getItem(key) != null) { globalThis.localStorage.removeItem(key); removed += 1 } } catch { /* nothing to remove */ }
  }
  return removed
}
