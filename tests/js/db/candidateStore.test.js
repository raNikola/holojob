// TD-02: the profile and the intelligence on the server. Revisions per domain, the overwrite guard (two browsers with different versions never overwrite each other silently),
// the profile + intelligence unit, the derived JSON projection, the one-time pair import (preview writes nothing, a conflict needs a choice, the server's stays by default) and the reset.
// Temp folders only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyCandidateImport, candidateStamps, CandidateError, healProjections, loadCandidate, previewCandidateImport, projectionPath, readDoc, resetCandidate, writeIntelligence, writeProfile } from '../../../scripts/candidate-store.js'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

let tick = 0
const now = () => new Date(Date.UTC(2026, 11, 16, 10, 0, tick++))
function makeRoot({ enabled = true } = {}) {
  const root = tempDir('candidate-')
  const data = path.join(root, 'data')
  connect(path.join(data, 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(data, 'config'), { recursive: true })
  if (enabled) fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ candidate_data: 'sqlite' }))
  return root
}
const profile = (extra = {}) => ({ basicProfile: { fullName: 'Test Person', targetRoles: ['PM'], ...extra }, meta: { updatedAt: '2026-01-01T00:00:00Z', profileVersion: '1.0' } })
const intelligence = (extra = {}) => ({ meta: { generatedAt: '2026-01-02T00:00:00Z' }, scoringWeights: { skills: 3 }, ...extra })
const rejects = async (fn, status, code) => {
  let error
  try { await fn() } catch (e) { error = e }
  expect(error, 'expected a refusal').toBeInstanceOf(CandidateError)
  expect(error.status).toBe(status)
  if (code) expect(error.extra.code).toBe(code)
  return error
}

describe('off switch', () => {
  it('answers not enabled and reads and writes nothing while the flag is off', async () => {
    const root = makeRoot({ enabled: false })
    expect(loadCandidate(root)).toEqual({ enabled: false })
    expect(candidateStamps(root)).toEqual({ profile: 'off', intelligence: 'off' })
    await rejects(() => writeProfile(root, { doc: profile(), baseRev: 0 }), 409, 'not_enabled')
    expect(fs.existsSync(projectionPath(root, 'profile'))).toBe(false)
  })
})

describe('compare-and-set per domain', () => {
  it('writes with the revision it saw, refuses a stale one with the current revision, and a profile write never moves the intelligence revision', async () => {
    const root = makeRoot()
    const first = await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    expect(first).toMatchObject({ changed: true, rev: 1 })
    const intel = await writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 1 }, { now })
    expect(intel).toMatchObject({ rev: 1, profileRev: 1, stale: false })
    const second = await writeProfile(root, { doc: profile({ targetRoles: ['PM', 'CPO'] }), baseRev: 1 }, { now })
    expect(second.rev).toBe(2)
    expect(loadCandidate(root).intelligence).toMatchObject({ rev: 1, profileRev: 1 })
    const e = await rejects(() => writeProfile(root, { doc: profile({ targetRoles: ['X'] }), baseRev: 1 }, { now }), 409, 'stale')
    expect(e.extra.current.rev).toBe(2)
    expect(readDoc(root, 'profile').basicProfile.targetRoles).toEqual(['PM', 'CPO']) // the stale write changed nothing
  })

  it('two browsers with different versions cannot overwrite each other: the second writer is refused, never merged or replaced silently', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    // browser A and B both read rev 1
    await writeProfile(root, { doc: profile({ targetRoles: ['from A'] }), baseRev: 1 }, { now })
    await rejects(() => writeProfile(root, { doc: profile({ targetRoles: ['from B'] }), baseRev: 1 }, { now }), 409, 'stale')
    expect(readDoc(root, 'profile').basicProfile.targetRoles).toEqual(['from A'])
    // a browser that never read the server (a fresh one writing at rev 0) is refused as well
    await rejects(() => writeProfile(root, { doc: profile({ targetRoles: ['empty'] }), baseRev: 0 }, { now }), 409, 'stale')
  })

  it('a save with the same content writes nothing (no revision, no projection churn)', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    const again = await writeProfile(root, { doc: profile(), baseRev: 1 }, { now })
    expect(again).toMatchObject({ changed: false, rev: 1 })
    expect(candidateStamps(root).profile).toBe('p1')
  })

  it('refuses a save that would empty many filled-in settings (the existing guard), and changes nothing', async () => {
    const root = makeRoot()
    const rich = profile({ targetRoles: ['a'], allowedLocations: ['x'], preferredLocations: ['y'], remotePreference: 'remote', languages: [{ code: 'en' }] })
    await writeProfile(root, { doc: rich, baseRev: 0 }, { now })
    const emptied = { basicProfile: { fullName: '' }, meta: {} }
    let error
    try { await writeProfile(root, { doc: emptied, baseRev: 1 }, { now }) } catch (e) { error = e }
    expect(error?.code).toBe('would_lose_data')
    expect(loadCandidate(root).profile.rev).toBe(1)
  })
})

