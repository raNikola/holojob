// TD-02 browser side, against the real server store in a temp folder: with the server master the browser holds nothing of its own (clearing every browser key loses nothing, a fresh browser
// shows the same profile and intelligence), a read writes nothing, two browsers with different versions cannot overwrite each other silently (the second gets a conflict notice and
// nothing is resent by itself), a failed write waits for the owner's Retry, and the intelligence is written for the profile revision it was built from.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCandidate, writeIntelligence, writeProfile } from '../../scripts/candidate-store.js'
import { connect } from '../../scripts/db/connect.js'
import { closeStoreDbs } from '../../scripts/db/storage.js'
import { tempDir } from './db/helpers.js'

vi.mock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))

let root
let down = false
let putCalls
const PROFILE = (extra = {}) => ({ basicProfile: { fullName: 'Test Person', targetRoles: ['PM'], ...extra }, resume: { rawText: 'RAW CV TEXT' }, meta: { updatedAt: '2026-01-01T00:00:00Z', profileVersion: '1.0', onboardingComplete: true, questionnaireVersion: '17' }, cvLibrary: [] })
const INTEL = (extra = {}) => ({ meta: { generatedAt: '2026-01-02T00:00:00Z' }, scoringWeights: { skills: 3 }, ...extra })

function fakeStorage() {
  const map = new Map()
  const log = []
  return { map, log, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { log.push(['set', k]); map.set(k, String(v)) }, removeItem: (k) => { log.push(['remove', k]); map.delete(k) }, clear: () => map.clear() }
}

/** The server: the real store behind a fetch. */
function serve() {
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => JSON.parse(JSON.stringify(body)) })
    if (down) throw new Error('offline')
    const body = init.body ? JSON.parse(init.body) : undefined
    try {
      if (url.startsWith('/api/candidate') && (init.method ?? 'GET') === 'GET') {
        const q = new URL(url, 'http://x').searchParams
        return reply(200, { ok: true, ...loadCandidate(root, { profile: q.has('profile') ? Number(q.get('profile')) : null, intelligence: q.has('intelligence') ? Number(q.get('intelligence')) : null }) })
      }
      if (url === '/api/candidate/profile') { putCalls.push(['profile', body]); return reply(200, { ok: true, ...(await writeProfile(root, body)) }) }
      if (url === '/api/candidate/intelligence') { putCalls.push(['intelligence', body]); return reply(200, { ok: true, ...(await writeIntelligence(root, body)) }) }
    } catch (e) {
      return reply(e.status ?? 500, { error: e.message, ...(e.extra ?? {}), ...(e.code ? { code: e.code } : {}) })
    }
    return reply(404, { error: 'no route' })
  }))
}

/** A "browser": its own module instances and its own storage. */
async function openBrowser() {
  vi.resetModules()
  const storage = fakeStorage()
  vi.stubGlobal('localStorage', storage)
  const client = await import('../../src/modules/candidate/candidateClient.js')
  const scrub = await import('../../src/modules/candidate/legacyScrub.js')
  const profileStore = await import('../../src/utils/storage.js')
  const intel = await import('../../src/modules/intelligence/intelligenceExport.js')
  serve()
  await client.hydrateCandidate()
  return { storage, client, scrub, profileStore, intel }
}

beforeEach(() => {
  root = tempDir('candidate-client-')
  fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
  connect(path.join(root, 'data', 'db', 'holojob.db')).close()
  fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({ candidate_data: 'sqlite' }))
  down = false
  putCalls = []
})
afterEach(() => { closeStoreDbs(); vi.unstubAllGlobals() })

async function seed() {
  await writeProfile(root, { doc: PROFILE(), baseRev: 0 })
  await writeIntelligence(root, { doc: INTEL(), baseRev: 0, profileRev: 1 })
}

describe('reads', () => {
  it('a read of the profile shows the server document and writes nothing to the browser (no repair on read)', async () => {
    await seed()
    const b = await openBrowser()
    const profile = b.profileStore.loadProfile()
    expect(profile.basicProfile.fullName).toBe('Test Person')
    expect(b.intel.loadIntelligence().scoringWeights).toEqual({ skills: 3 })
    expect(b.storage.log).toEqual([])
    expect(putCalls).toEqual([])
  })

  it('clearing every browser key loses nothing: a fresh browser shows the same profile and intelligence', async () => {
    await seed()
    const first = await openBrowser()
    first.profileStore.saveProfile({ ...first.profileStore.loadProfile(), basicProfile: { ...first.profileStore.loadProfile().basicProfile, targetRoles: ['PM', 'CPO'] } })
    await first.client.flushCandidate()
    first.storage.clear()
    const fresh = await openBrowser()
    expect(fresh.profileStore.loadProfile().basicProfile.targetRoles).toEqual(['PM', 'CPO'])
    expect(fresh.intel.loadIntelligence()).toEqual(first.intel.loadIntelligence())
    expect(fresh.profileStore.loadProfile().resume.rawText).toBe('RAW CV TEXT')
  })

  it('a write goes to the server only: the browser is never written', async () => {
    await seed()
    const b = await openBrowser()
    b.profileStore.saveProfile({ ...b.profileStore.loadProfile(), meta: { ...b.profileStore.loadProfile().meta, lastStep: 3 } })
    await b.client.flushCandidate()
    expect(loadCandidate(root).profile.doc.meta.lastStep).toBe(3)
    expect(b.storage.log).toEqual([])
  })
})

