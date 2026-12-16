// TD-02, browser data safety (owner brief 2026-12-16): with the server holding the owner data, a load never overwrites, deletes or hides what only this browser holds before
// a verified import, and after it the server's value replaces the browser's only for ads the server has a row for. The browser talks to the REAL server store (temp folder).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyOwnerImport, loadOwnerData, OwnerDataError, patchOwnerData, previewOwnerImport } from '../../scripts/ad-owner-store.js'
import { connect } from '../../scripts/db/connect.js'
import { closeStoreDbs } from '../../scripts/db/storage.js'
import { jobMatchKey, loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { getOwnerDataState, ownerImportVerified, previewOwnerImport as clientPreview, refreshOwnerData, resetOwnerData, runOwnerImport } from '../../src/modules/jobs/ownerDataClient.js'
import { tempDir } from './db/helpers.js'

vi.mock('../../src/utils/apiAvailability.js', () => ({ ensureApiAvailable: async () => true }))

const mk = (id, extra = {}) => ({ jobId: id, title: `Ad ${id}`, company: 'Acme', jobUrl: `https://x.example/${id}`, status: 'new', ...extra })
const key = (id) => jobMatchKey(mk(id))
let root
let browser // the localStorage of the browser in use
let lostResponses

const flush = () => new Promise((r) => setTimeout(r, 0))

function useBrowser(items) {
  browser = items
  vi.stubGlobal('localStorage', { getItem: (k) => browser.get(k) ?? null, setItem: (k, v) => { browser.set(k, v) }, removeItem: (k) => { browser.delete(k) } })
  resetOwnerData()
}
const newBrowser = (jobs) => { useBrowser(new Map()); saveJobs({ meta: null, jobs, filters: {}, importedAt: null }) }

beforeEach(() => {
  root = tempDir('owner-import-')
  const data = path.join(root, 'data')
  connect(path.join(data, 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(data, 'config'), { recursive: true })
  fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ ad_owner_data: 'sqlite' }))
  lostResponses = 0
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null
    const reply = (status, payload) => ({ ok: status < 300, status, json: async () => payload })
    try {
      if (url === '/api/jobs/owner') return reply(200, { ok: true, ...loadOwnerData(root) })
      if (url === '/api/jobs/owner/patch') return reply(200, { ok: true, ...(await patchOwnerData(root, body)) })
      if (url === '/api/jobs/owner/import/preview') return reply(200, { ok: true, ...previewOwnerImport(root, body) })
      if (url === '/api/jobs/owner/import') {
        const result = await applyOwnerImport(root, body)
        if (lostResponses > 0) { lostResponses -= 1; throw new Error('connection lost') } // the server did the work, the answer never arrived
        return reply(200, { ok: true, ...result })
      }
    } catch (e) {
      if (e instanceof OwnerDataError) return reply(e.status, { error: e.message, ...e.extra })
      throw e
    }
    return reply(404, { error: 'no route' })
  }))
})
afterEach(() => { closeStoreDbs(); vi.unstubAllGlobals() })

const notesOf = () => Object.fromEntries(loadJobs().jobs.map((j) => [j.jobId, j.notes]))

describe('a load before a verified import never changes the browser data', () => {
  it('empty server: the browser keeps everything and the load writes nothing to the server', async () => {
    newBrowser([mk('a', { notes: 'A note', outreach: { status: 'sent' } }), mk('b', { extraLinks: [{ url: 'https://l.example' }] })])
    const before = JSON.stringify(loadJobs().jobs)
    await refreshOwnerData()
    await refreshOwnerData()
    expect(JSON.stringify(loadJobs().jobs)).toBe(before)
    expect(loadOwnerData(root).count).toBe(0)
    expect(ownerImportVerified()).toBe(false)
  })

  it('partial server: a row the server holds does not replace the browser value, and a browser-only ad is untouched', async () => {
    newBrowser([mk('a', { notes: 'browser A' }), mk('b', { notes: 'browser B', outreach: { status: 'sent' } })])
    await patchOwnerData(root, { key: key('a'), jobId: 'a', patch: { notes: 'server A', sourceUrl: 'https://s.example' }, baseRev: null })
    await refreshOwnerData()
    expect(notesOf()).toEqual({ a: 'browser A', b: 'browser B' })
    expect(loadJobs().jobs[0].sourceUrl).toBeUndefined() // nothing is laid over the cache either
    expect(loadJobs().jobs[1].outreach).toEqual({ status: 'sent' })
  })

  it('a change made before the import does not hide the rest: the dry run still finds every difference', async () => {
    newBrowser([mk('a', { notes: 'browser A', outreach: { status: 'sent' } })])
    await refreshOwnerData()
    const { patchJob } = await import('../../src/modules/jobs/jobsStore.js')
    patchJob('a', { sourceUrl: 'https://s.example' }) // writes only this field to the server
    await flush()
    const preview = await clientPreview(loadJobs().jobs)
    expect(preview.counts).toMatchObject({ withOwnerData: 1, toAdd: 1, conflicts: 0 }) // notes and outreach are still to be added
  })
})

