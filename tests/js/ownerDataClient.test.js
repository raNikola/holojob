// TD-02 browser side: with the flag off nothing changes; with it on an owner-field change is written to the server as one ad's patch with the revision this tab saw,
// a stale write is not forced over (other fields are retried, the same field takes the server's value), a failed write waits, and the screens never save the whole list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jobMatchKey, loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { patchJob, saveScreenState } from '../../src/modules/jobs/jobsStore.js'
import { getOwnerDataState, onOwnerNotice, ownerRowsFromJobs, refreshOwnerData, resetOwnerData, writeOwnerFields } from '../../src/modules/jobs/ownerDataClient.js'

vi.mock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))

const items = new Map()
const A = { jobId: 'a', title: 'PM', company: 'Acme', jobUrl: 'https://x.example/a', status: 'new' }
const B = { jobId: 'b', title: 'PO', company: 'Beta', jobUrl: 'https://x.example/b', status: 'new' }
const KA = jobMatchKey(A)
let server
let calls

function stubServer({ enabled = true, rows = {}, down = false } = {}) {
  server = { enabled, rows: structuredClone(rows), down }
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null })
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body })
    if (server.down) throw new Error('offline')
    if (url === '/api/jobs/owner') return reply(200, { ok: true, enabled: server.enabled, rows: server.rows })
    if (url === '/api/jobs/owner/patch') {
      const { key, jobId, patch, baseRev } = JSON.parse(init.body)
      const row = server.rows[key]
      if ((row ? row.rev : null) !== baseRev) return reply(409, { error: 'stale', code: 'stale', current: row ?? null })
      const next = { ...(row ?? { jobId }), jobId, rev: row ? row.rev + 1 : 0 }
      for (const [f, v] of Object.entries(patch)) { if (v === null) delete next[f]; else next[f] = v }
      server.rows[key] = next
      return reply(200, { ok: true, changed: true, rev: next.rev })
    }
    return reply(404, { error: 'no route' })
  }))
}

beforeEach(() => {
  items.clear()
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
  vi.stubGlobal('window', new EventTarget())
  resetOwnerData()
  saveJobs({ meta: null, jobs: [A, B], filters: {}, importedAt: null })
})
afterEach(() => vi.unstubAllGlobals())

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('with the server not holding the owner data (the default)', () => {
  it('writes nothing to the server and saves the screen state as before', async () => {
    stubServer({ enabled: false })
    await refreshOwnerData()
    patchJob('a', { notes: 'mine' })
    saveScreenState({ ...loadJobs(), jobs: loadJobs().jobs.map((j) => (j.jobId === 'b' ? { ...j, notes: 'b note' } : j)) })
    await flush()
    expect(calls.filter((c) => c.method === 'POST')).toEqual([])
    expect(loadJobs().jobs.map((j) => j.notes)).toEqual(['mine', 'b note'])
  })
})

describe('with the server holding the owner data (this browser\'s import already verified)', () => {
  beforeEach(() => items.set('job-dashboard-owner-import-verified', '2026-12-16T00:00:00.000Z'))

  it('refresh lays the server rows over the cache; a change sends only that ad and only its owner fields, with the revision seen', async () => {
    stubServer({ rows: { [KA]: { jobId: 'a', rev: 3, notes: 'from server' } } })
    await refreshOwnerData()
    expect(loadJobs().jobs[0].notes).toBe('from server')
    patchJob('a', { notes: 'edited', title: 'Product Manager', outreach: { status: 'sent' } })
    await flush()
    const posts = calls.filter((c) => c.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toEqual({ key: KA, jobId: 'a', patch: { notes: 'edited', outreach: { status: 'sent' } }, baseRev: 3 })
    expect(server.rows[KA]).toMatchObject({ rev: 4, notes: 'edited' })
    expect(getOwnerDataState().rows[KA].rev).toBe(4)
  })

  it('a screen save sends one patch for the one ad that changed, never the list', async () => {
    stubServer()
    await refreshOwnerData()
    const state = loadJobs()
    saveScreenState({ ...state, jobs: state.jobs.map((j) => (j.jobId === 'b' ? { ...j, outreach: { status: 'sent' } } : j)) })
    await flush()
    const posts = calls.filter((c) => c.method === 'POST')
    expect(posts.map((c) => c.body.jobId)).toEqual(['b'])
    expect(Object.keys(posts[0].body.patch)).toEqual(['outreach'])
    saveScreenState(loadJobs()) // nothing changed: nothing sent
    await flush()
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('a write from an old copy: another field is retried on the new revision, the same field is not forced and the server value wins', async () => {
    stubServer({ rows: { [KA]: { jobId: 'a', rev: 0, notes: 'one' } } })
    await refreshOwnerData()
    server.rows[KA] = { jobId: 'a', rev: 1, notes: 'one', outreach: { status: 'sent' } } // another tab wrote the outreach
    expect(await writeOwnerFields(A, { sourceUrl: 'https://s.example' })).toEqual({ ok: true })
    expect(server.rows[KA]).toMatchObject({ rev: 2, outreach: { status: 'sent' }, sourceUrl: 'https://s.example' })
    server.rows[KA] = { ...server.rows[KA], rev: 3, notes: 'two, from another tab' }
    const notices = []
    const off = onOwnerNotice((n) => notices.push(n))
    const lost = await writeOwnerFields(A, { notes: 'three, from this tab' })
    off()
    expect(notices).toEqual([{ kind: 'conflict', jobId: 'a', title: 'PM', verified: true }]) // the owner is told, not only counted
    expect(lost).toMatchObject({ ok: false, reason: 'conflict' })
    expect(server.rows[KA].notes).toBe('two, from another tab')
    expect(loadJobs().jobs[0].notes).toBe('two, from another tab')
    expect(getOwnerDataState().conflicts).toBe(1)
  })

  it('a failed write stays pending, shows in the cache, and is sent at the next refresh', async () => {
    stubServer()
    await refreshOwnerData()
    server.down = true
    const notices = []
    const off = onOwnerNotice((n) => notices.push(n))
    patchJob('a', { notes: 'offline edit' })
    await flush()
    off()
    expect(notices).toEqual([{ kind: 'not_saved', jobId: 'a', title: 'PM' }])
    expect(Object.keys(getOwnerDataState().pending)).toEqual([KA])
    expect(loadJobs().jobs[0].notes).toBe('offline edit')
    server.down = false
    await refreshOwnerData()
    expect(server.rows[KA].notes).toBe('offline edit')
    expect(getOwnerDataState().pending).toEqual({})
  })

  it('the import rows carry the owner fields only', () => {
    const rows = ownerRowsFromJobs([{ ...A, notes: 'n', status: 'saved', description: 'ad text', matchScore: 70 }, B])
    expect(rows).toEqual([{ key: KA, jobId: 'a', notes: 'n' }])
  })
})
