/**
 * The browser's OLD copy of the profile and the intelligence (the keys the browser was the master in), kept only for the one-time verified move to the server (TD-02).
 * Everything that touches those keys is here, so removing the legacy path is deleting this file and its callers (the second tag does).
 *
 * Until this browser's import is verified (the server read every document back), a load NEVER changes, deletes or hides the browser's copy. After it, the keys are a disposable
 * read cache: written only after the server took a write, and shown (read-only) when the server cannot be reached at page load.
 */
import { setCandidateCacheHooks } from './candidateClient.js'

export const LEGACY_PROFILE_KEY = 'job-dashboard-candidate-profile'
export const LEGACY_INTELLIGENCE_KEY = 'job-dashboard-candidate-intelligence'
export const LEGACY_STALE_KEY = 'job-dashboard-intelligence-stale'
export const LEGACY_SYNC_PENDING_KEY = 'job-dashboard-profile-sync-pending'
export const IMPORT_VERIFIED_KEY = 'job-dashboard-candidate-import-verified'

const get = (key) => { try { return globalThis.localStorage?.getItem(key) ?? null } catch { return null } }
const set = (key, value) => { try { globalThis.localStorage?.setItem(key, value) } catch { /* a cache that cannot be stored is not needed */ } }
const parse = (raw) => { try { const doc = raw ? JSON.parse(raw) : null; return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null } catch { return null } }

export const readLegacyProfile = () => parse(get(LEGACY_PROFILE_KEY))
export const readLegacyIntelligence = () => parse(get(LEGACY_INTELLIGENCE_KEY))
export const legacyIntelligenceStale = () => get(LEGACY_STALE_KEY) === '1'
export const candidateImportVerified = () => get(IMPORT_VERIFIED_KEY) != null
export const markCandidateImportVerified = () => set(IMPORT_VERIFIED_KEY, new Date().toISOString())
export const hasLegacyCopy = () => readLegacyProfile() !== null || readLegacyIntelligence() !== null

/** The pair this browser holds, as the server's import takes it. */
export const legacyPair = () => ({ profile: readLegacyProfile(), intelligence: readLegacyIntelligence(), intelligenceStale: legacyIntelligenceStale() })

// The cache: after the verified import only.
setCandidateCacheHooks({
  write: (domain, doc) => {
    if (!candidateImportVerified()) return
    const key = domain === 'profile' ? LEGACY_PROFILE_KEY : LEGACY_INTELLIGENCE_KEY
    try { if (doc === null) globalThis.localStorage?.removeItem(key); else set(key, JSON.stringify(doc)) } catch { /* disposable */ }
  },
  load: () => {
    if (!candidateImportVerified()) return null
    const profile = readLegacyProfile()
    return profile ? { profile, intelligence: readLegacyIntelligence() } : null
  },
})
