/**
 * The keys the browser held the profile, the intelligence and AI Memory in before they moved to the server. They are removed once the server holds the documents, so a browser that
 * never reached the server is not wiped. The one-time import that copied them is gone: deploy the cleanup only after every browser was imported.
 */
import { getAiMemoryState } from '../ai/aiMemory.js'
import { getCandidateState } from './candidateClient.js'

const LEGACY_KEYS = [
  'job-dashboard-candidate-profile',
  'job-dashboard-candidate-intelligence',
  'job-dashboard-intelligence-stale',
  'job-dashboard-profile-sync-pending',
  'job-dashboard-candidate-import-verified',
]

const AI_MEMORY_KEYS = ['job-dashboard-ai-memory', 'job-dashboard-ai-memory-import-verified']

export function scrubLegacyCandidateKeys() {
  const state = getCandidateState()
  const memory = getAiMemoryState()
  const keys = [
    ...(state.enabled && state.reachable && state.profile.doc !== null ? LEGACY_KEYS : []),
    ...(memory.enabled && memory.reachable && memory.doc !== null ? AI_MEMORY_KEYS : []),
  ]
  let removed = 0
  for (const key of keys) {
    try { if (globalThis.localStorage?.getItem(key) != null) { globalThis.localStorage.removeItem(key); removed += 1 } } catch { /* nothing to remove */ }
  }
  return removed
}
