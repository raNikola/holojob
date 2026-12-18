import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyImport, assertUnionOnly, exportBrowserState, loadState, mergeStateFromBackup, patchState, patchStateBatch, previewImport,
} from '../../scripts/job-state-store.js'
import { exportProtectIds, protectedJobIds } from '../../scripts/export-protect-ids.js'

let root
let tick
const now = () => new Date(Date.UTC(2026, 10, 9, 10, 0, tick++))
const stateFile = () => path.join(root, 'data/jobs/job-state.json')
const stored = () => JSON.stringify(loadState(root))
const untouched = () => expect(loadState(root).doc.jobs).toEqual({})
const row = (n, extra = {}) => ({ jobId: `job${n}`, key: `url:https://acme.example/${n}`, status: 'new', keep: false, ...extra })
const KEPT = row(1, { keep: true })
const SAVED = row(2, { status: 'saved' })

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobstate-'))
  tick = 0
})

describe('batch status write', () => {
  const items = [1, 2, 3].map((n) => ({ key: row(n).key, jobId: `job${n}` }))

  it('writes many ads in one write, keeps Keep and earlier entries, and a no-op batch writes nothing', async () => {
    await patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: true } }, { now })
    const out = await patchStateBatch(root, { items, patch: { status: 'rejected' } }, { now })
    expect(out.changed).toBe(3)
    const { doc } = loadState(root)
    expect(Object.values(doc.jobs).map((e) => e.status)).toEqual(['rejected', 'rejected', 'rejected'])
    expect(doc.jobs[KEPT.key].keep).toBe(true)
    const before = stored()
    expect((await patchStateBatch(root, { items, patch: { status: 'rejected' } }, { now })).changed).toBe(0)
    expect(stored()).toEqual(before)
  })

  it('a bad item, a repeated ad, a keep patch or applied_manually writes nothing; a stale base answers 409', async () => {
    for (const body of [
      { items: [...items, { key: 'nope', jobId: 'job9' }], patch: { status: 'saved' } },
      { items: [items[0], items[0]], patch: { status: 'saved' } },
      { items, patch: { keep: true } },
      { items, patch: { status: 'applied_manually' } },
      { items: [], patch: { status: 'saved' } },
    ]) await expect(patchStateBatch(root, body, { now })).rejects.toMatchObject({ status: 400 })
    untouched()
    await patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: true } }, { now })
    await expect(patchStateBatch(root, { items: items.map((i) => ({ ...i, base: null })), patch: { status: 'saved' } }, { now })).rejects.toMatchObject({ status: 409 })
  })
})

describe('single-entry writes', () => {
  it('merges status and keep, keeps the database private, and a changed entry answers 409 without writing', async () => {
    const first = await patchState(root, { key: KEPT.key, jobId: KEPT.jobId, patch: { keep: true } }, { now })
    expect(first.entry).toMatchObject({ status: 'new', keep: true })
    expect(fs.statSync(path.join(root, 'data/db/holojob.db')).mode & 0o777).toBe(0o600)
    expect(fs.existsSync(stateFile())).toBe(false)
    const bytes = stored()
    await expect(patchState(root, { key: SAVED.key, jobId: SAVED.jobId, patch: { status: 'saved' }, baseEntry: { jobId: SAVED.jobId, status: 'rejected', statusAt: null, keep: false } }, { now }))
      .rejects.toMatchObject({ status: 409, extra: { code: 'stale' } })
    expect(stored()).toEqual(bytes)
    const ok = await patchState(root, { key: SAVED.key, jobId: SAVED.jobId, patch: { status: 'saved' }, baseEntry: null }, { now })
    expect(ok.entry.statusAt).not.toBeNull()
  })

  it('refuses applied_manually, unknown fields and bad keys; a no-op write writes nothing', async () => {
    for (const body of [
      { key: KEPT.key, jobId: 'job1', patch: { status: 'applied_manually' } },
      { key: KEPT.key, jobId: 'job1', patch: { notes: 'x' } },
      { key: 'nope', jobId: 'job1', patch: { keep: true } },
      { key: KEPT.key, jobId: 'bad id', patch: { keep: true } },
      { key: KEPT.key, jobId: 'job1', patch: {} },
    ]) await expect(patchState(root, body, { now })).rejects.toMatchObject({ status: 400 })
    untouched()
    await patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: true } }, { now })
    const before = stored()
    const again = await patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: true } }, { now })
    expect(again.changed).toBe(false)
    expect(stored()).toEqual(before)
  })

  it('refuses to write over a database it cannot read, and leaves it as it is', async () => {
    const file = path.join(root, 'data/db/holojob.db')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.mkdirSync(path.join(root, 'data/config'), { recursive: true })
    fs.writeFileSync(path.join(root, 'data/config/storage.json'), JSON.stringify({ job_state: 'sqlite' }))
    const damaged = 'not a database '.repeat(400)
    fs.writeFileSync(file, damaged) // before anything opens it
    await expect(patchState(root, { key: SAVED.key, jobId: 'job2', patch: { keep: true } }, { now })).rejects.toThrow()
    expect(fs.readFileSync(file, 'utf-8')).toBe(damaged)
  })

  it('stage 7: a job-state.json that was never cut over is refused, neither read nor written', async () => {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true })
    fs.writeFileSync(stateFile(), '{"version":1,"jobs":{}}')
    await expect(patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: true } }, { now })).rejects.toThrow(/cutover job_state/)
    expect(() => loadState(root)).toThrow(/cutover job_state/)
    expect(fs.readFileSync(stateFile(), 'utf-8')).toBe('{"version":1,"jobs":{}}')
  })
})

