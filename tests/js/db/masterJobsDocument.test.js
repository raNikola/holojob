// Stage 4a: Node composes the scored list and the hand-entered jobs from the database with its own code. This pins it to the original: after the real
// Python cutover, the document Node builds equals the file that was imported, and equals what Python itself reads back. Temp folders only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { jobsFileExists, jobsFileMtime, readJobsFile, readJobsMeta, readPaidDocument } from '../../../scripts/master-store.js'
import { runPython, tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

const scored = {
  meta: { generatedAt: '2026-12-01T00:00:00Z', jobCount: 3, discoveryRunId: 'run', aiEnrichment: { jobs: 3 } },
  jobs: [
    { jobId: 'a', title: 'A', company: 'X', description: 'text of a', llmFacts: { workMode: 'remote', _fingerprint: 'fp-a' }, tailoredAssets: { resumePath: 'r/a.pdf' }, matchScore: 71, blockedBy: [], nested: { keep: [1, 2, { z: null }] } },
    { jobId: 'b', title: 'B', company: 'Y', description: '', matchScore: null, applyRecommendation: 'Blocked' },
    { jobId: 'c', title: 'C', manualEntry: true, description: 'hand text', llmFacts: {}, keep: true, notes: 'owner note' },
  ],
}
const manual = { jobs: [{ jobId: 'c', title: 'C', description: 'hand text', manualEntry: true }, { jobId: 'd', title: 'D' }], deleted: ['gone'] }

const cutoverScript = 'import os, sys\nfrom pathlib import Path\nfrom storage import cutover\n'
  + 'data = Path(sys.argv[1])\nos.environ["HOLOJOB_PIPELINE_LOCK"] = str(data / "jobs" / ".pipeline.lock")\n'
  + 'for flag in sys.argv[2:]:\n    cutover.cutover(data, flag)\n'

async function master(files) {
  const root = tempDir()
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(data, 'jobs'), { recursive: true })
  for (const [name, doc] of Object.entries(files)) fs.writeFileSync(path.join(data, 'jobs', name), JSON.stringify(doc))
  const done = await runPython(cutoverScript, [data, ...Object.keys(files).map((n) => n.replace('.json', ''))])
  expect(done.code, done.stderr).toBe(0)
  // the frozen files must never be read: make them unreadable as JSON
  for (const name of Object.keys(files)) fs.writeFileSync(path.join(data, 'jobs', name), '{ frozen')
  return { root, data }
}

describe('the scored list and manual jobs as Node composes them from the database', () => {
  it('equals the imported file, and equals what Python reads back', async () => {
    const { root, data } = await master({ 'scored_jobs.json': scored, 'manual_jobs.json': manual })
    const file = path.join(data, 'jobs', 'scored_jobs.json')
    const manualFile = path.join(data, 'jobs', 'manual_jobs.json')
    expect(readJobsFile(file)).toEqual(scored)
    expect(readJobsFile(manualFile)).toEqual(manual)
    const back = await runPython('import json, sys\nfrom pathlib import Path\nfrom storage import master\n'
      + 'print(json.dumps([master.read_jobs_file(Path(sys.argv[1]), "scored_jobs"), master.read_jobs_file(Path(sys.argv[2]), "manual_jobs")]))', [file, manualFile])
    expect(back.code, back.stderr).toBe(0)
    expect(JSON.parse(back.stdout.trim().split('\n').pop())).toEqual([readJobsFile(file), readJobsFile(manualFile)])
    expect(root).toBeTruthy()
  })

  it('answers "is there one" and "what is its meta" without building the document, and a store with nothing in it is absent', async () => {
    const { data } = await master({ 'scored_jobs.json': scored })
    const file = path.join(data, 'jobs', 'scored_jobs.json')
    expect(jobsFileExists(file)).toBe(true)
    expect(readJobsMeta(file)).toEqual(scored.meta)
    expect(jobsFileMtime(file)).toBeGreaterThan(0)
    expect(jobsFileExists(path.join(data, 'jobs', 'manual_jobs.json'))).toBe(false) // manual_jobs is still a file here, and there is none
  })

  it('reads a plain file when the store is not master, so a scratch copy is never taken for the database', () => {
    const root = tempDir()
    fs.mkdirSync(path.join(root, 'jobs'), { recursive: true })
    const file = path.join(root, 'jobs', 'scored_jobs.json')
    fs.writeFileSync(file, JSON.stringify(scored))
    expect(readJobsFile(file)).toEqual(scored)
    expect(jobsFileExists(file)).toBe(true)
    expect(readJobsMeta(file)).toEqual(scored.meta)
  })
})

describe('a paid-answer cache as Node composes it from the database', () => {
  it('equals the imported file', async () => {
    const root = tempDir()
    const data = path.join(root, 'data')
    fs.mkdirSync(path.join(data, 'cache'), { recursive: true })
    fs.mkdirSync(path.join(data, 'jobs'), { recursive: true })
    const doc = { version: 1, promptVersion: 'p1', entries: { k1: { score: 71, raw: { nested: [1, null] } }, k2: { score: 40 } } }
    fs.writeFileSync(path.join(data, 'cache', 'jobops-fit.json'), JSON.stringify(doc))
    const done = await runPython(cutoverScript, [data, 'paid_jobops'])
    expect(done.code, done.stderr).toBe(0)
    expect(readPaidDocument(root, 'paid_jobops')).toEqual(doc)
    expect(readPaidDocument(root, 'paid_fit3')).toBeNull()
  })
})