describe('the import, and the cache after it', () => {
  it('verified import: the server value replaces the browser value only for ads with a server row; a browser-only ad is untouched', async () => {
    newBrowser([mk('a', { notes: 'browser A' }), mk('b', { notes: 'browser B' })])
    await patchOwnerData(root, { key: key('a'), jobId: 'a', patch: { notes: 'server A' }, baseRev: null })
    const preview = await clientPreview(loadJobs().jobs)
    expect(preview.counts).toMatchObject({ conflicts: 1, toAdd: 1 })
    const done = await runOwnerImport(loadJobs().jobs, preview.previewSha, { [key('a')]: 'server' })
    expect(done).toMatchObject({ verified: true })
    expect(ownerImportVerified()).toBe(true)
    expect(notesOf()).toEqual({ a: 'server A', b: 'browser B' }) // the owner chose the server's for a; b was added to the server as it was
    // after the verified import a new browser-only ad (no server row) is still untouched by a load
    saveJobs({ ...loadJobs(), jobs: [...loadJobs().jobs, mk('c', { notes: 'only here' })] })
    await refreshOwnerData()
    expect(notesOf().c).toBe('only here')
    expect(loadOwnerData(root).rows[key('c')]).toBeUndefined()
  })

  it('a conflict left unresolved is not verified: the marker is not set and the browser value stays', async () => {
    newBrowser([mk('a', { notes: 'browser A' })])
    await patchOwnerData(root, { key: key('a'), jobId: 'a', patch: { notes: 'server A' }, baseRev: null })
    const preview = await clientPreview(loadJobs().jobs)
    const done = await runOwnerImport(loadJobs().jobs, preview.previewSha, {})
    expect(done).toMatchObject({ verified: false, unresolvedConflicts: 1 })
    expect(ownerImportVerified()).toBe(false)
    expect(notesOf().a).toBe('browser A')
  })

  it('an interrupted import (the answer is lost) loses nothing; running it again is clean and creates no duplicates', async () => {
    newBrowser([mk('a', { notes: 'A' }), mk('b', { notes: 'B' })])
    const preview = await clientPreview(loadJobs().jobs)
    lostResponses = 1
    await expect(runOwnerImport(loadJobs().jobs, preview.previewSha)).rejects.toThrow()
    expect(ownerImportVerified()).toBe(false)
    expect(notesOf()).toEqual({ a: 'A', b: 'B' })
    expect(loadOwnerData(root).count).toBe(2) // the server did apply it
    const again = await clientPreview(loadJobs().jobs)
    expect(again.counts).toMatchObject({ toAdd: 0, alreadyThere: 2, conflicts: 0 })
    expect(await runOwnerImport(loadJobs().jobs, again.previewSha)).toMatchObject({ verified: true, changed: false, written: 0 })
    expect(ownerImportVerified()).toBe(true)
    expect(loadOwnerData(root).count).toBe(2)
  })

  it('a repeated import changes nothing', async () => {
    newBrowser([mk('a', { notes: 'A', outreach: { status: 'sent' } })])
    const first = await runOwnerImport(loadJobs().jobs, (await clientPreview(loadJobs().jobs)).previewSha)
    expect(first).toMatchObject({ verified: true, written: 1 })
    const snapshot = JSON.stringify(loadOwnerData(root).rows)
    const second = await runOwnerImport(loadJobs().jobs, (await clientPreview(loadJobs().jobs)).previewSha)
    expect(second).toMatchObject({ verified: true, changed: false, written: 0 })
    expect(JSON.stringify(loadOwnerData(root).rows)).toBe(snapshot)
  })

  it('two browsers with different data: no loss, no duplicates, each differing ad resolved by the owner choice', async () => {
    // browser one: ads a (notes), b (notes)
    newBrowser([mk('a', { notes: 'one A' }), mk('b', { notes: 'one B' })])
    const one = new Map(browser)
    expect(await runOwnerImport(loadJobs().jobs, (await clientPreview(loadJobs().jobs)).previewSha)).toMatchObject({ verified: true })
    const oneAfter = new Map(browser)
    // browser two: ad a differs (notes + a link), ad b differs (notes), ad c only here
    newBrowser([mk('a', { notes: 'two A', extraLinks: [{ url: 'https://two.example' }] }), mk('b', { notes: 'two B' }), mk('c', { notes: 'two C' })])
    const preview = await clientPreview(loadJobs().jobs)
    expect(preview.counts).toMatchObject({ withOwnerData: 3, toAdd: 1, conflicts: 2 }) // c is new; a.notes and b.notes differ (a's link, which the server lacks, is added with it)
    const done = await runOwnerImport(loadJobs().jobs, preview.previewSha, { [key('a')]: 'browser', [key('b')]: 'server' })
    expect(done).toMatchObject({ verified: true, resolved: { browser: 1, server: 1 } })
    const rows = loadOwnerData(root).rows
    expect(Object.keys(rows).sort()).toEqual([key('a'), key('b'), key('c')].sort()) // each ad once
    expect(rows[key('a')]).toMatchObject({ notes: 'two A', extraLinks: [{ url: 'https://two.example' }] })
    expect(rows[key('b')].notes).toBe('one B')
    expect(rows[key('c')].notes).toBe('two C')
    // browser one reloads: it was verified before, so it now follows the server for these ads, and loses nothing the server does not hold
    useBrowser(oneAfter)
    await refreshOwnerData()
    expect(notesOf()).toEqual({ a: 'two A', b: 'one B' })
    expect(one.size).toBeGreaterThan(0)
    expect(getOwnerDataState().enabled).toBe(true)
  })
})
