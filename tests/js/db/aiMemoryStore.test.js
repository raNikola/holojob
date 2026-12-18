// AI Memory on the server (docs/plans/ai-memory-server.md): off writes nothing, compare-and-set, the import is a union that loses nothing, and a verified import is recorded.
// Temp folders only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AiMemoryError, applyAiMemoryImport, loadAiMemoryDoc, previewAiMemoryImport, writeAiMemory } from '../../../scripts/ai-memory-store.js'
import { applyCandidateImport, loadCandidate, previewCandidateImport } from '../../../scripts/candidate-store.js'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

function makeRoot(flags = { ai_memory: 'sqlite' }) {
  const root = tempDir('aimemory-')
  connect(path.join(root, 'data', 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify(flags))
  return root
}
const refusal = async (fn) => {
  try { await fn() } catch (e) { expect(e).toBeInstanceOf(AiMemoryError); return e }
  throw new Error('expected a refusal')
}
const importing = async (root, memory) => {
  const { previewSha } = previewAiMemoryImport(root, { memory })
  return applyAiMemoryImport(root, { memory, confirm: true, previewSha })
}

describe('AI Memory on the server', () => {
  it('is off until the flag is set: nothing is read or written', async () => {
    const root = makeRoot({})
    expect(loadAiMemoryDoc(root)).toEqual({ enabled: false })
    expect((await refusal(() => writeAiMemory(root, { doc: {}, baseRev: 0 }))).status).toBe(409)
  })

  it('refuses a stale write with the current revision and keeps the stored lists', async () => {
    const root = makeRoot()
    await writeAiMemory(root, { doc: { careerGoals: ['lead'] }, baseRev: 0 })
    const e = await refusal(() => writeAiMemory(root, { doc: { careerGoals: [] }, baseRev: 0 }))
    expect(e.extra).toMatchObject({ code: 'stale', current: { rev: 1 } })
    expect(loadAiMemoryDoc(root).doc.careerGoals).toEqual(['lead'])
  })

  it('the preview writes nothing; two browsers import one after the other and neither loses an item', async () => {
    const root = makeRoot()
    const first = { careerGoals: ['lead'], applicationLessons: ['shorter letters'] }
    expect(previewAiMemoryImport(root, { memory: first }).counts).toEqual({ browser: 2, add: 2, server: 0 })
    expect(loadAiMemoryDoc(root)).toMatchObject({ rev: 0, doc: null, imported: null })
    expect((await importing(root, first)).verified).toBe(true)
    expect((await importing(root, { careerGoals: ['Lead', 'staff role'] })).written).toBe(1)
    const after = loadAiMemoryDoc(root)
    expect(after.doc.careerGoals).toEqual(['lead', 'staff role'])
    expect(after.doc.applicationLessons).toEqual(['shorter letters'])
    expect(after.imported).not.toBeNull()
  })

  it('refuses an import whose preview the server has moved past', async () => {
    const root = makeRoot()
    const memory = { careerGoals: ['lead'] }
    const { previewSha } = previewAiMemoryImport(root, { memory })
    await writeAiMemory(root, { doc: { careerGoals: ['other'] }, baseRev: 0 })
    expect((await refusal(() => applyAiMemoryImport(root, { memory, confirm: true, previewSha }))).extra.code).toBe('stale_preview')
  })

  it('a verified profile import is recorded for the Settings line', async () => {
    const root = makeRoot({ candidate_data: 'sqlite' })
    expect(loadCandidate(root).imported).toBeNull()
    const body = { profile: { basicProfile: { targetRoles: ['PM'] }, meta: {} } }
    const { previewSha } = previewCandidateImport(root, body)
    await applyCandidateImport(root, { ...body, confirm: true, previewSha })
    expect(loadCandidate(root).imported).not.toBeNull()
  })
})
