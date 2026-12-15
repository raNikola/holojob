// Transactions (SQLITE_MIGRATION_PLAN section 4 and 6). `tx(db, 'write', fn)` is BEGIN IMMEDIATE: the write lock is taken first, so a
// conflict is a wait (the busy timeout), never a failure halfway through a read-then-write upgrade. `tx(db, 'read', fn)` is one snapshot.
// fn is synchronous and short: no model call, no network, no subprocess, no file write inside. Only taking the lock is retried; fn runs
// once per successful BEGIN, so a retry can never repeat a side effect.
import { BusyError } from './driver.js'

const DEFAULT_RETRIES = 2 // extra attempts to take the lock after the busy timeout ran out (so 3 tries in all)

const open = new WeakSet()

function begin(db, sql, retries) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      db.exec(sql)
      return
    } catch (err) {
      if (!(err instanceof BusyError) || attempt >= retries) throw err
    }
  }
}

export function tx(db, mode, fn, { retries = DEFAULT_RETRIES } = {}) {
  if (mode !== 'read' && mode !== 'write') throw new Error(`tx mode must be 'read' or 'write', got ${mode}`)
  if (open.has(db)) throw new Error('tx: a transaction is already open on this connection (no nesting)')
  begin(db, mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN', mode === 'write' ? retries : 0)
  open.add(db)
  try {
    const result = fn(db)
    if (result && typeof result.then === 'function') throw new Error('tx: the callback must be synchronous (an await would hold the lock)')
    db.exec('COMMIT')
    return result
  } catch (err) {
    try {
      if (db.inTransaction) db.exec('ROLLBACK')
    } catch {
      // the original error is the one to report
    }
    throw err
  } finally {
    open.delete(db)
  }
}