describe('two browsers with different versions', () => {
  it('the second writer gets a conflict and nothing is resent by itself; "Keep the server\'s" shows the first writer\'s version', async () => {
    await seed()
    const a = await openBrowser()
    const aProfile = a.profileStore.loadProfile()
    const b = await openBrowser() // b reads the same revision
    const notices = []
    b.client.onCandidateNotice((n) => notices.push(n))
    a.profileStore.saveProfile({ ...aProfile, basicProfile: { ...aProfile.basicProfile, targetRoles: ['from A'] } })
    serve() // fetch is a global: point it at the store again for a's module instance
    await a.client.flushCandidate()
    const bProfile = b.profileStore.loadProfile()
    b.profileStore.saveProfile({ ...bProfile, basicProfile: { ...bProfile.basicProfile, targetRoles: ['from B'] } })
    const result = await b.client.flushCandidate()
    expect(result.ok).toBe(false)
    expect(notices.map((n) => n.kind)).toContain('conflict')
    expect(loadCandidate(root).profile.doc.basicProfile.targetRoles).toEqual(['from A']) // not overwritten
    const sent = putCalls.length
    await new Promise((r) => setTimeout(r, 400)) // nothing is resent by itself
    expect(putCalls.length).toBe(sent)
    await b.client.resolveCandidateConflict('profile', 'server')
    expect(b.profileStore.loadProfile().basicProfile.targetRoles).toEqual(['from A'])
  })

  it('"Use my text" sends it on top of the server\'s current version, by the owner\'s choice', async () => {
    await seed()
    const a = await openBrowser()
    const b = await openBrowser()
    const aProfile = a.profileStore.loadProfile()
    a.profileStore.saveProfile({ ...aProfile, basicProfile: { ...aProfile.basicProfile, targetRoles: ['from A'] } })
    await a.client.flushCandidate()
    const bProfile = b.profileStore.loadProfile()
    b.profileStore.saveProfile({ ...bProfile, basicProfile: { ...bProfile.basicProfile, targetRoles: ['from B'] } })
    await b.client.flushCandidate()
    expect((await b.client.resolveCandidateConflict('profile', 'mine')).ok).toBe(true)
    expect(loadCandidate(root).profile.doc.basicProfile.targetRoles).toEqual(['from B'])
  })
})

describe('a failed write', () => {
  it('is a notice with a manual Retry, the typed text stays in memory, and nothing is queued in the browser', async () => {
    await seed()
    const b = await openBrowser()
    const notices = []
    b.client.onCandidateNotice((n) => notices.push(n))
    down = true
    const p = b.profileStore.loadProfile()
    b.profileStore.saveProfile({ ...p, basicProfile: { ...p.basicProfile, targetRoles: ['typed while offline'] } })
    expect((await b.client.flushCandidate()).ok).toBe(false)
    expect(notices.map((n) => n.kind)).toContain('not_saved')
    expect(b.profileStore.loadProfile().basicProfile.targetRoles).toEqual(['typed while offline']) // still on screen
    expect(b.storage.log).toEqual([])
    expect(loadCandidate(root).profile.doc.basicProfile.targetRoles).toEqual(['PM'])
    down = false
    expect((await b.client.retryCandidateWrite('profile')).ok).toBe(true) // read first (unchanged since) -> sent
    expect(loadCandidate(root).profile.doc.basicProfile.targetRoles).toEqual(['typed while offline'])
  })

  it('with the server away at page load nothing is shown from the browser, writes are refused, and the documents appear when the server answers', async () => {
    await seed()
    down = true
    const b = await openBrowser()
    const notices = []
    b.client.onCandidateNotice((n) => notices.push(n.kind))
    expect(b.client.getCandidateState()).toMatchObject({ known: false, reachable: false })
    expect(b.client.getProfileDoc()).toBeNull()
    expect(b.storage.log).toEqual([])
    expect(await b.client.writeProfileDoc({ x: 1 })).toMatchObject({ ok: false, reason: 'read_only' })
    expect(putCalls).toEqual([])
    down = false
    const replaced = []
    b.client.onCandidateExternal((d) => replaced.push(...d))
    await b.client.hydrateCandidate()
    expect(b.profileStore.loadProfile().basicProfile.fullName).toBe('Test Person')
    expect(replaced).toContain('profile')
    expect(notices).toContain('back')
  })
})