describe('the profile and the intelligence are one unit', () => {
  it('an intelligence write names the profile it was built for: not a future one, never an older one than it holds', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    await rejects(() => writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 5 }, { now }), 409, 'profile_moved')
    await writeProfile(root, { doc: profile({ targetRoles: ['b'] }), baseRev: 1 }, { now })
    await writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 2 }, { now })
    await rejects(() => writeIntelligence(root, { doc: intelligence({ x: 1 }), baseRev: 1, profileRev: 1 }, { now }), 409, 'profile_moved')
    await rejects(() => writeIntelligence(root, { doc: intelligence({ x: 1 }) , baseRev: 1 }, { now }), 400)
  })

  it('an import-marked profile makes the intelligence stale until one built for the current profile is written; a weights-only save does not clear it', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    await writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 1 }, { now })
    await writeProfile(root, { doc: profile({ targetRoles: ['c'] }), baseRev: 1, markIntelligenceStale: true }, { now })
    expect(loadCandidate(root).intelligence.stale).toBe(true)
    await writeIntelligence(root, { doc: intelligence({ scoringWeights: { skills: 5 } }), baseRev: 1, profileRev: 1 }, { now }) // built for the old profile: still stale
    expect(loadCandidate(root).intelligence).toMatchObject({ stale: true, profileRev: 1 })
    await writeIntelligence(root, { doc: intelligence({ scoringWeights: { skills: 5 } }), baseRev: 2, profileRev: 2 }, { now })
    expect(loadCandidate(root).intelligence).toMatchObject({ stale: false, profileRev: 2 })
  })

  it('the revision names move per domain: a profile edit moves the profile name, not the other way round', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    await writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 1 }, { now })
    const before = candidateStamps(root)
    await writeProfile(root, { doc: profile({ targetRoles: ['d'] }), baseRev: 1 }, { now })
    const after = candidateStamps(root)
    expect(after.profile).not.toBe(before.profile)
    expect(loadCandidate(root, { profile: 2, intelligence: 1 })).toMatchObject({ profile: { unchanged: true, rev: 2 }, intelligence: { unchanged: true, rev: 1 } })
  })
})

describe('the JSON files are a derived projection', () => {
  it('are written after each commit with the stored text, healed when they differ, and a restore that put an old file back is overwritten on the next read', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    await writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 1 }, { now })
    for (const d of ['profile', 'intelligence']) {
      expect(JSON.parse(fs.readFileSync(projectionPath(root, d), 'utf8'))).toEqual(readDoc(root, d))
      expect(fs.statSync(projectionPath(root, d)).mode & 0o777).toBe(0o600)
    }
    fs.writeFileSync(projectionPath(root, 'profile'), '{"old":true}')
    expect(healProjections(root)).toBe(1)
    expect(JSON.parse(fs.readFileSync(projectionPath(root, 'profile'), 'utf8'))).toEqual(readDoc(root, 'profile'))
    fs.rmSync(projectionPath(root, 'intelligence'))
    loadCandidate(root)
    expect(fs.existsSync(projectionPath(root, 'intelligence'))).toBe(true)
  })

  it('the automatic backup before an overwrite still happens (the old file version is kept under data/backups/auto)', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    await writeProfile(root, { doc: profile({ targetRoles: ['e'] }), baseRev: 1 }, { now })
    expect(fs.readdirSync(path.join(root, 'data/backups/auto/candidate-profile.json')).length).toBe(1)
  })
})

