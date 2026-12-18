// The real effects of an import apply (see importApply.js): browser storage, the profile mirror and the backup route.

import { backupProfileForImport, saveProfileToDataDir } from '../jobs/profileSync.js'
import { loadProfile, saveProfile } from '../../utils/storage.js'
import { uploadCvFile, deleteCvFile } from '../cvs/cvApi.js'
import { intelligenceIsStale, markIntelligenceStaleOnNextWrite } from '../candidate/candidateClient.js'

// The "behind copy" and "profile changed" flags are the server's (the document revisions and the intelligence's `stale`): nothing is kept in this browser.
export const isSyncPending = () => false
export const isIntelligenceStale = () => intelligenceIsStale()
export const clearIntelligenceStale = () => {} // cleared by the intelligence write built for the new profile

// The pre-import copy for Undo is held in memory only: browser storage may hold UI state and nothing more
// (src/modules/browserStorage/allowlist.js), and a second copy of the profile is not that. Undo therefore lasts until the page is
// reloaded; the durable copy is the backup the server made before the write (data/backups/profile-import-*).
let memorySnapshot = null
export const snapshotStore = {
  saveBefore(profile) {
    memorySnapshot = { before: JSON.parse(JSON.stringify(profile)), after: null }
  },
  saveAfter(profile) {
    if (memorySnapshot) memorySnapshot = { ...memorySnapshot, after: JSON.parse(JSON.stringify(profile)) }
  },
  load() {
    return memorySnapshot?.before && memorySnapshot?.after ? memorySnapshot : null
  },
  clear() { memorySnapshot = null },
}

/**
 * @param {{ commitToScreen?: (profile: object) => void }} [screen] tells the React state what was stored
 */
export function realImportDeps({ commitToScreen } = {}) {
  return {
    backup: backupProfileForImport,
    snapshot: snapshotStore,
    upload: uploadCvFile,
    discardUpload: (id) => deleteCvFile(id),
    // saveProfile stamps updatedAt and throws when the browser store is full; nothing is changed then.
    commit: (profile) => {
      const saved = saveProfile(profile)
      commitToScreen?.(saved)
      return saved
    },
    syncMirror: async (profile) => (await saveProfileToDataDir(profile)).ok === true,
    setSyncPending: () => {},
    markIntelligenceStale: () => markIntelligenceStaleOnNextWrite(),
  }
}

export const currentProfile = () => loadProfile()
