// TD-02 browser side: with the flag off nothing changes; with it on an owner-field change is written to the server as one ad's patch with the revision this tab saw,
// a stale write is not forced over (other fields are retried, the same field takes the server's value), a failed write waits, and the screens never save the whole list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jobMatchKey, loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { patchJob, saveScreenState } from '../../src/modules/jobs/jobsStore.js'
import { failedWrites, getOwnerDataState, onOwnerNotice, ownerRowsFromJobs, refreshOwnerData, resetOwnerData, resolveOwnerConflict, retryOwnerWrite, unsavedFieldsFor, writeOwnerFields } from '../../src/modules/jobs/ownerDataClient.js'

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
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => structuredClone(body) })
    if (server.down) throw new Error('offline')
    if (url.startsWith('/api/jobs/owner')  && !url.includes('/patch') && !url.includes('/one')) return reply(200, { ok: true, enabled: server.enabled, rows: server.rows, revision: 'r1' })
    if (url === '/api/jobs/owner/one') return reply(200, { ok: true, row: server.rows[JSON.parse(init.body).key] ?? null })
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

describe('with the server not holding the owner data (the demo)', () => {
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

describe('a browser whose import was never run', () => {
  const rows = { [KA]: { jobId: 'a', rev: 1, notes: 'from server' } }

  it('follows the server when it holds no owner data of its own: a new browser, or a fresh install', async () => {
    stubServer({ rows })
    await refreshOwnerData()
    expect(loadJobs().jobs[0].notes).toBe('from server')
  })

  it('keeps what only it holds until the import is verified', async () => {
    saveJobs({ meta: null, jobs: [{ ...A, notes: 'only here' }, B], filters: {}, importedAt: null })
    stubServer({ rows })
    await refreshOwnerData()
    expect(loadJobs().jobs[0].notes).toBe('only here')
  })
})

describe('with the server holding the owner data (this browser\'s import already verified)', () => {
  beforeEach(() => items.set('job-dashboard-owner-import-verified', '2026-12-16T00:00:00.000Z'))

  it('refresh lays the server rows over the cache; a change sends only that ad and only its owner fields, with the revision seen, and the cache takes it after the server did', async () => {
    stubServer({ rows: { [KA]: { jobId: 'a', rev: 3, notes: 'from server' } } })
    await refreshOwnerData()
    expect(loadJobs().jobs[0].notes).toBe('from server')
    patchJob('a', { notes: 'edited', title: 'Product Manager', outreach: { status: 'sent' } })
    expect(loadJobs().jobs[0].notes).toBe('from server') // nothing is written to the browser before the server answers
    expect(unsavedFieldsFor('a')).toMatchObject({ notes: 'edited' }) // shown at once, memory only
    await flush()
    const posts = calls.filter((c) => c.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toEqual({ key: KA, jobId: 'a', patch: { notes: 'edited', outreach: { status: 'sent' } }, baseRev: 3 })
    expect(server.rows[KA]).toMatchObject({ rev: 4, notes: 'edited' })
    expect(loadJobs().jobs[0]).toMatchObject({ notes: 'edited', title: 'Product Manager' })
    expect(unsavedFieldsFor('a')).toBeNull()
  })

  it('a screen save sends one patch for the one ad that changed, never the list, and its echo of a typed value is no second write', async () => {
    stubServer()
    await refreshOwnerData()
    const state = loadJobs()
    saveScreenState({ ...state, jobs: state.jobs.map((j) => (j.jobId === 'b' ? { ...j, outreach: { status: 'sent' } } : j)) })
    await flush()
    const posts = calls.filter((c) => c.method === 'POST')
    expect(posts.map((c) => c.body.jobId)).toEqual(['b'])
    expect(Object.keys(posts[0].body.patch)).toEqual(['outreach'])
    saveScreenState(loadJobs())
    await flush()
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('a write the server refuses is not repeated by itself: it is kept in memory, announced, and the browser storage does not hold it', async () => {
    stubServer({ rows: { [KA]: { jobId: 'a', rev: 0, notes: 'one' } } })
    await refreshOwnerData()
    server.rows[KA] = { jobId: 'a', rev: 1, notes: 'one', outreach: { status: 'sent' } } // another browser wrote
    const notices = []
    const off = onOwnerNotice((n) => notices.push(n))
    expect(await writeOwnerFields(A, { sourceUrl: 'https://s.example' })).toMatchObject({ ok: false, reason: 'stale' })
    off()
    expect(calls.filter((c) => c.url.endsWith('/patch'))).toHaveLength(1) // one attempt
    expect(notices).toEqual([{ kind: 'not_saved', key: KA, jobId: 'a', title: 'PM' }])
    expect(failedWrites().map((w) => w.fields)).toEqual([{ sourceUrl: 'https://s.example' }])
    expect(JSON.stringify([...items.values()])).not.toContain('s.example') // memory only
    expect(unsavedFieldsFor('a')).toEqual({ sourceUrl: 'https://s.example' })
    await refreshOwnerData()
    await refreshOwnerData()
    expect(calls.filter((c) => c.url.endsWith('/patch'))).toHaveLength(1) // a refresh never sends it
  })

  it('Retry reads the server first: unchanged -> sent, equal to what was sent -> success without a resend, changed by someone else -> a conflict the owner decides', async () => {
    stubServer({ rows: { [KA]: { jobId: 'a', rev: 0, notes: 'one' } } })
    await refreshOwnerData()
    // unchanged field, the ad moved on another field: resent on the new revision
    server.rows[KA] = { jobId: 'a', rev: 1, notes: 'one', outreach: { status: 'sent' } }
    await writeOwnerFields(A, { sourceUrl: 'https://s.example' })
    expect(await retryOwnerWrite(KA)).toEqual({ ok: true })
    expect(server.rows[KA]).toMatchObject({ rev: 2, sourceUrl: 'https://s.example', outreach: { status: 'sent' } })
    expect(failedWrites()).toEqual([])
    // the server already holds what was sent (the first answer was lost): success, no resend
    server.down = true
    await writeOwnerFields(A, { notes: 'two' })
    server.down = false
    server.rows[KA] = { ...server.rows[KA], rev: 3, notes: 'two' }
    const before = calls.filter((c) => c.url.endsWith('/patch')).length
    expect(await retryOwnerWrite(KA)).toEqual({ ok: true })
    expect(calls.filter((c) => c.url.endsWith('/patch')).length).toBe(before)
    // someone else changed the same field: a conflict, nothing sent, the owner chooses
    await refreshOwnerData()
    server.rows[KA] = { ...server.rows[KA], rev: 4, notes: 'changed by browser B' }
    server.down = true
    await writeOwnerFields(A, { notes: 'three' })
    server.down = false
    const sent = calls.filter((c) => c.url.endsWith('/patch')).length
    const notices = []
    const off = onOwnerNotice((n) => notices.push(n))
    expect(await retryOwnerWrite(KA)).toMatchObject({ ok: false, reason: 'conflict' })
    off()
    expect(notices.at(-1)).toMatchObject({ kind: 'conflict', jobId: 'a' })
    expect(calls.filter((c) => c.url.endsWith('/patch')).length).toBe(sent)
    expect(server.rows[KA].notes).toBe('changed by browser B')
    expect(await resolveOwnerConflict(KA, 'mine')).toEqual({ ok: true })
    expect(server.rows[KA].notes).toBe('three') // the owner's explicit choice
    expect(failedWrites()).toEqual([])
  })

  it('with the server unreachable the cached view stays and writes are off, with a notice', async () => {
    stubServer({ rows: { [KA]: { jobId: 'a', rev: 0, notes: 'cached' } } })
    await refreshOwnerData()
    server.down = true
    const notices = []
    const off = onOwnerNotice((n) => notices.push(n.kind))
    await refreshOwnerData()
    expect(loadJobs().jobs[0].notes).toBe('cached')
    patchJob('a', { notes: 'cannot save' })
    await flush()
    expect(await writeOwnerFields(A, { notes: 'cannot save' })).toEqual({ ok: false, reason: 'read_only' })
    off()
    expect(notices).toContain('read_only')
    expect(loadJobs().jobs[0].notes).toBe('cached')
    server.down = false
    await refreshOwnerData()
    expect(getOwnerDataState().reachable).toBe(true)
  })

  it('the import rows carry the owner fields only', () => {
    const rows = ownerRowsFromJobs([{ ...A, notes: 'n', status: 'saved', description: 'ad text', matchScore: 70 }, B])
    expect(rows).toEqual([{ key: KA, jobId: 'a', notes: 'n' }])
  })
})
