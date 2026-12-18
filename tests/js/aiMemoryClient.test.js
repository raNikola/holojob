// The browser side of AI Memory against the real server store (temp folders): the key is never changed before a verified import, becomes a cache after it, sign-out keeps a
// copy that was not imported, a second writer's items survive, and no server-side AI module can reach the store.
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
const respond = (status, body) => ({ ok: status < 300, status, json: async () => body })

async function serve(url, init = {}) {
  const body = init.body ? JSON.parse(init.body) : undefined
  const run = { 'GET /api/ai-memory': () => ({ status: 200, ...store.loadAiMemoryDoc(root) }), 'PUT /api/ai-memory': () => store.writeAiMemory(root, body), 'POST /api/ai-memory/import/preview': () => store.previewAiMemoryImport(root, body), 'POST /api/ai-memory/import': () => store.applyAiMemoryImport(root, body) }[`${init.method ?? 'GET'} ${url}`]
  try { const { status, ...rest } = await run(); return respond(status, rest) } catch (e) { return respond(e.status, { error: e.message, ...e.extra }) }
}

beforeEach(async () => {
  root = tempDir('aimemory-client-')
  connect(path.join(root, 'data', 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), '{"ai_memory":"sqlite"}')
  items = new Map([['job-dashboard-ai-memory', JSON.stringify({ careerGoals: ['from this browser'] })]])
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(serve))
  vi.resetModules()
  vi.doMock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))
  client = await import('../../src/modules/ai/aiMemory.js')
})
afterEach(() => { vi.unstubAllGlobals(); closeStoreDbs() })

const held = () => store.loadAiMemoryDoc(root).doc

describe('AI Memory in the browser', () => {
  it('leaves the key and a sign-out alone until this browser is imported; after it the key follows the server', async () => {
    const before = items.get('job-dashboard-ai-memory')
    await client.hydrateAiMemory()
    await client.mergeFeatureIntoMemory('skillGap', { highImpactSkills: ['SQL'] })
    expect(held().recommendedSkills).toEqual(['SQL'])
    const { clearPrivateCaches } = await import('../../src/modules/auth/clearCaches.js')
    clearPrivateCaches()
    expect(items.get('job-dashboard-ai-memory')).toBe(before)

    const preview = await client.previewAiMemoryImport(client.legacyAiMemory())
    expect((await client.runAiMemoryImport(client.legacyAiMemory(), preview.previewSha)).verified).toBe(true)
    expect(JSON.parse(items.get('job-dashboard-ai-memory'))).toMatchObject({ careerGoals: ['from this browser'], recommendedSkills: ['SQL'] })
    clearPrivateCaches()
    expect(items.has('job-dashboard-ai-memory')).toBe(false)
  })

  it('re-reads and re-applies when another writer came first: both additions stay', async () => {
    await client.hydrateAiMemory()
    await store.writeAiMemory(root, { doc: { careerGoals: ['other device'] }, baseRev: 0 })
    await client.mergeFeatureIntoMemory('careerStrategy', { careerDirection: 'mine' })
    expect(held().careerGoals).toEqual(['other device', 'mine'])
  })
})

describe('AI Memory privacy', () => {
  it('no AI, redaction, gate or tailoring module outside the browser reaches the store, its table or its routes', () => {
    const files = (dir, test) => fs.readdirSync(path.join(REPO, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && test(e.name)).map((e) => path.join(e.parentPath ?? e.path, e.name))
    const builders = [
      ...files('scripts', (n) => /^(ai-gate|ai-redact|ai-draft|run-ai|run-tailor)/.test(n)),
      ...files('python', (n) => n.endsWith('.py')).filter((f) => !f.includes(`${path.sep}storage${path.sep}`)),
      path.join(REPO, 'scripts/api/routes/ai.js'),
    ]
    expect(builders.length).toBeGreaterThan(20)
    expect(builders.filter((f) => /ai-memory-store|ai_memory|\/api\/ai-memory/.test(fs.readFileSync(f, 'utf8')))).toEqual([])
  })
})
