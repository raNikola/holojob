// TD-02: the owner's per-ad data on the server. Per-ad compare-and-set, the off switch, the one-time import (preview writes nothing, a conflict is never overwritten silently, the
// answer says whether it is verified), and that no owner field is ever stored elsewhere than this table. Temp folders only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyOwnerImport, loadOwnerData, OwnerDataError, patchOwnerData, previewOwnerImport, removeOwnerData } from '../../../scripts/ad-owner-store.js'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

const K1 = 'url:https://x.example/1'
const K2 = 'url:https://x.example/2'
const now = () => new Date('2026-12-16T10:00:00.000Z')

function makeRoot({ enabled = true } = {}) {
  const root = tempDir('owner-data-')
  const data = path.join(root, 'data')
  connect(path.join(data, 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(data, 'config'), { recursive: true })
  if (enabled) fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ ad_owner_data: 'sqlite' }))
  return root
}
const rejects = async (promiseOrFn, status, code) => {
  let error
  try { await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn) } catch (e) { error = e }
  expect(error, 'expected a refusal').toBeInstanceOf(OwnerDataError)
  expect(error.status).toBe(status)
  if (code) expect(error.extra.code).toBe(code)
  return error
}

describe('per-ad writes', () => {
  it('stores one ad, compares and sets on rev, removes a field with null, and never touches another ad', async () => {
    const root = makeRoot()
    const first = await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'call on Monday', extraLinks: ['https://a.example'] }, baseRev: null }, { now })
    expect(first).toMatchObject({ changed: true, rev: 0 })
    await patchOwnerData(root, { key: K2, jobId: 'j2', patch: { notes: 'other' }, baseRev: null }, { now })
    const second = await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { outreach: { sent: 2 } }, baseRev: 0 }, { now })
    expect(second.rev).toBe(1)
    const rows = loadOwnerData(root).rows
    expect(rows[K1]).toMatchObject({ jobId: 'j1', rev: 1, notes: 'call on Monday', extraLinks: ['https://a.example'], outreach: { sent: 2 } })
    expect(rows[K2].rev).toBe(0) // not touched
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: null }, baseRev: 1 }, { now })
    expect('notes' in loadOwnerData(root).rows[K1]).toBe(false)
    // no change writes nothing
    expect((await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { outreach: { sent: 2 } }, baseRev: 2 }, { now })).changed).toBe(false)
    expect(loadOwnerData(root).rows[K1].rev).toBe(2)
  })

  it('refuses a write made from an old copy (409 stale, with the current row) and writes nothing', async () => {
    const root = makeRoot()
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'a' }, baseRev: null }, { now })
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'b' }, baseRev: 0 }, { now })
    const error = await rejects(() => patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'from a stale tab' }, baseRev: 0 }, { now }), 409, 'stale')
    expect(error.extra.current).toMatchObject({ rev: 1, notes: 'b' })
    expect(loadOwnerData(root).rows[K1].notes).toBe('b')
    await rejects(() => patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'x' }, baseRev: null }, { now }), 409, 'stale') // "I saw none" is stale too once a row exists
  })

  it('refuses what is not an owner field, a bad shape, an oversize value, and a missing baseRev', async () => {
    const root = makeRoot()
    const base = { key: K1, jobId: 'j1', baseRev: null }
    await rejects(() => patchOwnerData(root, { ...base, patch: { status: 'saved' } }, { now }), 400) // status is job_state's
    await rejects(() => patchOwnerData(root, { ...base, patch: { applicationTracking: {} } }, { now }), 400) // the tracker's
    await rejects(() => patchOwnerData(root, { ...base, patch: { notes: 5 } }, { now }), 400)
    await rejects(() => patchOwnerData(root, { ...base, patch: { notes: 'x'.repeat(60_000) } }, { now }), 413)
    await rejects(() => patchOwnerData(root, { key: 'nope', jobId: 'j1', patch: { notes: 'a' }, baseRev: null }, { now }), 400)
    await rejects(() => patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'a' } }, { now }), 400)
    expect(loadOwnerData(root).count).toBe(0)
  })

  it('is on without any flag: a fresh install writes to its database from the start', async () => {
    const root = makeRoot({ enabled: false })
    fs.rmSync(path.join(root, 'data/db'), { recursive: true, force: true }) // nothing at all yet
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'a' }, baseRev: null }, { now })
    expect(loadOwnerData(root)).toMatchObject({ enabled: true, count: 1 })
  })

  it('is off in the demo: nothing is read or written, and the answer says so', async () => {
    vi.stubEnv('DEMO_MODE', '1')
    const root = makeRoot({ enabled: false })
    expect(loadOwnerData(root)).toEqual({ enabled: false, count: 0, rows: {}, revision: 'off' })
    await rejects(() => patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'a' }, baseRev: null }, { now }), 409, 'not_enabled')
    await rejects(() => previewOwnerImport(root, { rows: [] }), 409, 'not_enabled')
    vi.unstubAllEnvs()
  })

  it('removes the row of a deleted ad and only that one', async () => {
    const root = makeRoot()
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'a' }, baseRev: null }, { now })
    await patchOwnerData(root, { key: K2, jobId: 'j2', patch: { notes: 'b' }, baseRev: null }, { now })
    expect(await removeOwnerData(root, 'j1')).toEqual({ removed: 1 })
    expect(Object.keys(loadOwnerData(root).rows)).toEqual([K2])
  })
})

