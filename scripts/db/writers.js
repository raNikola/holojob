// Every process that writes to the database records which SQLite library it runs on, once per process start (not per connect()). Twin of python/storage/writers.py.
import fs from 'node:fs'
import path from 'node:path'
import { describeVersion, isAffected } from './sqlite-guard.js'

let recorded = false

export const origin = () => (fs.existsSync('/run/.containerenv') || fs.existsSync('/.dockerenv') ? 'container' : 'host')

/** Best effort, never an error of the caller. */
export function recordWriterOnce(db, version) {
  if (recorded) return
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_writers'").get()) return // not migrated yet: a later connect records
    const now = new Date().toISOString()
    const busy = db.prepare('PRAGMA busy_timeout').get().timeout
    db.exec('PRAGMA busy_timeout = 1000')
    try {
      db.prepare(
        "INSERT INTO db_writers (runtime, origin, sqlite_version, affected, first_seen, last_seen, starts, last_process) VALUES ('node', ?, ?, ?, ?, ?, 1, ?)"
        + ' ON CONFLICT (runtime, origin, sqlite_version) DO UPDATE SET last_seen = excluded.last_seen, starts = starts + 1, last_process = excluded.last_process',
      ).run(origin(), version, isAffected(version) ? 1 : 0, now, now, path.basename(process.argv[1] ?? 'node').slice(0, 80))
    } finally {
      db.exec(`PRAGMA busy_timeout = ${Number(busy)}`)
    }
    recorded = true
    const line = `node writer on ${origin()}: ${describeVersion(version)}`
    // stderr, always: a script's stdout can be read as JSON by its caller (`list-active-groups.js` by the Re-scrape steps).
    console.warn(isAffected(version) ? `warning: ${line}` : line)
  } catch { /* the writer still works; the cutover has the image's own check */ }
}

/** For tests. */
export const resetWriterRecord = () => { recorded = false }