describe('the profile and the intelligence are one unit', () => {
  it('a regenerated intelligence is written for the profile revision the browser has, after the profile write settled', async () => {
    await seed()
    const b = await openBrowser()
    const p = b.profileStore.loadProfile()
    b.profileStore.saveProfile({ ...p, basicProfile: { ...p.basicProfile, targetRoles: ['new role'] } })
    b.intel.saveIntelligence(INTEL({ scoringWeights: { skills: 5 } }))
    await b.client.flushCandidate()
    const state = loadCandidate(root)
    expect(state.profile.rev).toBe(2)
    expect(state.intelligence).toMatchObject({ profileRev: 2, stale: false })
    const order = putCalls.map(([d]) => d)
    expect(order.indexOf('profile')).toBeLessThan(order.indexOf('intelligence'))
  })

  it('a weights-only edit keeps the profile revision it was built for', async () => {
    await seed()
    const b = await openBrowser()
    const p = b.profileStore.loadProfile()
    b.profileStore.saveProfile({ ...p, meta: { ...p.meta, lastStep: 9 } })
    await b.client.flushCandidate()
    b.intel.saveIntelligence({ ...b.intel.loadIntelligence(), scoringWeights: { skills: 7 } }, { builtFor: 'keep' })
    await b.client.flushCandidate()
    expect(loadCandidate(root).intelligence).toMatchObject({ profileRev: 1 })
    expect(loadCandidate(root).intelligence.doc.scoringWeights).toEqual({ skills: 7 })
  })

  it('an import-marked profile write makes the intelligence stale on the server', async () => {
    await seed()
    const b = await openBrowser()
    const p = b.profileStore.loadProfile()
    b.profileStore.saveProfile({ ...p, basicProfile: { ...p.basicProfile, targetRoles: ['imported'] } })
    b.client.markIntelligenceStaleOnNextWrite()
    expect(b.client.intelligenceIsStale()).toBe(true)
    await b.client.flushCandidate()
    expect(loadCandidate(root).intelligence.stale).toBe(true)
  })
})

describe('the keys the browser held the documents in before the server master', () => {
  const LEGACY = ['job-dashboard-candidate-profile', 'job-dashboard-candidate-intelligence', 'job-dashboard-intelligence-stale', 'job-dashboard-profile-sync-pending', 'job-dashboard-candidate-import-verified']

  it('are removed once the server holds the profile, and kept while it holds none (a browser that never reached it is not wiped)', async () => {
    const empty = await openBrowser() // the server has nothing yet
    for (const k of LEGACY) empty.storage.setItem(k, '1')
    expect(empty.scrub.scrubLegacyCandidateKeys()).toBe(0)
    expect(LEGACY.every((k) => empty.storage.getItem(k) === '1')).toBe(true)
    await seed()
    const b = await openBrowser()
    for (const k of LEGACY) b.storage.setItem(k, '1')
    b.storage.setItem('job-dashboard-theme', 'dark')
    expect(b.scrub.scrubLegacyCandidateKeys()).toBe(LEGACY.length)
    expect(LEGACY.every((k) => b.storage.getItem(k) === null)).toBe(true)
    expect(b.storage.getItem('job-dashboard-theme')).toBe('dark')
  })

  it('on an install never cut over from its profile files the page shows no profile and a write is refused: nothing is held, stored or sent', async () => {
    fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({}))
    fs.mkdirSync(path.join(root, 'data', 'profile'), { recursive: true })
    fs.writeFileSync(path.join(root, 'data', 'profile', 'candidate-profile.json'), '{}')
    const b = await openBrowser()
    expect(b.client.candidateBlock()).toBe('not_enabled')
    const result = await b.profileStore.saveProfile({ ...b.profileStore.loadProfile(), basicProfile: { fullName: 'Typed' } }) && await b.client.flushCandidate()
    expect(result.ok).toBe(false)
    expect(b.storage.log).toEqual([])
    expect(putCalls).toEqual([])
  })

  it('the gate states: the server never reached is "unreachable" and becomes none once it answers', async () => {
    await seed()
    down = true
    const b = await openBrowser()
    expect(b.client.candidateBlock()).toBe('unreachable')
    down = false
    await b.client.hydrateCandidate()
    expect(b.client.candidateBlock()).toBeNull()
  })
})
