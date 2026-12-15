// Structure rules of the SQLite plan that a grep can hold (SQLITE_MIGRATION_PLAN sections 4 and 5).
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROOT } from './helpers.js'

function walk(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'data', '.git'].includes(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, found)
    else if (/\.(js|jsx)$/.test(entry.name)) found.push(full)
  }
  return found
}

describe('the driver adapter is the only door to node:sqlite', () => {
  it('no source file imports node:sqlite except scripts/db/driver.js (and the runtime smoke script)', () => {
    const allowed = new Set(['scripts/db/driver.js', 'scripts/smoke-node-sqlite.js'])
    const offenders = [...walk(path.join(ROOT, 'scripts')), ...walk(path.join(ROOT, 'src'))]
      .map((f) => path.relative(ROOT, f))
      .filter((f) => !allowed.has(f))
      .filter((f) => /node:sqlite/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(offenders).toEqual([])
  })
})

describe('the shared migrations stay portable', () => {
  const forbidden = [/AUTOINCREMENT/i, /WITHOUT\s+ROWID/i, /INSERT\s+OR\s+REPLACE/i, /\bGLOB\b/i, /\bCREATE\s+TRIGGER\b/i, /\bCREATE\s+(TEMP\w*\s+)?VIEW\b/i, /\bPRAGMA\b/i, /\browid\b/i]
  const dir = path.join(ROOT, 'db', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
    it(`${file}: no engine-specific construct; every table is STRICT`, () => {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/--[^\n]*/g, '')
      for (const pattern of forbidden) expect(sql, String(pattern)).not.toMatch(pattern)
      const tables = sql.match(/CREATE TABLE/g) || []
      expect((sql.match(/\)\s*STRICT\s*;/g) || []).length).toBe(tables.length)
    })
  }
})
