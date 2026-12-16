// TD-02 (owner decision 2026-12-16): the browser holds no business data of its own. Clearing all of its storage loses nothing, and what it does keep is a copy of what the
// server holds (the disposable cache). The browser talks to the REAL server store on a temp folder.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyOwnerImport, loadOwnerData, OwnerDataError, patchOwnerData, previewOwnerImport } from '../../scripts/ad-owner-store.js'
import { connect } from '../../scripts/db/connect.js'
import { closeStoreDbs } from '../../scripts/db/storage.js'
import { BROWSER_STORAGE_ALLOWLIST, TOLERATED_UNTIL_MIGRATED } from '../../src/modules/browserStorage/allowlist.js'
import { listRows } from '../../src/modules/jobs/jobListClient.js'
import { patchJob } from '../../src/modules/jobs/jobsStore.js'
import { jobMatchKey, loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { OWNER_FIELDS, failedWrites, refreshOwnerData, resetOwnerData, runOwnerImport, previewOwnerImport as clientPreview } from '../../src/modules/jobs/ownerDataClient.js'
import { tempDir } from './db/helpers.js'

vi.mock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))

const mk = (id, extra = {}) => ({ jobId: id, title: `Ad ${id}`, company: 'Acme', jobUrl: `https://x.example/${id}`, status: 'new', ...extra })
let root
let items
let down

const flush = () => new Promise((r) => setTimeout(r, 0))
function browser(map) {
  items = map
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) }, get length() { return items.size }, key: (i) => [...items.keys()][i] })
  resetOwnerData()
}

beforeEach(() => {
  root = tempDir('no-master-')
  const data = path.join(root, 'data')
  connect(path.join(data, 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(data, 'config'), { recursive: true })
  fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ ad_owner_data: 'sqlite' }))
  down = false
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null
    const reply = (status, payload) => ({ ok: status < 300, status, json: async () => structuredClone(payload) })
    if (down) throw new Error('offline')
    try {
      if (url.startsWith('/api/jobs/owner') && !url.includes('/patch') && !url.includes('/import') && !url.includes('/one')) return reply(200, { ok: true, ...loadOwnerData(root) })
      if (url === '/api/jobs/owner/patch') return reply(200, { ok: true, ...(await patchOwnerData(root, body)) })
      if (url === '/api/jobs/owner/import/preview') return reply(200, { ok: true, ...previewOwnerImport(root, body) })
      if (url === '/api/jobs/owner/import') return reply(200, { ok: true, ...(await applyOwnerImport(root, body)) })
    } catch (e) {
      if (e instanceof OwnerDataError) return reply(e.status, { error: e.message, ...e.extra })
      throw e
    }
    return reply(404, { error: 'no route' })
  }))
  browser(new Map())
  saveJobs({ meta: null, jobs: [mk('a', { notes: 'note A', outreach: { status: 'sent' } }), mk('b', { extraLinks: [{ url: 'https://l.example' }] })], filters: {}, importedAt: null })
})
afterEach(() => { closeStoreDbs(); vi.unstubAllGlobals() })

describe('the browser is not a master', () => {
  it('clearing every key of the browser loses no owner data: the server holds it all and a fresh browser shows it', async () => {
    const preview = await clientPreview(loadJobs().jobs)
    expect((await runOwnerImport(loadJobs().jobs, preview.previewSha)).verified).toBe(true)
    const onServer = JSON.stringify(loadOwnerData(root).rows)
    expect(Object.keys(loadOwnerData(root).rows)).toHaveLength(2)

    browser(new Map()) // all browser storage cleared; the marker goes with it
    expect(loadJobs().jobs).toEqual([])
    await refreshOwnerData()
    expect(JSON.stringify(loadOwnerData(root).rows)).toBe(onServer) // nothing was lost
    // the marker is gone, so a new browser first shows nothing over its (empty) cache and imports nothing by itself
    expect(loadJobs().jobs).toEqual([])
    const preview2 = await clientPreview(loadJobs().jobs)
    expect(preview2.counts.withOwnerData).toBe(0)
    // after this browser's (empty, verified) import the server's data shows on the rows the server list gives, with no stored copy
    expect((await runOwnerImport(loadJobs().jobs, preview2.previewSha)).verified).toBe(true)
    const rows = listRows([mk('a', { serverOnly: true }), mk('b', { serverOnly: true })], [])
    expect(rows.find((r) => r.jobId === 'a')).toMatchObject({ notes: 'note A', outreach: { status: 'sent' } })
    expect(rows.find((r) => r.jobId === 'b').extraLinks).toEqual([{ url: 'https://l.example' }])
  })

  it('what the browser keeps is the allowlisted keys and a copy of the server: a typed text the server did not take is in no key', async () => {
    const preview = await clientPreview(loadJobs().jobs)
    await runOwnerImport(loadJobs().jobs, preview.previewSha)
    await refreshOwnerData()
    patchJob('a', { notes: 'saved note' })
    await flush()
    down = true
    patchJob('a', { notes: 'TYPED-NOT-SAVED-9913' })
    await flush()
    expect(failedWrites()).toHaveLength(1)

    const allowed = new Set([...BROWSER_STORAGE_ALLOWLIST, ...TOLERATED_UNTIL_MIGRATED].map((e) => e.key))
    for (const key of items.keys()) expect(allowed.has(key), key).toBe(true)
    expect([...items.values()].join('\n')).not.toContain('TYPED-NOT-SAVED-9913') // memory only
    // the stored list is a copy: every owner field in it equals the server's
    const server = loadOwnerData(root).rows
    for (const job of loadJobs().jobs) {
      for (const field of OWNER_FIELDS) {
        if (job[field] !== undefined) expect(JSON.stringify(job[field]), `${job.jobId}.${field}`).toBe(JSON.stringify(server[jobMatchKey(job)]?.[field]))
      }
    }
    expect(server[jobMatchKey(mk('a'))].notes).toBe('saved note')
  })
})
