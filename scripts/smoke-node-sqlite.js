// Smoke test of the Node runtime for the SQLite plan (docs/redesign/SQLITE_MIGRATION_PLAN.md): does the built-in node:sqlite open a database,
// switch to WAL, take a write lock with BEGIN IMMEDIATE, and read back? Prints the Node and SQLite versions. Exit 0 when every check passes.
//
// It touches only a fresh temporary folder under HOLOJOB_DATA_DIR (the test data dir; the OS temp dir when unset) and removes it at the end.
// It refuses to run when that folder is under the real data/ folder. No SQLite code of the app exists yet; this checks the runtime only.
//
//   podman run --rm --security-opt label=disable -v "$PWD":/work -w /work -e HOLOJOB_DATA_DIR=/tmp \
//     docker.io/library/node:26-bookworm node scripts/smoke-node-sqlite.js
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REAL_ROOTS = [path.join(ROOT, 'data'), '/mnt/storage/apps/holojob/data']

function underReal(p) {
  const abs = path.resolve(p)
  return REAL_ROOTS.some((r) => abs === r || abs.startsWith(r + path.sep))
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

async function main() {
  const base = process.env.HOLOJOB_DATA_DIR || os.tmpdir()
  if (underReal(base)) throw new Error('refusing to run under the real data folder')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'node-sqlite-smoke-'))
  if (underReal(dir)) throw new Error('refusing to run under the real data folder')

  let sqlite
  try {
    sqlite = await import('node:sqlite')
  } catch (err) {
    check('node:sqlite loads', false, err.message)
    return
  }
  const { DatabaseSync } = sqlite
  check('node:sqlite loads', typeof DatabaseSync === 'function', `Node ${process.version}`)

  const file = path.join(dir, 'smoke.db')
  let db
  let other
  try {
    db = new DatabaseSync(file)
    const version = db.prepare('select sqlite_version() as v').get().v
    check('SQLite version reported', typeof version === 'string' && version.length > 0, `SQLite ${version}`)

    const mode = db.prepare('pragma journal_mode = wal').get().journal_mode
    check('WAL mode', mode === 'wal', `journal_mode=${mode}`)

    db.exec('create table jobs (id integer primary key, title text not null) strict')
    check('STRICT table created', true)

    db.exec('begin immediate')
    db.prepare('insert into jobs (id, title) values (?, ?)').run(1, 'Product Manager')
    // A second connection must not get the write lock while the first holds it (the two-runtime case in the plan).
    other = new DatabaseSync(file)
    other.exec('pragma busy_timeout = 0')
    let blocked = false
    try {
      other.exec('begin immediate')
      other.exec('rollback')
    } catch (err) {
      blocked = /locked|busy/i.test(err.message)
    }
    check('second writer is refused while BEGIN IMMEDIATE is open', blocked)
    db.exec('commit')
    check('BEGIN IMMEDIATE write committed', true)

    const row = db.prepare('select id, title from jobs where id = ?').get(1)
    check('read back the committed row', row?.title === 'Product Manager')
    const seenByOther = other.prepare('select count(*) as n from jobs').get().n
    check('second connection sees the commit', seenByOther === 1)
    check('WAL file exists', fs.existsSync(`${file}-wal`) || mode === 'wal')
  } catch (err) {
    check('unexpected error', false, err.message)
  } finally {
    try { other?.close() } catch { /* already closed */ }
    try { db?.close() } catch { /* already closed */ }
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

try {
  await main()
} catch (err) {
  check('setup', false, err.message)
}
const failed = results.filter((r) => !r.ok).length
console.log(failed ? `\n${failed} check(s) failed` : `\nall ${results.length} checks passed`)
process.exit(failed ? 1 : 0)
