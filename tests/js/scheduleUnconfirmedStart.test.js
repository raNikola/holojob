// A start that does not confirm in time (504) is not "not started": the run may be running. The occurrence keeps the run's id, and a skip is written only when the
// process ends without ever writing a record. No process and no real data: a fake child and a temp analytics folder.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRescrape, whenIdle } from '../../scripts/run-rescrape.js'
import { createStarter } from '../../scripts/schedule-start.js'

let dir
let previous
beforeEach(() => {
  previous = process.env.HOLOJOB_ANALYTICS_DIR
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-unconfirmed-'))
  fs.mkdirSync(path.join(dir, 'runs'), { recursive: true })
  process.env.HOLOJOB_ANALYTICS_DIR = dir
})
afterEach(() => {
  if (previous === undefined) delete process.env.HOLOJOB_ANALYTICS_DIR
  else process.env.HOLOJOB_ANALYTICS_DIR = previous
  fs.rmSync(dir, { recursive: true, force: true })
})

async function unconfirmed() {
  const child = new EventEmitter()
  child.pid = 1
  const ended = []
  const answer = await startRescrape({ mode: 'expiry' }, { reconcile: async () => ({ busy: false }), spawnFn: () => child, startWaitMs: 1, onNoRecord: (why) => ended.push(why) })
  return { child, ended, answer }
}

describe('a start that does not confirm', () => {
  it('answers with the run id, and reports nothing when the record appears later', async () => {
    const { child, ended, answer } = await unconfirmed()
    expect(answer.status).toBe(504)
    fs.writeFileSync(path.join(dir, 'runs', `20261219T070000Z-${answer.body.runId}.json`), '{}')
    child.emit('exit', 0)
    await whenIdle()
    expect(ended).toEqual([])
  })

  it('reports the process that ended without a record, with a held lock told apart', async () => {
    for (const [code, why] of [[1, 'failed'], [75, 'locked']]) {
      const { child, ended } = await unconfirmed()
      child.emit('exit', code)
      await whenIdle()
      expect(ended).toEqual([why])
    }
  })

  it('counts as this occurrence\'s run for the scheduler, and only a process without a record becomes a skip under the same id', async () => {
    const skips = []
    let options
    const starter = createStarter({
      start: async (_body, given) => { options = given; return { status: 504, body: { ok: false, error: 'no_answer', runId: 'abc123' } } },
      skipRecord: async (args) => { skips.push(args); return 0 },
      active: () => null,
    })
    const result = await starter({ id: 'a', actions: ['expiry'], freeOnlyWhenBudgetUsed: true }, { scheduledAt: '2026-12-19T07:00:00.000Z' })
    expect(result).toEqual({ outcome: 'started', runId: 'abc123' })
    expect(skips).toEqual([])
    await options.onNoRecord('failed')
    expect(skips).toMatchObject([{ runId: 'abc123', reason: 'not_started', mode: 'expiry' }])
  })
})
