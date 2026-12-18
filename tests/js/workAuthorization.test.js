import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  normalizeAllowedLocations,
  normalizeRelocation,
  normalizeWorkAuthorization,
} from '../../src/utils/workAuthorization.js'
import { generateCandidateIntelligence } from '../../src/modules/intelligence/candidateIntelligenceEngine.js'
import { getDefaultProfile, loadProfile } from '../../src/utils/storage.js'
import geography from '../../src/data/geography.json'
import sampleProfile from '../../fixtures/candidate-profile.sample.json'
import { holdCandidateDocs } from '../../src/modules/candidate/candidateClient.js'

describe('normalizers', () => {
  it('keep entered work rights and drop empty rows', () => {
    expect(
      normalizeWorkAuthorization({
        holds: [{ jurisdiction: 'pl', basis: 'citizen' }, { jurisdiction: '', basis: 'other' }, { jurisdiction: 'EU', basis: 'nope' }],
        openToSponsorship: true,
      }),
    ).toEqual({ holds: [{ jurisdiction: 'PL', basis: 'citizen' }, { jurisdiction: 'EU', basis: '' }], openToSponsorship: true, b2bAvailable: false })
  })

  it('keep the contractor (B2B) flag only when it is exactly true', () => {
    expect(normalizeWorkAuthorization({ holds: [], b2bAvailable: true }).b2bAvailable).toBe(true)
    for (const bad of ['true', 1, null, undefined]) expect(normalizeWorkAuthorization({ holds: [], b2bAvailable: bad }).b2bAvailable).toBe(false)
  })

  it('read anything missing or malformed as nothing set, never a default place', () => {
    for (const bad of [undefined, null, 'PL', { holds: 'PL' }]) {
      expect(normalizeWorkAuthorization(bad)).toEqual({ holds: [], openToSponsorship: false, b2bAvailable: false })
    }
    expect(normalizeAllowedLocations(undefined)).toEqual([])
    expect(normalizeAllowedLocations(['europe', 'REMOTE', 'europe', 3])).toEqual(['EUROPE', 'REMOTE'])
    expect(normalizeRelocation('sideways')).toBe('none')
    expect(normalizeRelocation('abroad')).toBe('abroad')
  })
})

describe('geography table', () => {
  it('has unique codes and every country region is a declared region', () => {
    const codes = geography.countries.map((c) => c.code)
    expect(new Set(codes).size).toBe(codes.length)
    for (const country of geography.countries) {
      for (const region of country.regions) expect(Object.keys(geography.regions)).toContain(region)
    }
  })
})

describe('generateCandidateIntelligence', () => {
  it('copies the candidate\'s own values into jobFitPreferences', () => {
    const profile = {
      ...sampleProfile,
      basicProfile: {
        ...sampleProfile.basicProfile,
        workAuthorization: { holds: [{ jurisdiction: 'PL', basis: 'citizen' }], openToSponsorship: true },
        allowedLocations: [],
        relocation: 'abroad',
      },
    }
    const prefs = generateCandidateIntelligence(profile).jobFitPreferences
    expect(prefs.workAuthorization).toEqual({ holds: [{ jurisdiction: 'PL', basis: 'citizen' }], openToSponsorship: true, b2bAvailable: false })
    expect(prefs.allowedLocations).toEqual([])
    expect(prefs.relocation).toBe('abroad')
  })

  it('a b2bAvailable change reaches jobFitPreferences only when the intelligence is regenerated (the scorer reads the intelligence, never the profile)', () => {
    const withFlag = (b2bAvailable) => ({ ...sampleProfile, basicProfile: { ...sampleProfile.basicProfile, workAuthorization: { holds: [{ jurisdiction: 'PL', basis: 'citizen' }], openToSponsorship: false, b2bAvailable } } })
    const before = generateCandidateIntelligence(withFlag(false))
    expect(before.jobFitPreferences.workAuthorization.b2bAvailable).toBe(false)
    expect(generateCandidateIntelligence(withFlag(true)).jobFitPreferences.workAuthorization.b2bAvailable).toBe(true)
    expect(before.jobFitPreferences.workAuthorization.b2bAvailable).toBe(false) // the stored intelligence stays as it was until it is regenerated
  })

  it('gives empty values, not assumptions, for a profile without them', () => {
    const prefs = generateCandidateIntelligence(sampleProfile).jobFitPreferences
    expect(prefs.workAuthorization).toEqual({ holds: [], openToSponsorship: false, b2bAvailable: false })
    expect(prefs.allowedLocations).toEqual([])
    expect(prefs.relocation).toBe('none')
  })
})

describe('loadProfile', () => {
  const real = globalThis.localStorage
  beforeEach(() => {
    holdCandidateDocs()
    const store = new Map()
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    }
  })
  afterEach(() => { globalThis.localStorage = real })

  it('defaults to nothing set', () => {
    const bp = getDefaultProfile().basicProfile
    expect(bp.workAuthorization).toEqual({ holds: [], openToSponsorship: false, b2bAvailable: false })
    expect(bp.allowedLocations).toEqual([])
    expect(bp.relocation).toBe('none')
  })

  it('reads a profile saved before these fields existed as nothing set', () => {
    const { workAuthorization, allowedLocations, relocation, ...old } = getDefaultProfile().basicProfile
    holdCandidateDocs({ ...getDefaultProfile(), basicProfile: { ...old, fullName: 'Jo' } })
    const bp = loadProfile().basicProfile
    expect(bp.workAuthorization).toEqual({ holds: [], openToSponsorship: false, b2bAvailable: false })
    expect(bp.allowedLocations).toEqual([])
    expect(bp.relocation).toBe('none')
    expect(bp.fullName).toBe('Jo')
    expect([workAuthorization, allowedLocations, relocation]).toBeTruthy()
  })
})
