// The browser side of AI Memory after the cleanup, against the real server store (temp folders): the browser keeps no copy, a server that cannot be asked or a store that is not
// switched on blocks the page, the old keys are removed only once the server holds the memory, a second writer's items survive, and no server-side AI module reaches the store.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as store from '../../scripts/ai-memory-store.js'
import { connect } from '../../scripts/db/connect.js'
import { closeStoreDbs } from '../../scripts/db/storage.js'
import { tempDir } from './db/helpers.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
let items
let root
let client
let down

async function serve(url, init = {}) {
  if (down) throw new Error('unreachable')
  const respond = (status, body) => ({ ok: status < 300, status, json: async () => body })
  try {
    if ((init.method ?? 'GET') === 'GET') return respond(200, store.loadAiMemoryDoc(root))
    const { status, ...rest } = await store.writeAiMemory(root, JSON.parse(init.body))
    return respond(status, rest)
  } catch (e) { return respond(e.status, { error: e.message, ...e.extra }) }
}
const setFlag = (value) => fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({ ai_memory: value }))

beforeEach(async () => {
  down = false
  root = tempDir('aimemory-client-')
  connect(path.join(root, 'data', 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
  setFlag('sqlite')
  items = new Map([['job-dashboard-ai-memory', JSON.stringify({ careerGoals: ['old browser copy'] })]])
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(serve))
  vi.resetModules()
  vi.doMock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))
  client = await import('../../src/modules/ai/aiMemory.js')
})
afterEach(() => { vi.unstubAllGlobals(); closeStoreDbs() })

describe('AI Memory in the browser', () => {
  it('never reads or writes a browser copy, and blocks while the server cannot be asked or its store is off', async () => {
    down = true
    await client.hydrateAiMemory()
    expect(client.aiMemoryBlock()).toBe('unreachable')
    expect(client.loadAiMemory().careerGoals).toEqual([])
    down = false
    setFlag('json')
    await client.hydrateAiMemory()
    expect(client.aiMemoryBlock()).toBe('not_enabled')
    setFlag('sqlite')
    await client.hydrateAiMemory()
    expect(client.aiMemoryBlock()).toBeNull()
    await client.mergeFeatureIntoMemory('skillGap', { highImpactSkills: ['SQL'] })
    expect(store.loadAiMemoryDoc(root).doc.recommendedSkills).toEqual(['SQL'])
    expect(JSON.parse(items.get('job-dashboard-ai-memory')).careerGoals).toEqual(['old browser copy'])
  })

  it('removes the old key only once the server holds a memory', async () => {
    const { scrubLegacyCandidateKeys } = await import('../../src/modules/candidate/legacyScrub.js')
    await client.hydrateAiMemory()
    scrubLegacyCandidateKeys()
    expect(items.has('job-dashboard-ai-memory')).toBe(true)
    await store.writeAiMemory(root, { doc: { careerGoals: ['on the server'] }, baseRev: 0 })
    await client.hydrateAiMemory()
    scrubLegacyCandidateKeys()
    expect(items.has('job-dashboard-ai-memory')).toBe(false)
  })

  it('re-reads and re-applies when another writer came first: both additions stay', async () => {
    await client.hydrateAiMemory()
    await store.writeAiMemory(root, { doc: { careerGoals: ['other device'] }, baseRev: 0 })
    await client.mergeFeatureIntoMemory('careerStrategy', { careerDirection: 'mine' })
    expect(store.loadAiMemoryDoc(root).doc.careerGoals).toEqual(['other device', 'mine'])
  })
})

describe('AI Memory privacy', () => {
  it('no AI, redaction, gate or tailoring module outside the browser reaches the store, its table or its routes', () => {
    const files = (dir, test) => fs.readdirSync(path.join(REPO, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && test(e.name)).map((e) => path.join(e.parentPath ?? e.path, e.name))
    const builders = [
      ...files('scripts', (n) => /^(ai-gate|ai-redact|ai-draft|run-ai|run-tailor)/.test(n)),
      ...files('python', (n) => n.endsWith('.py')).filter((f) => !path.relative(REPO, f).split(path.sep).includes('storage')),
      path.join(REPO, 'scripts/api/routes/ai.js'),
    ]
    expect(builders.length).toBeGreaterThan(20)
    expect(builders.filter((f) => /ai-memory-store|ai_memory|\/api\/ai-memory/.test(fs.readFileSync(f, 'utf8')))).toEqual([])
  })
})
