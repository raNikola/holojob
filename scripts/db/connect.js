// connect(): the only place that opens the database for the app (SQLITE_MIGRATION_PLAN section 4 and 6). In order: refuse the real data
// folder when tests or the isolation guard are active; create the folder 700 and an empty file 600 before SQLite sees it (SQLite gives
// -wal and -shm the main file's mode); open; set the pragmas; check the SQLite version and that the schema is not newer than this code;
// apply pending migrations ONLY to a brand-new empty database (an older non-empty one is refused: SchemaOutOfDate). Same contract as python/storage/connect.py.
import fs from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../atomic-file.js'
import { openDriver } from './driver.js'
import { assertNotRealDatabase } from './isolation.js'
import { recordWriterOnce } from './writers.js'
import { MIGRATIONS_DIR, SchemaOutOfDate, checkSchemaNotNewer, isEmptyDatabase, loadMigrations, migrate, pendingVersions } from './migrate.js'

/** The oldest SQLite both runtimes may meet: STRICT tables need 3.37 (Python's image has 3.40.1, Node 26 bundles 3.54.1). */
export const MIN_SQLITE_VERSION = [3, 37, 0]
export const BUSY_TIMEOUT_MS = 30000

function versionAtLeast(text, min) {
  const have = text.split('.').map(Number)
  for (let i = 0; i < min.length; i += 1) {
    if ((have[i] || 0) !== min[i]) return (have[i] || 0) > min[i]
  }
  return true
}

function ensurePrivateFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  try {
    fs.closeSync(fs.openSync(file, 'wx', PRIVATE_FILE_MODE))
  } catch (err) {
    if (err.code !== 'EEXIST') throw err // an existing file keeps its mode
  }
}

/**
 * @param {string} file path of the database (':memory:' only for tests of the adapter)
 * @param {{ readOnly?: boolean, migrate?: boolean, busyTimeoutMs?: number, migrationsDir?: string }} [options]
 */
export function connect(file, { readOnly = false, migrate: runMigrations = true, busyTimeoutMs = BUSY_TIMEOUT_MS, migrationsDir = MIGRATIONS_DIR } = {}) {
  assertNotRealDatabase(file)
  if (file !== ':memory:' && !readOnly) ensurePrivateFile(file)
  const db = openDriver(file, { readOnly })
  try {
    db.exec(`PRAGMA busy_timeout = ${Number(busyTimeoutMs)}`) // first: the later pragmas may have to wait for a lock
    const version = db.prepare('SELECT sqlite_version() AS v').get().v
    if (!versionAtLeast(version, MIN_SQLITE_VERSION)) throw new Error(`SQLite ${version} is older than ${MIN_SQLITE_VERSION.join('.')} (STRICT tables)`)
    const migrations = loadMigrations(migrationsDir)
    checkSchemaNotNewer(db, migrations)
    // Single migration owner (owner decision 2026-12-15): Node never migrates a database that already holds tables. It is refused here,
    // before any pragma that writes the file, so the file is left exactly as it was. Python migrates, after a verified snapshot.
    const pending = pendingVersions(db, migrations)
    if (pending.length > 0 && !readOnly && runMigrations && !isEmptyDatabase(db)) {
      throw new SchemaOutOfDate(`The database is older than this code (missing schema ${pending.join(', ')}). Node does not migrate an existing database: run scripts/migrate_sqlite.py (it takes a verified snapshot first).`)
    }
    if (!readOnly) db.exec('PRAGMA journal_mode = WAL') // persistent in the file
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA synchronous = FULL') // paid answers and the ledger are money: no lost commit on power failure
    if (runMigrations && !readOnly) migrate(db, { dir: migrationsDir }) // reached only for a brand-new empty database or a current one
    if (!readOnly && file !== ':memory:') recordWriterOnce(db, version) // once per process start, whatever the number of connections
    return db
  } catch (err) {
    db.close()
    throw err
  }
}