describe('browser state export and the union import', () => {
  const rows = [KEPT, SAVED, row(3), row(4, { status: 'applied_manually' }), { ...row(5), jobId: 'bad id' }]

  it('exports ids and flags only, privately, and counts what it dropped', () => {
    const out = exportBrowserState(root, { rows: [{ ...KEPT, title: 'Secret title', notes: 'private' }, ...rows.slice(1)] }, { now })
    const text = fs.readFileSync(path.join(root, out.path), 'utf-8')
    expect(out.rows).toBe(4)
    expect(out.invalid).toBe(1)
    expect(text).not.toMatch(/Secret|private|title|notes/)
    expect(fs.statSync(path.join(root, out.path)).mode & 0o777).toBe(0o600)
  })

  it('preview writes nothing and the plan balances', () => {
    const plan = previewImport(root, { rows })
    expect(plan.counts).toMatchObject({ scanned: 4, ignored: 2, appliedInBrowser: 1, toAdd: 2, alreadyThere: 0, conflicts: 0 })
    expect(plan.invalid).toBe(1)
    untouched()
    expect(fs.existsSync(path.join(root, 'data/backups'))).toBe(false)
  })

  it('apply needs confirm and the preview hash; a changed server state invalidates the preview', async () => {
    const { previewSha } = previewImport(root, { rows })
    await expect(applyImport(root, { rows, previewSha })).rejects.toThrow(/confirm/)
    await expect(applyImport(root, { rows, confirm: true, previewSha: 'x' })).rejects.toThrow(/previewSha/)
    await patchState(root, { key: row(9).key, jobId: 'job9', patch: { keep: true } }, { now })
    await expect(applyImport(root, { rows, confirm: true, previewSha })).rejects.toThrow(/previewSha/)
    expect(Object.keys(loadState(root).doc.jobs)).toEqual([row(9).key])
  })

  it('writes the union with no backup of its own, never changes or deletes a server entry, lists conflicts, and is idempotent', async () => {
    await patchState(root, { key: SAVED.key, jobId: SAVED.jobId, patch: { status: 'rejected' } }, { now }) // the server disagrees with the browser
    await patchState(root, { key: row(9).key, jobId: 'job9', patch: { keep: true } }, { now }) // a server-only entry
    const before = loadState(root).doc
    const { previewSha, conflicts } = previewImport(root, { rows })
    expect(conflicts).toEqual([{ jobId: 'job2', fields: ['status'], kept: 'server' }])
    const done = await applyImport(root, { rows, confirm: true, previewSha }, { now })
    expect(done.changed).toBe(true)
    const after = loadState(root).doc
    assertUnionOnly(before, after)
    expect(after.jobs[SAVED.key].status).toBe('rejected')
    expect(after.jobs[row(9).key]).toEqual(before.jobs[row(9).key])
    expect(after.jobs[KEPT.key]).toMatchObject({ jobId: 'job1', keep: true })
    expect(after.jobs[row(3).key]).toBeUndefined() // new and not kept: nothing to carry
    expect(done.backupPath).toBeUndefined()
    expect(fs.existsSync(path.join(root, 'data/backups'))).toBe(false)

    const second = previewImport(root, { rows })
    expect(second.counts.toAdd).toBe(0)
    const bytes = stored()
    expect((await applyImport(root, { rows, confirm: true, previewSha: second.previewSha }, { now })).changed).toBe(false)
    expect(stored()).toEqual(bytes)
  })

  it('assertUnionOnly rejects a changed or missing entry', () => {
    const prev = { jobs: { a: { jobId: 'j', status: 'new', statusAt: null, keep: true } } }
    expect(() => assertUnionOnly(prev, { jobs: {} })).toThrow(/union/)
    expect(() => assertUnionOnly(prev, { jobs: { a: { ...prev.jobs.a, keep: false } } })).toThrow(/union/)
    expect(() => assertUnionOnly(prev, { jobs: { ...prev.jobs, b: {} } })).not.toThrow()
  })
})

describe('restore and the prune id export', () => {
  it('a restored job-state adds missing keys and never replaces a live entry', async () => {
    await patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: false } }, { now })
    const archived = { version: 1, updatedAt: null, jobs: {
      [KEPT.key]: { jobId: 'job1', status: 'saved', statusAt: null, keep: true },
      [SAVED.key]: { jobId: 'job2', status: 'saved', statusAt: null, keep: false },
    } }
    expect(mergeStateFromBackup(root, Buffer.from(JSON.stringify(archived)), { now })).toEqual({ added: 1, kept: 1 })
    const doc = loadState(root).doc
    expect(doc.jobs[KEPT.key]).toMatchObject({ status: 'new', keep: false })
    expect(doc.jobs[SAVED.key].status).toBe('saved')
    expect(mergeStateFromBackup(root, Buffer.from('nope'))).toEqual({ refused: 'not valid JSON' })
  })

  it('exports ids of kept or acted-on entries only, privately', async () => {
    await patchState(root, { key: KEPT.key, jobId: 'job1', patch: { keep: true } }, { now })
    await patchState(root, { key: SAVED.key, jobId: 'job2', patch: { status: 'saved' } }, { now })
    await patchState(root, { key: row(3).key, jobId: 'job3', patch: { status: 'new' } }, { now })
    expect(protectedJobIds(loadState(root).doc)).toEqual(['job1', 'job2'])
    const out = path.join(root, 'out/protect.txt')
    expect(exportProtectIds(root, out)).toBe(2)
    expect(fs.readFileSync(out, 'utf-8')).toBe('job1\njob2\n')
    expect(fs.statSync(out).mode & 0o777).toBe(0o600)
  })
})
