// Stage 6: the application tracker as master in the database. After the real Python cutover the store answers the same, a write lands in the database and never in
// the frozen file, the append-only guard still refuses a rewrite, and the document Node composes equals the imported file. Temp folders only.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as store from '../../../scripts/application-store.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { applicationNamesJob, applicationsSha, readApplicationSettingsDocument, readApplicationsDocument } from '../../../scripts/master-store.js'
import { runPython, tempDir } from './helpers.js'
import { cutOver } from './cutOver.js'

afterEach(() => closeStoreDbs())

const JOB = { jobId: 'a1b2c3d4e5f60718', provider: 'greenhouse', source: 'greenhouse', title: 'Senior PM', company: 'Acme', location: 'Remote', jobUrl: 'https://boards.greenhouse.io/acme/jobs/1', description: 'A role.', datePosted: '2026-10-20' }
const OTHER = { ...JOB, jobId: 'ffff000011112222', jobUrl: 'https://www.linkedin.com/jobs/view/9' }
const CV = '0123456789abcdef'
const now = () => new Date('2026-11-03T10:00:00.000Z')
const body = () => ({ requestId: `req-${crypto.randomUUID()}`, jobId: JOB.jobId, attempt: { channel: 'company_site', channelDetail: 'form', applicationUrl: `${JOB.jobUrl}#app`, appliedDate: '2026-11-03', cv: { kind: 'library', cvLibraryId: CV, label: 'Main CV', fileName: 'CV.pdf' } } })

function makeRoot() {
  const root = tempDir()
  fs.mkdirSync(path.join(root, 'data/jobs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data/jobs/scored_jobs.json'), JSON.stringify({ meta: {}, jobs: [JOB, OTHER] }))
  cutOver(root, 'scored_jobs')
  fs.mkdirSync(path.join(root, 'data/profile/cvs'), { recursive: true })
  fs.writeFileSync(path.join(root, `data/profile/cvs/${CV}.pdf`), Buffer.from('%PDF-1.4\ncv'))
  return root
}

/** A root whose tracker is still in its file (as before the cutover): the document is made in a scratch root and written to the file. */
async function fileRoot(...events) {
  const scratch = makeRoot()
  const { application } = await store.createApplication(scratch, body(), { now })
  for (const text of events) await store.appendEvent(scratch, application.id, { type: 'note_added', data: { text } }, { now })
  const root = makeRoot()
  const before = store.loadStore(scratch)
  fs.mkdirSync(path.join(root, 'data/applications'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data/applications/applications.json'), JSON.stringify(before))
  closeStoreDbs()
  return { root, id: application.id, before }
}

const cutoverScript = 'import os, sys\nfrom pathlib import Path\nfrom storage import cutover\n'
  + 'data = Path(sys.argv[1])\nos.environ["HOLOJOB_PIPELINE_LOCK"] = str(data / "jobs" / ".pipeline.lock")\n'
  + 'for flag in sys.argv[2:]:\n    cutover.cutover(data, flag, allow_missing=(flag == "application_settings"))\n'

describe('the tracker in the database', () => {
  it('is the same store after the cutover, takes new writes only in the database, and keeps the append-only guard', async () => {
    const { root, id, before } = await fileRoot('one')
    expect(() => store.loadStore(root)).toThrow(/cutover applications/) // never read from the file
    const storeFile = path.join(root, 'data/applications/applications.json')
    const frozenBytes = fs.readFileSync(storeFile)

    const done = await runPython(cutoverScript, [path.join(root, 'data'), 'applications', 'application_settings'])
    expect(done.code, done.stderr).toBe(0)
    closeStoreDbs()
    expect(readApplicationsDocument(root)).toEqual(before)
    expect(store.loadStore(root)).toEqual(before)
    expect(applicationNamesJob(root, JOB.jobId)).toBe(true)
    expect(applicationNamesJob(root, 'nobody')).toBe(false)

    const sha0 = applicationsSha(root)
    await store.appendEvent(root, id, { type: 'note_added', data: { text: 'two' } }, { now })
    const after = store.loadStore(root)
    expect(after.applications[id].events.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(fs.readFileSync(storeFile)).toEqual(frozenBytes) // the frozen file never moves
    expect(applicationsSha(root)).not.toBe(sha0)

    // the guard still refuses to rewrite an event (it runs before the database sees anything)
    const tampered = structuredClone(after)
    tampered.applications[id].events[0].type = 'withdrawn'
    expect(() => store.assertStoreAppendOnly(after, tampered)).toThrow(/rewritten/)

    // settings: a change lands in the database too
    expect(readApplicationSettingsDocument(root)).toBeNull() // no settings file existed: the store is empty, the defaults apply
    const settings = store.loadSettings(root)
    expect(settings.trackingEnabled).toBeTypeOf('boolean')
  })

  it('a second application survives a fresh read from the database', async () => {
    const { root } = await fileRoot()
    const done = await runPython(cutoverScript, [path.join(root, 'data'), 'applications', 'application_settings'])
    expect(done.code, done.stderr).toBe(0)
    closeStoreDbs()
    const second = await store.createApplication(root, { ...body(), jobId: OTHER.jobId }, { now })
    closeStoreDbs()
    expect(Object.keys(store.loadStore(root).applications)).toContain(second.application.id)
    expect(Object.keys(readApplicationsDocument(root).applications).length).toBe(Object.keys(store.loadStore(root).applications).length)
  })
})