describe('the one-time import of a browser pair', () => {
  const pair = { profile: profile({ targetRoles: ['browser'] }), intelligence: intelligence({ scoringWeights: { skills: 9 } }) }

  it('the preview writes nothing; an empty server takes the pair whole, verified, with the intelligence built for the stored profile', async () => {
    const root = makeRoot()
    const preview = previewCandidateImport(root, pair)
    expect(preview.counts).toEqual({ profile: 'add', intelligence: 'add', conflict: 0 })
    expect(loadCandidate(root).profile.exists).toBe(false)
    const done = await applyCandidateImport(root, { ...pair, confirm: true, previewSha: preview.previewSha }, { now })
    expect(done).toMatchObject({ verified: true, written: 2 })
    expect(loadCandidate(root)).toMatchObject({ profile: { rev: 1 }, intelligence: { rev: 1, profileRev: 1, stale: false } })
    // repeated: nothing to do
    const p2 = previewCandidateImport(root, pair)
    expect(p2.counts).toEqual({ profile: 'same', intelligence: 'same', conflict: 0 })
    expect(await applyCandidateImport(root, { ...pair, confirm: true, previewSha: p2.previewSha }, { now })).toMatchObject({ written: 0, verified: true })
  })

  it('a copy that differs only by the save stamp is the same; a real difference is a conflict that needs a choice and never replaces the server silently', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: pair.profile, baseRev: 0 }, { now })
    await writeIntelligence(root, { doc: pair.intelligence, baseRev: 0, profileRev: 1 }, { now })
    const stamped = { ...pair, profile: { ...pair.profile, meta: { ...pair.profile.meta, updatedAt: '2030-01-01T00:00:00Z' } } }
    expect(previewCandidateImport(root, stamped).counts.conflict).toBe(0)
    const other = { profile: profile({ targetRoles: ['older browser'] }), intelligence: intelligence({ scoringWeights: { skills: 1 } }) }
    const preview = previewCandidateImport(root, other)
    expect(preview.counts).toMatchObject({ profile: 'differs', intelligence: 'differs', conflict: 1 })
    await rejects(() => applyCandidateImport(root, { ...other, confirm: true, previewSha: preview.previewSha }, { now }), 409, 'needs_resolution')
    const kept = await applyCandidateImport(root, { ...other, confirm: true, previewSha: preview.previewSha, resolution: 'server' }, { now })
    expect(kept).toMatchObject({ written: 0, resolved: 'server', verified: true })
    expect(readDoc(root, 'profile').basicProfile.targetRoles).toEqual(['browser'])
    expect(readDoc(root, 'intelligence').scoringWeights).toEqual({ skills: 9 }) // the older browser's intelligence was not paired with anything
    const taken = await applyCandidateImport(root, { ...other, confirm: true, previewSha: preview.previewSha, resolution: 'browser' }, { now })
    expect(taken).toMatchObject({ resolved: 'browser', verified: true })
    expect(readDoc(root, 'profile').basicProfile.targetRoles).toEqual(['older browser'])
    expect(readDoc(root, 'intelligence').scoringWeights).toEqual({ skills: 1 }) // the pair moved together
    expect(loadCandidate(root).intelligence.profileRev).toBe(loadCandidate(root).profile.rev)
  })

  it('refuses an apply whose preview is out of date, and an intelligence without a profile is not a unit', async () => {
    const root = makeRoot()
    const preview = previewCandidateImport(root, pair)
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now }) // the server moved after the preview
    await rejects(() => applyCandidateImport(root, { ...pair, confirm: true, previewSha: preview.previewSha }, { now }), 409, 'stale_preview')
    const lone = previewCandidateImport(root, { intelligence: intelligence() })
    expect(lone.invalid).toBe(1)
    expect(lone.counts.intelligence).toBe('none')
  })

  it('a browser flagged stale brings the intelligence in as stale', async () => {
    const root = makeRoot()
    const preview = previewCandidateImport(root, { ...pair, intelligenceStale: true })
    await applyCandidateImport(root, { ...pair, intelligenceStale: true, confirm: true, previewSha: preview.previewSha }, { now })
    expect(loadCandidate(root).intelligence.stale).toBe(true)
  })

  it('answers carry counts and revisions only, never a document', async () => {
    const root = makeRoot()
    const preview = previewCandidateImport(root, pair)
    const done = await applyCandidateImport(root, { ...pair, confirm: true, previewSha: preview.previewSha }, { now })
    for (const answer of [preview, done]) {
      const text = JSON.stringify(answer)
      expect(text).not.toContain('Test Person')
      expect(text).not.toContain('browser')
    }
  })
})

describe('reset', () => {
  it('turns both documents into none at a higher revision, so a browser holding the old revision is refused', async () => {
    const root = makeRoot()
    await writeProfile(root, { doc: profile(), baseRev: 0 }, { now })
    await writeIntelligence(root, { doc: intelligence(), baseRev: 0, profileRev: 1 }, { now })
    await resetCandidate(root, { now })
    expect(loadCandidate(root)).toMatchObject({ profile: { exists: false, rev: 2, doc: null }, intelligence: { exists: false, rev: 2, doc: null } })
    await rejects(() => writeProfile(root, { doc: profile(), baseRev: 1 }, { now }), 409, 'stale')
    expect(await writeProfile(root, { doc: profile(), baseRev: 2 }, { now })).toMatchObject({ changed: true, rev: 3 })
  })
})
