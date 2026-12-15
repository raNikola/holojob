// A write that meets another process's write lock must not park the Node event loop (owner decision 2026-12-15, B): the connection waits briefly, the rest of the wait
// is asynchronous, and the write goes through once the other write is done. Temp roots only.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs, NODE_BUSY_TIMEOUT_MS } from '../../../scripts/db/storage.js'
import { loadState, patchState } from '../../../scripts/job-state-store.js'
import { tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

describe('a Keep write while another connection holds the write lock', () => {
  it('lets the event loop run while it waits, then writes', async () => {
    const root = tempDir('busy-root-')
    const file = path.join(root, 'data', 'db', 'holojob.db')
    const holder = connect(file)
    fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
    fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({ job_state: 'sqlite' }))
    holder.exec('BEGIN IMMEDIATE')
    const HOLD_MS = 700
    let ticks = 0
    let longest = 0
    let last = performance.now()
    const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; ticks += 1 }, 10)
    const write = patchState(root, { key: 'url:https://acme.example/1', jobId: 'job1', patch: { keep: true } })
    setTimeout(() => holder.exec('COMMIT'), HOLD_MS)
    const out = await write
    clearInterval(timer)
    holder.close()
    expect(out.changed).toBe(true)
    expect(loadState(root).doc.jobs['url:https://acme.example/1'].keep).toBe(true)
    expect(ticks).toBeGreaterThan(20) // the loop kept running during the 700 ms wait
    expect(longest).toBeLessThan(NODE_BUSY_TIMEOUT_MS + 250) // no single stall near the old 30 s wait
  })
})
