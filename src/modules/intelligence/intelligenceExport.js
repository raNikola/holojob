import { saveIntelligenceToDataDir } from '../jobs/intelligenceSync.js'
import { generateCandidateIntelligence } from './candidateIntelligenceEngine.js'
import { clearCandidateMemory, getIntelligenceDoc, writeIntelligenceDoc } from '../candidate/candidateClient.js'

/** @typedef {import('../../types/holojob.d.ts').CandidateIntelligence} CandidateIntelligence */

/**
 * @param {CandidateIntelligence} intelligence
 * @param {{ builtFor?: 'current' | 'keep' }} [options] 'current' (the default): regenerated from the profile as it is now. 'keep': a weights-only edit, still built for the profile it was.
 */
export function saveIntelligence(intelligence, options = {}) {
  void writeIntelligenceDoc(intelligence, options) // the server is the master (see candidateClient.js)
  return intelligence
}

/** @returns {CandidateIntelligence|null} */
export function loadIntelligence() {
  return getIntelligenceDoc()
}

/**
 * Generate intelligence from the profile, keeping the scoring weights saved on
 * the intelligence already in the browser. Every Regenerate action goes through
 * here, so a regeneration never discards weights set in Settings.
 *
 * @param {import('../../types/holojob.d.ts').Profile} profile
 * @param {object} [options] passed to generateCandidateIntelligence
 */
export function regenerateIntelligence(profile, options = {}) {
  return generateCandidateIntelligence(profile, { ...options, previousIntelligence: loadIntelligence() })
}

/** Empties this page's copy when the server is not the master (the demo); the server's reset route clears the server's. */
export function clearIntelligence() {
  clearCandidateMemory()
}

export function buildIntelligenceExport(intelligence) {
  return JSON.parse(JSON.stringify(intelligence))
}

export async function downloadCandidateIntelligence(intelligence) {
  const blob = new Blob([JSON.stringify(buildIntelligenceExport(intelligence), null, 2)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'candidate-intelligence.json'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
  return saveIntelligenceToDataDir(intelligence)
}
