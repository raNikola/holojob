// Test isolation for the database (SQLITE_MIGRATION_PLAN section 4, owner decision 2026-12-15).
//
// The fs wrapper of tests/js/setup/realDataGuard.js does not see the native driver's file access, so a test that opened the real database
// would pass that guard unseen. connect() therefore refuses the real data folder itself whenever isolation is active. This file only adds a
// refusal: it never allows a path the real-data guard refuses, and the guard's own checks are not touched.
//
// Isolation is active when any of these holds: VITEST, PYTEST_CURRENT_TEST, HOLOJOB_DB_ISOLATION=1 (a test harness or script that wants
// it), or HOLOJOB_DATA_DIR is set to a folder that is not itself a real one (every test sets it to its own temp folder; production never
// sets it). The real folders are the repo's data/, /mnt/storage/apps/holojob/data and the entries of HOLOJOB_REAL_DATA_DIRS, with symlinks followed, so
// a relative path, a `..` or a link to them does not get around the refusal. The whole data folder is refused, not only data/db.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export class RealDatabaseRefused extends Error {
  constructor(message) {
    super(message)
    this.name = 'RealDatabaseRefused'
  }
}

/** Absolute path with symlinks followed in the part that exists (a database that does not exist yet is judged by its folder). */
export function resolveDeep(p) {
  let abs = path.resolve(p)
  const rest = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(abs), ...rest.reverse())
    } catch {
      const parent = path.dirname(abs)
      if (parent === abs) return path.join(abs, ...rest.reverse())
      rest.push(path.basename(abs))
      abs = parent
    }
  }
}

/**
 * The real data folders, as written (lexical), plus each one with the symlinks of its PARENT followed. The folder itself is never looked up
 * on disk: the real-data guard of the tests refuses every fs call on it, and this check must not need one. (Limit: a real data folder that is
 * itself a symlink is recognised by its own name, not by its target.)
 */
export function realDataRoots() {
  const raw = [path.join(ROOT, 'data'), '/mnt/storage/apps/holojob/data', ...(process.env.HOLOJOB_REAL_DATA_DIRS || '').split(':').filter(Boolean)]
  const lexical = raw.map((p) => path.resolve(p))
  const viaParent = lexical.map((p) => (under(path.dirname(p), lexical) ? p : path.join(resolveDeep(path.dirname(p)), path.basename(p))))
  return [...new Set([...lexical, ...viaParent])]
}

function under(p, roots) {
  return roots.find((root) => p === root || p.startsWith(root + path.sep)) ?? null
}

export function isolationActive() {
  const env = process.env
  if (env.VITEST || env.PYTEST_CURRENT_TEST || env.HOLOJOB_DB_ISOLATION === '1') return true
  const roots = realDataRoots()
  return Boolean(env.HOLOJOB_DATA_DIR) && !under(path.resolve(env.HOLOJOB_DATA_DIR), roots) && !under(resolveDeep(env.HOLOJOB_DATA_DIR), roots)
}

/** Throws RealDatabaseRefused when isolation is active and `file` is (or links into) a real data folder. Opens nothing, creates nothing. */
export function assertNotRealDatabase(file) {
  if (file === ':memory:' || !isolationActive()) return
  const roots = realDataRoots()
  const hit = under(path.resolve(file), roots) || under(resolveDeep(file), roots) // lexical first: a path inside the real folder is never looked up
  if (hit) throw new RealDatabaseRefused(`Refused: the database path is under the real data folder (${path.relative(path.dirname(hit), hit)}/...) while tests or the isolation guard are active. Use a temp folder (HOLOJOB_DATA_DIR).`)
}
