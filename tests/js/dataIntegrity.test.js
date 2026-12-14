import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleJobStateRequest } from '../../scripts/job-state-store.js'
import { setSignalSink } from '../../scripts/signal-log.js'
import { SaveRefused } from '../../scripts/save-guard.js'
import { writeIntelligenceFile } from '../../scripts/save-intelligence.js'

// Owner brief 2026-12-14: rapid clicks on different ads must both land, the same ad changed elsewhere must still be caught, and the
// intelligence file is replaced whole or not at all. Temp directories only: nothing here reads or writes the real data folder.
let root
let server
let url

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-integrity-'))
  setSignalSink(() => {})
  server = http.createServer(async (req, res) => {
    if (!(await handleJobStateRequest(req, res, req.url.split('?')[0], { root }))) { res.statusCode = 404; res.end('{}') }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}/api/jobs/state`
})

afterEach(async () => {
  vi.restoreAllMocks()
  setSignalSink()
  await new Promise((r) => server.close(r))
  fs.rmSync(root, { recursive: true, force: true })
})

const post = (route, body) => fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const A = { key: 'url:https://example.com/a', jobId: 'jobA' }
const B = { key: 'url:https://example.com/b', jobId: 'jobB' }
const stored = async () => (await (await fetch(url)).json()).doc.jobs

describe('per-ad writes through the real route', () => {
  it('two clicks on different ads, both sent against the file as it was before either, both land', async () => {
    const [first, second] = await Promise.all([
      post(url, { ...A, patch: { status: 'saved' }, baseEntry: null }),
      post(url, { ...B, patch: { status: 'rejected' }, baseEntry: null }),
    ])
    expect([first.status, second.status]).toEqual([200, 200])
    const jobs = await stored()
    expect(jobs[A.key].status).toBe('saved')
    expect(jobs[B.key].status).toBe('rejected')
  })

  it('a change to the same ad from another tab is refused, and the refusal names the current entry', async () => {
    await post(url, { ...A, patch: { status: 'saved' }, baseEntry: null })
    const seenByThisTab = (await stored())[A.key]
    await post(url, { ...A, patch: { keep: true }, baseEntry: seenByThisTab }) // the other tab
    const late = await post(url, { ...A, patch: { status: 'rejected' }, baseEntry: seenByThisTab })
    expect(late.status).toBe(409)
    expect((await late.json()).current.entry).toMatchObject({ status: 'saved', keep: true })
    expect((await stored())[A.key]).toMatchObject({ status: 'saved', keep: true })
  })

  it('a batch refuses only when one of its own ads changed, and then writes none of them', async () => {
    await post(url, { ...A, patch: { status: 'saved' }, baseEntry: null })
    const blocked = await post(`${url}/batch`, { items: [{ ...B, base: null }, { ...A, base: null }], patch: { status: 'rejected' } })
    expect(blocked.status).toBe(409)
    expect((await stored())[B.key]).toBeUndefined()
    const fine = await post(`${url}/batch`, { items: [{ ...B, base: null }], patch: { status: 'rejected' } })
    expect(fine.status).toBe(200)
  })
})

describe('the intelligence file', () => {
  const filled = (extra = {}) => ({
    meta: { generatedAt: '2026-12-01T00:00:00Z' }, languages: ['English'], roleFamily: 'product',
    roleStrategy: { primaryTargetRoles: ['Product Manager'] }, ...extra,
  })
  let file
  const opts = () => ({ dataRoot: path.join(root, 'data') })
  beforeEach(() => { file = path.join(root, 'data/intelligence/candidate-intelligence.json') })

  it('an interrupted write leaves the old file whole and no temp file behind', () => {
    writeIntelligenceFile(filled(), file, opts())
    const before = fs.readFileSync(file)
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('power cut') })
    expect(() => writeIntelligenceFile(filled({ roleFamily: 'engineering' }), file, opts())).toThrow('power cut')
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('a copy with the same content writes nothing and makes no backup', () => {
    expect(writeIntelligenceFile(filled(), file, opts())).toBe(true)
    const stat = fs.statSync(file)
    const backups = fs.existsSync(path.join(root, 'data/backups')) ? fs.readdirSync(path.join(root, 'data/backups', 'auto', 'candidate-intelligence.json')) : []
    const write = vi.spyOn(fs, 'renameSync')
    expect(writeIntelligenceFile(filled(), file, opts())).toBe(false)
    expect(write).not.toHaveBeenCalled()
    expect(fs.statSync(file).mtimeMs).toBe(stat.mtimeMs)
    const after = fs.existsSync(path.join(root, 'data/backups')) ? fs.readdirSync(path.join(root, 'data/backups', 'auto', 'candidate-intelligence.json')) : []
    expect(after).toEqual(backups)
  })

  it('a stale browser copy that would empty the owner settings is still refused by the save guard, and the file stays', () => {
    const server = filled({
      roleStrategy: { primaryTargetRoles: ['PM'], secondaryTargetRoles: ['TPM'], stretchRoles: ['Head of Product'] },
      searchStrategy: { jobSpySearchTerms: ['product manager'], locationFilters: ['Serbia'] },
    })
    writeIntelligenceFile(server, file, opts())
    const before = fs.readFileSync(file)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => writeIntelligenceFile({ meta: { generatedAt: '2026-11-01T00:00:00Z' } }, file, opts())).toThrow(SaveRefused)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it('a different copy that passes the guard is still written (no freshness check exists): documented, not fixed', () => {
    writeIntelligenceFile(filled(), file, opts())
    expect(writeIntelligenceFile(filled({ meta: { generatedAt: '2026-10-01T00:00:00Z' }, roleFamily: 'older' }), file, opts())).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).roleFamily).toBe('older')
  })
})
