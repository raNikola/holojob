// The job-state store in the database (stage 2; the JSON path was removed in stage 7): it never writes the old JSON file; a flag that cannot be honoured throws; two processes never lose each other's write. Temp roots only.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs, StorageConfigError, StorageNotReady } from '../../../scripts/db/storage.js'
import {
  loadState, patchState, removeJobStateEntries, stateStamp,
} from '../../../scripts/job-state-store.js'
import { ROOT, runPython, tempDir } from './helpers.js'

afterEach(() => closeStoreDbs())

function unflaggedRoot() {
  return tempDir('js-root-')
}
function sqliteRoot() {
  const root = tempDir('db-root-')
  connect(path.join(root, 'data', 'db', 'holojob.db')).close()
  fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({ job_state: 'sqlite' }))
  return root
}
let tick = 0
const now = () => new Date(Date.UTC(2026, 11, 15, 10, 0, tick++))
const key = (n) => `url:https://acme.example/${n}`
const jsonFile = (root) => path.join(root, 'data/jobs/job-state.json')

describe('job state with the table as master', () => {
  it('names a change of the table (the list cache) and not a read', async () => {
    const root = sqliteRoot()
    const empty = stateStamp(root)
    await patchState(root, { key: key(1), jobId: 'job1', patch: { keep: true } }, { now })
    const one = stateStamp(root)
    expect(one).not.toBe(empty)
    loadState(root)
    expect(stateStamp(root)).toBe(one)
    await removeJobStateEntries(root, 'job1')
    expect(stateStamp(root)).not.toBe(one)
  })

  it('refuses to run when the flag cannot be honoured (no database, a broken flag file) and falls back to nothing', async () => {
    const root = tempDir('no-db-')
    fs.mkdirSync(path.join(root, 'data', 'config'), { recursive: true })
    fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), JSON.stringify({ job_state: 'sqlite' }))
    expect(() => loadState(root)).toThrow(StorageNotReady)
    await expect(patchState(root, { key: key(1), jobId: 'job1', patch: { keep: true } }, { now })).rejects.toThrow(StorageNotReady)
    fs.writeFileSync(path.join(root, 'data', 'config', 'storage.json'), '{broken')
    expect(() => loadState(root)).toThrow(StorageConfigError)
    expect(fs.existsSync(jsonFile(root))).toBe(false)
  })

  it('two processes writing different ads at once lose nothing (no process-local lock is involved)', async () => {
    const root = sqliteRoot()
    const code = `import { patchState } from ${JSON.stringify(path.join(ROOT, 'scripts/job-state-store.js'))}
      const [root, tag] = process.argv.slice(1)
      for (let i = 0; i < 40; i += 1) await patchState(root, { key: 'url:https://acme.example/' + tag + i, jobId: tag + i, patch: { status: 'saved' } })`
    const children = ['a', 'b', 'c'].map((tag) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code, root, tag], { env: { ...process.env, HOLOJOB_DB_ISOLATION: '1' } })
      let err = ''
      child.stderr.on('data', (d) => { err += d })
      child.on('close', (c) => (c === 0 ? resolve() : reject(new Error(err))))
    }))
    await Promise.all(children)
    expect(Object.keys(loadState(root).doc.jobs)).toHaveLength(120)
  }, 60_000)

  it('reads what the Python cutover command moved, and keeps writing to the same table', async () => {
    const root = unflaggedRoot()
    const entry = { jobId: 'job1', status: 'saved', statusAt: '2026-12-01T00:00:00Z', keep: true }
    fs.mkdirSync(path.join(root, 'data/jobs'), { recursive: true })
    fs.writeFileSync(jsonFile(root), JSON.stringify({ version: 1, updatedAt: '2026-12-01T00:00:00Z', jobs: { [key(1)]: entry } }))
    const out = await runPython('import sys; from storage import cutover; print(cutover.cutover(sys.argv[1], "job_state")["rows"])', [path.join(root, 'data')])
    expect(out.stderr).toBe('')
    expect(out.stdout.trim()).toBe('1')
    expect(loadState(root).doc.jobs).toEqual({ [key(1)]: entry })
    await patchState(root, { key: key(2), jobId: 'job2', patch: { status: 'saved' } }, { now })
    expect(Object.keys(loadState(root).doc.jobs)).toEqual([key(1), key(2)])
    expect(JSON.parse(fs.readFileSync(jsonFile(root), 'utf-8')).jobs[key(2)]).toBeUndefined() // the frozen file is not written
  })

  it('accepts the shadow flags of stage 3 in the same flag file and refuses a value a store cannot have', async () => {
    const root = sqliteRoot()
    const flags = path.join(root, 'data', 'config', 'storage.json')
    fs.writeFileSync(flags, JSON.stringify({ job_state: 'sqlite', job_history: 'shadow', runs: 'shadow' }))
    await patchState(root, { key: key(1), jobId: 'job1', patch: { keep: true } }, { now })
    expect(Object.keys(loadState(root).doc.jobs)).toEqual([key(1)])
    for (const bad of [{ runs: 'sqlite' }, { job_state: 'shadow' }, { nope: 'json' }]) {
      fs.writeFileSync(flags, JSON.stringify(bad))
      expect(() => loadState(root)).toThrow(StorageConfigError)
    }
  })
})
