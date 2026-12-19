// connect() refuses the real data folder when tests run (SQLITE_MIGRATION_PLAN section 4). The real folder is never touched here: the genuine
// paths are only handed to connect(), which must throw before any file access; the "nothing was created" checks use a pretend real folder
// (HOLOJOB_REAL_DATA_DIRS), which connect() treats exactly like the real one.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { RealDatabaseRefused, isolationActive } from '../../../scripts/db/isolation.js'
import { ROOT, tempDir } from './helpers.js'

const saved = { real: process.env.HOLOJOB_REAL_DATA_DIRS, data: process.env.HOLOJOB_DATA_DIR, vitest: process.env.VITEST }
afterEach(() => {
  for (const [name, key] of [['real', 'HOLOJOB_REAL_DATA_DIRS'], ['data', 'HOLOJOB_DATA_DIR'], ['vitest', 'VITEST']]) {
    if (saved[name] === undefined) delete process.env[key]
    else process.env[key] = saved[name]
  }
})

describe('connect() refuses the real database path under test', () => {
  it('refuses the genuine paths: repo data/db, /mnt/storage/apps/holojob/data/db, a relative path and a ..', () => {
    const tmp = tempDir()
    const relative = path.relative(process.cwd(), path.join(ROOT, 'data', 'db', 'holojob.db'))
    for (const target of [
      path.join(ROOT, 'data', 'db', 'holojob.db'),
      '/mnt/storage/apps/holojob/data/db/holojob.db',
      relative,
      path.join(tmp, '..', '..', '..', path.relative('/', ROOT), 'data', 'db', 'holojob.db'),
      path.join(ROOT, 'data', 'jobs', '..', 'db', 'holojob.db'),
    ]) {
      expect(() => connect(target), target).toThrow(RealDatabaseRefused)
      expect(() => connect(target, { readOnly: true }), target).toThrow(RealDatabaseRefused)
    }
  })

  it('refuses a symlink that leads into the real folder, and creates nothing', () => {
    const pretendReal = path.join(tempDir(), 'pretend-real')
    fs.mkdirSync(path.join(pretendReal, 'db'), { recursive: true })
    process.env.HOLOJOB_REAL_DATA_DIRS = pretendReal
    const link = path.join(tempDir(), 'link')
    fs.symlinkSync(path.join(pretendReal, 'db'), link)
    expect(() => connect(path.join(link, 'holojob.db'))).toThrow(RealDatabaseRefused)
    expect(() => connect(path.join(pretendReal, 'db', 'holojob.db'))).toThrow(RealDatabaseRefused)
    expect(() => connect(path.join(pretendReal, 'db', 'sub', '..', 'holojob.db'))).toThrow(RealDatabaseRefused)
    expect(fs.readdirSync(path.join(pretendReal, 'db'))).toEqual([]) // no file, no -wal, no folder
  })

  it('does not refuse a temp path, and ":memory:" stays allowed', () => {
    const db = connect(path.join(tempDir(), 'holojob.db'))
    db.close()
    connect(':memory:', { migrate: false }).close()
  })

  it('is active under Vitest and under a test data folder, and off for a real data folder without a test runner', () => {
    expect(isolationActive()).toBe(true)
    delete process.env.VITEST
    process.env.HOLOJOB_DATA_DIR = tempDir()
    expect(isolationActive()).toBe(true) // a test folder alone is enough
    const pretendReal = path.join(tempDir(), 'pretend-real')
    fs.mkdirSync(pretendReal)
    process.env.HOLOJOB_REAL_DATA_DIRS = pretendReal
    process.env.HOLOJOB_DATA_DIR = pretendReal
    expect(isolationActive()).toBe(false) // production pointing at its own folder is not "a test"
    delete process.env.HOLOJOB_DATA_DIR
    expect(isolationActive()).toBe(false)
  })
})
