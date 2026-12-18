// The one file that imports node:sqlite (docs/redesign/SQLITE_MIGRATION_PLAN.md section 5). A change of the Node API, or a later move to
// another driver, is a change of this file only. It opens a database and gives exec / prepare (run, get, all) / close, and maps the
// engine's "busy" and "locked" errors to one class. Pragmas, the test-isolation refusal and transactions are in connect.js and tx.js.
//
// node:sqlite is a release candidate (stability 1.2). On Node 26.15.0 importing it prints no ExperimentalWarning (checked 2026-12-15);
// nothing here filters or silences a warning, so if a Node line prints one, it stays visible.
import fs from 'node:fs'
import { backup, DatabaseSync } from 'node:sqlite'
import { assertNotRealDatabase } from './isolation.js'

const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6

/** The engine refused because another connection holds the lock (after the busy timeout). */
export class BusyError extends Error {
  constructor(message, cause) {
    super(message, { cause })
    this.name = 'BusyError'
    this.code = 'SQLITE_BUSY'
  }
}

/** The primary result code of a node:sqlite error (the extended code, such as 517 BUSY_SNAPSHOT, is reduced to its low byte). */
function primaryCode(err) {
  return Number.isInteger(err?.errcode) ? err.errcode & 0xff : null
}

function mapError(err) {
  const code = primaryCode(err)
  if (code === SQLITE_BUSY || code === SQLITE_LOCKED) return new BusyError(err.message, err)
  return err
}

function wrapStatement(statement) {
  const guard = (fn) => (...args) => {
    try {
      return fn(...args)
    } catch (err) {
      throw mapError(err)
    }
  }
  return {
    run: guard((...params) => statement.run(...params)),
    get: guard((...params) => statement.get(...params)),
    all: guard((...params) => statement.all(...params)),
    // one row at a time, for a read of a large table that must not be held whole
    * iterate(...params) {
      try {
        yield* statement.iterate(...params)
      } catch (err) {
        throw mapError(err)
      }
    },
  }
}

/** Open `file` (a path; ':memory:' for tests of the driver itself). Returns the thin handle every other module uses. */
export function openDriver(file, { readOnly = false } = {}) {
  let db
  try {
    db = new DatabaseSync(file, { readOnly })
  } catch (err) {
    throw mapError(err)
  }
  return {
    file,
    exec(sql) {
      try {
        db.exec(sql)
      } catch (err) {
        throw mapError(err)
      }
    },
    prepare(sql) {
      try {
        return wrapStatement(db.prepare(sql))
      } catch (err) {
        throw mapError(err)
      }
    },
    close() {
      if (db.isOpen) db.close()
    },
    get isOpen() {
      return db.isOpen
    },
    get inTransaction() {
      return db.isTransaction
    },
  }
}

// --- for scripts/check-view-recovery.js, which runs the recovery against a throwaway copy of the database ---

/** A consistent private copy of `from` at `to`, whatever the server is writing meanwhile. */
export async function copyDatabase(from, to) {
  assertNotRealDatabase(to)
  const source = new DatabaseSync(from, { readOnly: true })
  try { await backup(source, to) } finally { source.close() }
  fs.chmodSync(to, 0o600)
}

/** Sets the job history's generation in a COPY, so that its view is behind. */
export function setCopiedGeneration(file, generation) {
  assertNotRealDatabase(file)
  const writer = new DatabaseSync(file)
  try { writer.prepare("INSERT OR REPLACE INTO history_meta (key, value_json) VALUES ('generation', ?)").run(JSON.stringify(generation)) } finally { writer.close() }
}
