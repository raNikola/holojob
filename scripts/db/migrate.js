// The migration runner (SQLITE_MIGRATION_PLAN section 4 and 8). The schema is plain .sql files in db/migrations (NNNN_name.sql), shared
// with the Python runtime (python/storage/migrate.py): either runtime may apply them, so the two cannot disagree about the schema.
//
// All pending files run in ONE write transaction (DDL is transactional in SQLite), so a half-applied schema cannot exist and two runtimes
// starting together serialise on the write lock (the second finds nothing left to do). Applied files are recorded with a sha256 checksum;
// an applied file that was edited, or a database whose highest version the code does not know, is refused (downgrade safety).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tx } from './tx.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const MIGRATIONS_DIR = path.join(ROOT, 'db', 'migrations')
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/

export const MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL, checksum TEXT NOT NULL) STRICT`

export class SchemaTooNew extends Error {
  constructor(message) {
    super(message)
    this.name = 'SchemaTooNew'
  }
}

/** The database is older than this code and Node does not migrate it: the Python migration path does, after a verified snapshot. */
export class SchemaOutOfDate extends Error {
  constructor(message) {
    super(message)
    this.name = 'SchemaOutOfDate'
  }
}

/** The migration files in order: [{ version, name, sql, checksum }]. Throws on a gap, a duplicate or a malformed name. */
export function loadMigrations(dir = MIGRATIONS_DIR) {
  const found = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  const list = found.map((file) => {
    const m = FILE_PATTERN.exec(file)
    if (!m) throw new Error(`migration file name must be NNNN_name.sql: ${file}`)
    const bytes = fs.readFileSync(path.join(dir, file))
    return { version: Number(m[1]), name: m[2], sql: bytes.toString('utf8'), checksum: crypto.createHash('sha256').update(bytes).digest('hex') }
  })
  list.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`migrations must be numbered 0001, 0002, ... without a gap (found ${m.version} at position ${i + 1})`)
  })
  return list
}

function hasTable(db, name) {
  return db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
}

/** Refuses a database whose recorded versions the code does not have, or whose applied file changed. No write. */
export function checkSchemaNotNewer(db, migrations) {
  if (!hasTable(db, 'schema_migrations')) return
  const known = new Map(migrations.map((m) => [m.version, m]))
  for (const row of db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all()) {
    const mine = known.get(Number(row.version))
    if (!mine) throw new SchemaTooNew(`The database is at schema ${row.version} (${row.name}), newer than this code knows (${migrations.length}). Update the application, do not open it with an older one.`)
    if (mine.checksum !== row.checksum) throw new Error(`Migration ${row.version} (${row.name}) was changed after it was applied (checksum differs). Add a new migration instead.`)
  }
}

/** True when the database holds no table of its own (a brand-new file; `schema_migrations` alone does not count). Reads only. */
export function isEmptyDatabase(db) {
  return db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'").get().n === 0
}

/** Versions of `migrations` the database has not recorded. Reads only. */
export function pendingVersions(db, migrations) {
  const applied = hasTable(db, 'schema_migrations') ? new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version))) : new Set()
  return migrations.filter((m) => !applied.has(m.version)).map((m) => m.version)
}

/** Applies every pending migration in one write transaction. Returns the versions applied (empty when the schema is current). */
export function migrate(db, { dir = MIGRATIONS_DIR, now = () => new Date().toISOString() } = {}) {
  const migrations = loadMigrations(dir)
  return tx(db, 'write', () => {
    db.exec(MIGRATIONS_TABLE_SQL)
    checkSchemaNotNewer(db, migrations)
    const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version)))
    const done = []
    for (const m of migrations) {
      if (applied.has(m.version)) continue
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)').run(m.version, m.name, now(), m.checksum)
      done.push(m.version)
    }
    return done
  })
}
