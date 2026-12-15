import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { BusyError } from '../../../scripts/db/driver.js'
import { updateWithRev } from '../../../scripts/db/rev.js'
import { tx } from '../../../scripts/db/tx.js'
import { tempDir } from './helpers.js'

const newDb = (options) => connect(path.join(tempDir(), 'holojob.db'), options)
const run = (db, id) => db.prepare('INSERT INTO runs (run_id, kind, started_at, record_json) VALUES (?, ?, ?, ?)').run(id, 'k', 't', '{}')
const count = (db) => db.prepare('SELECT count(*) AS n FROM runs').get().n

describe('tx', () => {
  it('commits on return and returns the callback result', () => {
    const db = newDb()
    try {
      expect(tx(db, 'write', () => { run(db, 'a'); return 7 })).toBe(7)
      expect(count(db)).toBe(1)
    } finally { db.close() }
  })

  it('rolls everything back when the callback throws, and rethrows that error', () => {
    const db = newDb()
    try {
      expect(() => tx(db, 'write', () => { run(db, 'a'); run(db, 'b'); throw new Error('boom') })).toThrow('boom')
      expect(count(db)).toBe(0)
      expect(db.inTransaction).toBe(false)
      expect(() => tx(db, 'write', () => { run(db, 'a'); run(db, 'a') })).toThrow() // a constraint failure rolls back the first insert too
      expect(count(db)).toBe(0)
    } finally { db.close() }
  })

  it('refuses nesting and an asynchronous callback (an await would hold the write lock)', () => {
    const db = newDb()
    try {
      expect(() => tx(db, 'write', () => tx(db, 'write', () => 1))).toThrow(/no nesting/)
      expect(() => tx(db, 'write', async () => { run(db, 'a') })).toThrow(/synchronous/)
      expect(count(db)).toBe(0)
      expect(db.inTransaction).toBe(false)
    } finally { db.close() }
  })

  it('a read transaction is one snapshot: a commit by another connection is not seen inside it', () => {
    const file = path.join(tempDir(), 'holojob.db')
    const reader = connect(file)
    const writer = connect(file)
    try {
      tx(reader, 'read', () => {
        expect(count(reader)).toBe(0)
        tx(writer, 'write', () => run(writer, 'a'))
        expect(count(reader)).toBe(0) // still the old snapshot
      })
      expect(count(reader)).toBe(1)
    } finally { reader.close(); writer.close() }
  })

  it('waits for the busy timeout, then fails with BusyError; only taking the lock is retried', () => {
    const file = path.join(tempDir(), 'holojob.db')
    const holder = connect(file)
    const waiter = connect(file, { busyTimeoutMs: 60 })
    try {
      holder.exec('BEGIN IMMEDIATE')
      const started = Date.now()
      expect(() => tx(waiter, 'write', () => run(waiter, 'a'), { retries: 0 })).toThrow(BusyError)
      expect(Date.now() - started).toBeGreaterThanOrEqual(50)
      const retried = Date.now()
      let calls = 0
      expect(() => tx(waiter, 'write', () => { calls += 1 }, { retries: 2 })).toThrow(BusyError)
      expect(Date.now() - retried).toBeGreaterThanOrEqual(150) // three tries of ~60 ms
      expect(calls).toBe(0) // the callback never ran without the lock
      // once the holder lets go, the same call succeeds
      holder.exec('ROLLBACK')
      tx(waiter, 'write', () => run(waiter, 'a'))
      expect(count(waiter)).toBe(1)
    } finally { holder.close(); waiter.close() }
  })
})

describe('row revision', () => {
  it('updates only a row still at the revision the writer read', () => {
    const db = newDb()
    try {
      db.prepare("INSERT INTO job_state (match_key, job_id, status) VALUES ('k', 'j', 'new')").run()
      expect(updateWithRev(db, { table: 'job_state', keyColumn: 'match_key', key: 'k', expectedRev: 0, set: { status: 'saved' } })).toBe(true)
      expect(updateWithRev(db, { table: 'job_state', keyColumn: 'match_key', key: 'k', expectedRev: 0, set: { status: 'rejected' } })).toBe(false) // stale
      expect(updateWithRev(db, { table: 'job_state', keyColumn: 'match_key', key: 'missing', expectedRev: 0, set: { status: 'saved' } })).toBe(false)
      const row = db.prepare("SELECT status, rev FROM job_state WHERE match_key = 'k'").get()
      expect({ ...row }).toEqual({ status: 'saved', rev: 1 })
      expect(() => updateWithRev(db, { table: 'job_state; DROP TABLE jobs', keyColumn: 'match_key', key: 'k', expectedRev: 1, set: { status: 'x' } })).toThrow(/unsafe/)
    } finally { db.close() }
  })
})
