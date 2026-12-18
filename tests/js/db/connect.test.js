import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { SchemaOutOfDate, SchemaTooNew, loadMigrations, migrate } from '../../../scripts/db/migrate.js'
import { tempDir } from './helpers.js'

const TABLES = ['accounts', 'ad_owner_data', 'ai_ledger', 'ai_memory', 'application_events', 'application_settings', 'applications', 'auth_events', 'candidate_docs', 'db_writers', 'discovered_jobs', 'filtered_ads', 'history_meta', 'history_text', 'job_facts', 'job_history', 'job_state', 'job_text', 'job_text_derived', 'jobs', 'manual_jobs', 'paid_answers', 'runs', 'schema_migrations', 'server_imports', 'sessions', 'store_docs']

describe('connect and the schema', () => {
  it('creates the private folder and file, applies the pragmas and the schema', () => {
    const base = tempDir()
    const file = path.join(base, 'db', 'holojob.db')
    const db = connect(file)
    try {
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      const pragma = (name) => Object.values(db.prepare(`PRAGMA ${name}`).get())[0]
      expect(pragma('journal_mode')).toBe('wal')
      expect(pragma('foreign_keys')).toBe(1)
      expect(pragma('synchronous')).toBe(2) // FULL
      expect(pragma('busy_timeout')).toBe(30000)
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name)
      expect(names).toEqual(TABLES)
      // STRICT: a type the column does not take is refused by the engine.
      expect(() => db.prepare('INSERT INTO job_state (match_key, job_id, status, rev) VALUES (?, ?, ?, ?)').run('k', 'j', 'new', 'not a number')).toThrow(/INTEGER/)
      expect(fs.statSync(`${file}-wal`).mode & 0o777).toBe(0o600)
    } finally {
      db.close()
    }
  })

  it('is idempotent: a second connect, and a second migrate, apply nothing', () => {
    const file = path.join(tempDir(), 'holojob.db')
    connect(file).close()
    const db = connect(file)
    try {
      expect(migrate(db)).toEqual([])
      const rows = db.prepare('SELECT version, name, checksum FROM schema_migrations').all()
      expect(rows).toHaveLength(loadMigrations().length)
      expect(rows[0].checksum).toBe(loadMigrations()[0].checksum)
    } finally {
      db.close()
    }
  })

  it('refuses a database that is newer than the code, and an applied migration that was edited', () => {
    const file = path.join(tempDir(), 'holojob.db')
    const db = connect(file)
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (99, 'future', 'now', 'x')").run()
    db.close()
    expect(() => connect(file)).toThrow(SchemaTooNew)

    const edited = path.join(tempDir(), 'holojob.db')
    const dir = path.join(tempDir(), 'migrations')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER) STRICT;')
    connect(edited, { migrationsDir: dir }).close()
    fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER, y INTEGER) STRICT;')
    expect(() => connect(edited, { migrationsDir: dir })).toThrow(/changed after it was applied/)
  })

  it('applies pending migrations in order and all-or-nothing', () => {
    const dir = path.join(tempDir(), 'migrations')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (x INTEGER) STRICT;\n-- a comment; with a semicolon\nINSERT INTO a VALUES (1);')
    fs.writeFileSync(path.join(dir, '0002_b.sql'), 'CREATE TABLE b (x INTEGER) STRICT; THIS IS NOT SQL;')
    const file = path.join(tempDir(), 'holojob.db')
    expect(() => connect(file, { migrationsDir: dir })).toThrow()
    const check = connect(file, { migrate: false })
    try {
      expect(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('a', 'b', 'schema_migrations')").get().n).toBe(0) // nothing half-applied
    } finally {
      check.close()
    }
    fs.writeFileSync(path.join(dir, '0002_b.sql'), 'CREATE TABLE b (x INTEGER) STRICT;')
    const ok = connect(file, { migrationsDir: dir })
    try {
      expect(ok.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version)).toEqual([1, 2])
    } finally {
      ok.close()
    }
  })

  it('refuses migration files with a gap or a bad name', () => {
    const dir = path.join(tempDir(), 'migrations')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, '0002_b.sql'), 'SELECT 1;')
    expect(() => loadMigrations(dir)).toThrow(/gap/)
    fs.writeFileSync(path.join(dir, 'x.sql'), 'SELECT 1;')
    expect(() => loadMigrations(dir)).toThrow(/NNNN_name/)
  })

  it('opens read-only without migrating or creating anything', () => {
    const dir = tempDir()
    expect(() => connect(path.join(dir, 'missing.db'), { readOnly: true })).toThrow()
    expect(fs.existsSync(path.join(dir, 'missing.db'))).toBe(false)
    const file = path.join(dir, 'holojob.db')
    connect(file).close()
    const ro = connect(file, { readOnly: true })
    try {
      expect(ro.prepare('SELECT count(*) AS n FROM jobs').get().n).toBe(0)
      expect(() => ro.prepare("INSERT INTO runs VALUES ('a', 'b', 'c', NULL, NULL, 'd')").run()).toThrow()
    } finally {
      ro.close()
    }
  })
})

describe('single migration owner (owner decision 2026-12-15)', () => {
  const dirs = () => {
    const root = tempDir()
    const one = path.join(root, 'm1')
    const two = path.join(root, 'm2')
    for (const d of [one, two]) {
      fs.mkdirSync(d)
      fs.writeFileSync(path.join(d, '0001_a.sql'), 'CREATE TABLE a (x INTEGER) STRICT;')
    }
    fs.writeFileSync(path.join(two, '0002_b.sql'), 'CREATE TABLE b (x INTEGER) STRICT;')
    return { one, two }
  }

  it('refuses an existing out-of-date database and leaves the file exactly as it was', () => {
    const { one, two } = dirs()
    const file = path.join(tempDir(), 'holojob.db')
    const db = connect(file, { migrationsDir: one })
    db.prepare('INSERT INTO a VALUES (1)').run()
    db.close()
    for (const suffix of ['-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
    const before = fs.readFileSync(file)
    expect(() => connect(file, { migrationsDir: two })).toThrow(SchemaOutOfDate)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    const check = connect(file, { readOnly: true, migrationsDir: two }) // reading an older database is allowed; writing needs the Python migration
    try {
      expect(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'b'").get().n).toBe(0)
      expect(check.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version)).toEqual([1])
    } finally {
      check.close()
    }
  })

  it('still creates and migrates a brand-new empty database, and opens a current one', () => {
    const { two } = dirs()
    const file = path.join(tempDir(), 'holojob.db')
    connect(file, { migrationsDir: two }).close()
    connect(file, { migrationsDir: two }).close()
  })
})
