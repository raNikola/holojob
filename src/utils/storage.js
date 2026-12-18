import { validateProfileForIntelligence } from '../modules/intelligence/intelligenceValidators.js'
import { loadIntelligence } from '../modules/intelligence/intelligenceExport.js'
import { normalizeLanguages } from './languages.js'
import { normalizeAllowedLocations, normalizeRelocation, normalizeWorkAuthorization } from './workAuthorization.js'
import { normalizeSalaryTargets } from './salary.js'
import { joinAnswerList, repairCommaAnswer } from './answerList.js'
import { ensureCvLibrary } from './cvLibrary.js'
import { normalizeRoleFamily } from './roleFamily.js'
import { candidateActive, getProfileDoc, writeProfileDoc } from '../modules/candidate/candidateClient.js'

export const STORAGE_KEY = 'job-dashboard-candidate-profile'

export const QUESTIONNAIRE_VERSION = '17'

export function getDefaultProfile() {
  const now = new Date().toISOString()
  return {
    basicProfile: {
      fullName: '', email: '', phone: '', location: '', currentRole: '',
      experienceYears: '', targetRoles: [], preferredLocations: [],
      remotePreference: '', salaryExpectation: '',
      minSalaryEur: null, desiredSalaryMinEur: null, desiredSalaryMaxEur: null,
      languages: [],
      workAuthorization: { holds: [], openToSponsorship: false, b2bAvailable: false },
      allowedLocations: [],
      relocation: 'none',
      roleFamily: '',
    },
    resume: {
      fileName: '', uploadedAt: '', rawText: '',
      parsedData: { skills: [], projects: [], education: [], workExperience: [], certifications: [], links: [] },
    },
    repositories: { githubLinks: [], localRepoPaths: [] },
    questionnaire: { answers: [] },
    meta: {
      createdAt: now,
      updatedAt: now,
      profileVersion: '1.0',
      questionnaireVersion: QUESTIONNAIRE_VERSION,
      lastStep: 0,
      onboardingComplete: false,
    },
    _confidence: {},
    _editedFields: {},
  }
}

const LEGACY_QUESTION_ID_MAP = {
  2: 1, 6: 2, 7: 3, 8: 4, 9: 5, 10: 6, 11: 7, 12: 8,
  13: 9, 14: 10, 15: 11, 16: 12, 17: 13, 18: 14, 19: 15, 20: 16, 21: 17,
}

const LEGACY_QUESTION_IDS = new Set(Object.keys(LEGACY_QUESTION_ID_MAP).map(Number))

function isLegacyQuestionnaireProfile(profile) {
  if (profile.meta?.questionnaireVersion === QUESTIONNAIRE_VERSION) return false

  const answers = profile.questionnaire?.answers
  if (!answers?.length) return false

  const version = profile.meta?.questionnaireVersion
  if (version && version !== '21') return false

  const hasIdAbove17 = answers.some((a) => a.id > 17)
  const hasQ1 = answers.some((a) => a.id === 1)
  const hasLegacyIds = answers.some((a) => LEGACY_QUESTION_IDS.has(a.id))

  if (hasIdAbove17) return true
  if (!hasQ1 && hasLegacyIds) return true

  return false
}

function migrateQuestionnaireAnswers(profile) {
  const answers = profile.questionnaire?.answers
  if (!answers?.length) return profile
  if (!isLegacyQuestionnaireProfile(profile)) return profile

  const migrated = answers.map((a) => ({
    ...a,
    id: LEGACY_QUESTION_ID_MAP[a.id] ?? a.id,
  }))

  const byId = new Map()
  for (const a of migrated) {
    if (!byId.has(a.id) || a.answer?.length > (byId.get(a.id).answer?.length || 0)) {
      byId.set(a.id, a)
    }
  }

  return {
    ...profile,
    questionnaire: { answers: [...byId.values()].sort((a, b) => a.id - b.id) },
    meta: { ...profile.meta, questionnaireVersion: QUESTIONNAIRE_VERSION },
  }
}