describe('the one-time import of the browser copy', () => {
  const browser = [
    { key: K1, jobId: 'j1', notes: 'mine', outreach: { sent: 1 } },
    { key: K2, jobId: 'j2', notes: 'browser note', status: 'saved' },
    { key: 'url:https://x.example/3', jobId: 'j3' }, // no owner data: nothing to move
    { key: 'bad', jobId: 'j4', notes: 'x' }, // invalid: counted, never stored
  ]

  it('previews with counts only and writes nothing', async () => {
    const root = makeRoot()
    const preview = previewOwnerImport(root, { rows: browser })
    expect(preview).toMatchObject({ dryRun: true, invalid: 1, counts: { withOwnerData: 2, toAdd: 2, alreadyThere: 0, conflicts: 0 } })
    expect(JSON.stringify(preview)).not.toContain('browser note') // no field value in the answer
    expect(loadOwnerData(root).count).toBe(0)
  })

  it('needs confirm and the preview hash, adds per ad, is idempotent, and reports verified', async () => {
    const root = makeRoot()
    const { previewSha } = previewOwnerImport(root, { rows: browser.slice(0, 3) })
    await rejects(() => applyOwnerImport(root, { rows: browser.slice(0, 3), previewSha }, { now }), 409)
    await rejects(() => applyOwnerImport(root, { rows: browser.slice(0, 3), confirm: true, previewSha: 'wrong' }, { now }), 409, 'stale_preview')
    const done = await applyOwnerImport(root, { rows: browser.slice(0, 3), confirm: true, previewSha }, { now })
    expect(done).toMatchObject({ changed: true, written: 2, verified: true, unresolvedConflicts: 0, verifiedAds: 2, counts: { toAdd: 2 } })
    expect(loadOwnerData(root).rows[K2]).toMatchObject({ notes: 'browser note' })
    expect('status' in loadOwnerData(root).rows[K2]).toBe(false) // a status is job_state's, never copied here
    // the same import again changes nothing
    const again = previewOwnerImport(root, { rows: browser.slice(0, 3) })
    expect(again.counts).toMatchObject({ toAdd: 0, alreadyThere: 2, conflicts: 0 })
    const second = await applyOwnerImport(root, { rows: browser.slice(0, 3), confirm: true, previewSha: again.previewSha }, { now })
    expect(second).toMatchObject({ changed: false, written: 0, verified: true })
  })

  it('never overwrites a server row that differs: it is a conflict, unverified until the owner resolves it, and the server row stays', async () => {
    const root = makeRoot()
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'newer on the server' }, baseRev: null }, { now })
    const preview = previewOwnerImport(root, { rows: browser.slice(0, 2) })
    expect(preview.counts).toMatchObject({ toAdd: 1, conflicts: 1 })
    expect(preview.conflicts).toEqual([{ jobId: 'j1', fields: ['notes'] }]) // the outreach the server lacks is added, not contested
    const first = await applyOwnerImport(root, { rows: browser.slice(0, 2), confirm: true, previewSha: preview.previewSha }, { now })
    expect(first).toMatchObject({ verified: false, unresolvedConflicts: 1, written: 2 })
    expect(loadOwnerData(root).rows[K1].outreach).toEqual({ sent: 1 }) // the field the server lacked
    expect(loadOwnerData(root).rows[K1].notes).toBe('newer on the server') // kept
    const kept = await applyOwnerImport(root, { rows: browser.slice(0, 2), confirm: true, previewSha: previewOwnerImport(root, { rows: browser.slice(0, 2) }).previewSha, resolutions: { [K1]: 'server' } }, { now })
    expect(kept).toMatchObject({ verified: true, resolved: { server: 1, browser: 0 } })
    expect(loadOwnerData(root).rows[K1].notes).toBe('newer on the server')
    const chosen = await applyOwnerImport(root, { rows: browser.slice(0, 2), confirm: true, previewSha: previewOwnerImport(root, { rows: browser.slice(0, 2) }).previewSha, resolutions: { [K1]: 'browser' } }, { now })
    expect(chosen).toMatchObject({ verified: true, resolved: { browser: 1, server: 0 } })
    expect(loadOwnerData(root).rows[K1]).toMatchObject({ notes: 'mine', outreach: { sent: 1 } })
  })

  it('refuses a preview that is out of date: a server write after the preview is never lost under the import', async () => {
    const root = makeRoot()
    const preview = previewOwnerImport(root, { rows: browser.slice(0, 2) })
    await patchOwnerData(root, { key: K1, jobId: 'j1', patch: { notes: 'written meanwhile' }, baseRev: null }, { now })
    await rejects(() => applyOwnerImport(root, { rows: browser.slice(0, 2), confirm: true, previewSha: preview.previewSha, resolutions: { [K1]: 'browser' } }, { now }), 409, 'stale_preview')
    expect(loadOwnerData(root).rows[K1].notes).toBe('written meanwhile')
  })
})
