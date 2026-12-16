// The legacy browser path for statuses and Keep may be removed only when nothing is left in the browser that the server does not hold. "Nothing left" is the dry run
// of the import showing 0 to add and no conflict (a conflict is a browser value the server contradicts: the server wins and the browser's value would be lost on removal).
// Checked on both stores (the JSON file and the table as master), through the real import, with a Saved, a Rejected, a Keep, a Saved + Keep, a not-worked and a
// legacy Applied row. Temp roots only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { applyImport, loadState, patchState, previewImport } from '../../../scripts/job-state-store.js'
import { hasUnmigratedApplied } from '../../../src/modules/applications/appliedFilter.js'
import { tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

const key = (n) => `url:https://acme.example/${n}`
const now = () => new Date(Date.UTC(2026, 11, 16, 10, 0, 0))
const BROWSER = [
  { jobId: 'j1', key: key(1), status: 'saved', keep: false },
  { jobId: 'j2', key: key(2), status: 'rejected', keep: false },
  { jobId: 'j3', key: key(3), status: 'new', keep: true },
  { jobId: 'j4', key: key(4), status: 'saved', keep: true },
  { jobId: 'j5', key: key(5), status: 'new', keep: false }, // not worked: nothing to carry
  { jobId: 'j6', key: key(6), status: 'applied_manually', keep: false }, // the application tracker's business
]
const roots = {
  json: () => tempDir('legacy-json-'),
  table: () => {
    const root = tempDir('legacy-db-')
    connect(path.join(root, 'data', 'db', 'holojob.db')).close()
    fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
    fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({ job_state: 'sqlite' }))
    return root
  },
}
const left = (root) => { const p = previewImport(root, { rows: BROWSER }); return { toAdd: p.counts.toAdd, conflicts: p.conflicts.length, sha: p.previewSha } }

describe.each(Object.entries(roots))('statuses and Keep, %s store', (_name, makeRoot) => {
  it('is incomplete before the import, complete after it, and every browser value is then on the server', async () => {
    const root = makeRoot()
    const before = previewImport(root, { rows: BROWSER })
    expect(before.counts).toMatchObject({ toAdd: 4, appliedInBrowser: 1, ignored: 2 })
    await applyImport(root, { rows: BROWSER, confirm: true, previewSha: before.previewSha }, { now })
    expect(left(root)).toMatchObject({ toAdd: 0, conflicts: 0 })
    const { doc } = loadState(root)
    for (const row of BROWSER.filter((r) => r.status !== 'applied_manually' && (r.status !== 'new' || r.keep))) {
      expect(doc.jobs[row.key], row.jobId).toMatchObject({ status: row.status, keep: row.keep })
    }
    expect(doc.jobs[key(6)]).toBeUndefined() // Applied is the tracker's, never a status
    expect(doc.jobs[key(5)]).toBeUndefined()
  })

  it('a server value that contradicts the browser is a conflict, so the legacy path is not yet removable, and nothing is silently lost', async () => {
    const root = makeRoot()
    await patchState(root, { key: key(1), jobId: 'j1', patch: { status: 'rejected' } }, { now }) // the server says Rejected, the browser says Saved
    const preview = previewImport(root, { rows: BROWSER })
    expect(preview.conflicts).toEqual([{ jobId: 'j1', fields: ['status'], kept: 'server' }])
    await applyImport(root, { rows: BROWSER, confirm: true, previewSha: preview.previewSha }, { now })
    expect(loadState(root).doc.jobs[key(1)].status).toBe('rejected') // the server's value stands
    expect(left(root).conflicts).toBe(1) // still reported: the owner decides before the browser copy is removed
  })

  it('a second import adds nothing (idempotent) and a browser that holds nothing is complete at once', async () => {
    const root = makeRoot()
    const first = previewImport(root, { rows: BROWSER })
    await applyImport(root, { rows: BROWSER, confirm: true, previewSha: first.previewSha }, { now })
    const second = previewImport(root, { rows: BROWSER })
    expect((await applyImport(root, { rows: BROWSER, confirm: true, previewSha: second.previewSha }, { now })).changed).toBe(false)
    expect(left(makeRoot())).toMatchObject({ toAdd: 4 })
    expect(previewImport(makeRoot(), { rows: [] }).counts.toAdd).toBe(0)
  })
})

describe('legacy Applied', () => {
  it('is complete when no ad is applied_manually without an application in the store', () => {
    const jobs = [{ jobId: 'j6', status: 'applied_manually' }, { jobId: 'j7', status: 'saved' }]
    expect(hasUnmigratedApplied(jobs, { applications: {} })).toBe(true)
    expect(hasUnmigratedApplied(jobs, { applications: { a1: { posting: { jobId: 'j6' } } } })).toBe(false) // a voided one counts as known too: the store decides
  })
})