function migrateOnboardingComplete(profile) {
  if (profile.meta?.onboardingComplete) return profile
  const validation = validateProfileForIntelligence(profile)
  const hasIntelligence = Boolean(loadIntelligence())
  if (validation.valid && hasIntelligence) {
    return {
      ...profile,
      meta: {
        ...profile.meta,
        onboardingComplete: true,
        completedAt: profile.meta?.completedAt || profile.meta?.updatedAt || new Date().toISOString(),
      },
    }
  }
  return profile
}

// The projects answer (question 4) was once stored comma-joined, which cut each
// project sentence at its commas and let repeated clicks pile up copies. Rewrite
// it once as one entry per line, sentences whole and repeats dropped.
export const PROJECTS_QUESTION_ID = 4
export function repairProjectsAnswer(profile) {
  const answers = profile.questionnaire?.answers
  const entry = answers?.find((a) => a.id === PROJECTS_QUESTION_ID)
  if (!entry?.answer || entry.answer.includes('\n')) return profile
  const repaired = joinAnswerList(repairCommaAnswer(entry.answer, profile.resume?.parsedData?.projects || []))
  if (repaired === entry.answer) return profile
  return {
    ...profile,
    questionnaire: { ...profile.questionnaire, answers: answers.map((a) => (a === entry ? { ...a, answer: repaired } : a)) },
  }
}

/**
 * A stored profile as the app reads it: defaults filled in, older shapes repaired, the CV library ensured. PURE: it writes nothing (the server holds the profile; a repair becomes
 * part of the next save).
 */
export function normalizeProfile(stored) {
  const defaults = getDefaultProfile()
  // The spread above replaces basicProfile wholesale, so a profile saved
  // before a field existed would lack it. Fill those in, and read a missing
  // or malformed languages value as an empty list.
  const parsed = {
    ...defaults,
    ...stored,
    basicProfile: {
      ...defaults.basicProfile,
      ...stored.basicProfile,
      languages: normalizeLanguages(stored.basicProfile?.languages),
      workAuthorization: normalizeWorkAuthorization(stored.basicProfile?.workAuthorization),
      allowedLocations: normalizeAllowedLocations(stored.basicProfile?.allowedLocations),
      relocation: normalizeRelocation(stored.basicProfile?.relocation),
      roleFamily: normalizeRoleFamily(stored.basicProfile?.roleFamily),
      ...normalizeSalaryTargets(stored.basicProfile),
    },
  }
  const migrated = repairProjectsAnswer(migrateQuestionnaireAnswers(parsed))
  return ensureCvLibrary(migrateOnboardingComplete(migrated))
}

const normalized = new WeakMap() // server document -> its normalized profile (the same object until the document changes)

export function loadProfile() {
  if (candidateActive()) {
    const doc = getProfileDoc()
    if (!doc) return getDefaultProfile()
    if (!normalized.has(doc)) normalized.set(doc, normalizeProfile(doc))
    return normalized.get(doc)
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return getDefaultProfile()
    const stored = JSON.parse(raw)
    const withCompletion = normalizeProfile(stored)
    if ((withCompletion.meta?.onboardingComplete && !stored.meta?.onboardingComplete) || !Array.isArray(stored.cvLibrary)) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(withCompletion)) // the legacy browser master repairs itself in place; the server path never writes while reading
    }
    return withCompletion
  } catch { return getDefaultProfile() }
}

export function saveProfile(profile) {
  const updated = {
    ...profile,
    meta: {
      ...profile.meta,
      updatedAt: new Date().toISOString(),
      questionnaireVersion: QUESTIONNAIRE_VERSION,
    },
  }
  if (candidateActive()) { // the server is the master: memory now, the server after a short pause (a failed write is a notice with Retry)
    void writeProfileDoc(updated)
    return updated
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(updated))
  return updated
}

/** Write a profile back exactly as it was (saveProfile would stamp a new updatedAt). */
export function restoreProfile(snapshot) {
  if (candidateActive()) {
    void writeProfileDoc(snapshot)
    return snapshot
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  return snapshot
}

/** Legacy browser master only: with the server master there is nothing here to clear (the server's reset route clears it, and the page then reads the server again). */
export function clearProfile() {
  if (!candidateActive()) localStorage.removeItem(STORAGE_KEY)
}
