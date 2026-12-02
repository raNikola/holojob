import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleJobStateRequest } from '../../scripts/job-state-store.js'
import { emitSignals, setSignalSink, statusSignals } from '../../scripts/signal-log.js'

// Owner brief 2026-12-02: Saved, Rejected and Applied are signals; Keep and the browser-state import are not. A temp root, never the real data directory.
let root
let server
let base
let seen

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-signals-'))
  seen = []
  setSignalSink((_root, events) => seen.push(...events.map(({ type, jobId, undoes }) => ({ type, jobId, ...(undoes ? { undoes } : {}) }))))
  server = http.createServer(async (req, res) => {
    if (!(await handleJobStateRequest(req, res, req.url.split('?')[0], { root }))) { res.statusCode = 404; res.end('{}') }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterEach(async () => {
  setSignalSink()
  await new Promise((r) => server.close(r))
  fs.rmSync(root, { recursive: true, force: true })
})

const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const A = { key: 'url:https://example.com/a', jobId: 'jobA' }
const B = { key: 'url:https://example.com/b', jobId: 'jobB' }

describe('user signals', () => {
  it('Saved and Rejected are recorded once per real change; the same status again is not', async () => {
    await post('/api/jobs/state', { ...A, patch: { status: 'saved' } })
    await post('/api/jobs/state', { ...A, patch: { status: 'saved' } })
    await post('/api/jobs/state', { ...B, patch: { status: 'rejected' } })
    expect(seen).toEqual([{ type: 'saved', jobId: 'jobA' }, { type: 'rejected', jobId: 'jobB' }])
  })

  it('Keep is a protection, not a signal; setting an ad back to new records an undo that names the label it takes back, once', async () => {
    await post('/api/jobs/state', { ...A, patch: { keep: true } })
    expect(seen).toEqual([])
    await post('/api/jobs/state', { ...A, patch: { status: 'saved' } })
    seen.length = 0
    await post('/api/jobs/state', { ...A, patch: { status: 'new' } })
    await post('/api/jobs/state', { ...A, patch: { status: 'new' } })
    expect(seen).toEqual([{ type: 'undo', undoes: 'saved', jobId: 'jobA' }])
  })

  it('a batch records only the ads whose status really changed', async () => {
    await post('/api/jobs/state', { ...A, patch: { status: 'rejected' } })
    seen.length = 0
    await post('/api/jobs/state/batch', { items: [A, B], patch: { status: 'rejected' } })
    expect(seen).toEqual([{ type: 'rejected', jobId: 'jobB' }])
  })

  it('a refused write records nothing, and the browser-state import records nothing', async () => {
    expect((await post('/api/jobs/state', { ...A, patch: { status: 'applied_manually' } })).status).toBe(400)
    const rows = [{ ...A, status: 'saved', keep: false }]
    const preview = await (await post('/api/jobs/state/import/preview', { rows })).json()
    await post('/api/jobs/state/import', { rows, confirm: true, previewSha: preview.previewSha })
    expect(seen).toEqual([])
  })

  it('the pure helpers: only moves into saved or rejected, and a failing sink never throws', () => {
    expect(statusSignals({ k: { status: 'saved', jobId: 'x' } }, { k: { status: 'rejected', jobId: 'x' }, m: { status: 'new', jobId: 'y' } })).toEqual([{ type: 'rejected', jobId: 'x' }])
    expect(statusSignals({ k: { status: 'rejected', jobId: 'x' } }, { k: { status: 'new', jobId: 'x' } })).toEqual([{ type: 'undo', undoes: 'rejected', jobId: 'x' }])
    setSignalSink(() => { throw new Error('boom') })
    expect(() => emitSignals(root, [{ type: 'saved', jobId: 'x' }])).not.toThrow()
    expect(() => emitSignals(root, [{ type: 'keep', jobId: 'x' }, { type: 'saved' }])).not.toThrow()
  })
})
