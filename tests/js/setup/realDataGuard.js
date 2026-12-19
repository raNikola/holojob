// No test may change anything under the real data/ folder (the owner's profile, intelligence, applications, jobs, secrets).
//
// Incident, 2026-11-09: two tests mocked fs.writeFileSync and fs.mkdirSync to "intercept" a write, then the profile writer became
// temp file + rename; the rename was not mocked, so an empty temp file replaced the real data/profile/candidate-profile.json.
// Mocking one fs call is not a guard. This file is: every fs call that creates, changes, moves or removes a path is refused when that
// path is under the repo's data/ folder, whatever else a test has mocked. A test that needs a store points it at a temp dir.
//
// tests/js/realDataGuard.test.js keeps this honest. The guard reports the path relative to the repo, never any content.
//
// 2026-12-15 (TECH_DEBT TD-06): the guard now also refuses READING, listing, stat and existsSync under the real folders (a test that
// reads the owner's file is not reproducible anywhere else), except the tracked, synthetic data/examples. The real folders are the repo's
// data/, /mnt/storage/apps/holojob/data (hard-coded by the older scripts) and any in HOLOJOB_REAL_DATA_DIRS. Every refusal is also recorded, so code
// that swallows the exception still fails the test (the afterEach below). Each test gets its own empty data folder in
// HOLOJOB_DATA_DIR, and a Python process a test starts gets the same guard (tests/python/guard_site).

import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect } from 'vitest'

const REAL_DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../data')
const REAL_ROOTS = [...new Set([REAL_DATA, '/mnt/storage/apps/holojob/data', ...(process.env.HOLOJOB_REAL_DATA_DIRS || '').split(':').filter(Boolean)].map((p) => path.resolve(p)))]
const ALLOWED_READ = ['examples'] // tracked, synthetic
const FLAG_WRITES = /[wa+]/

/** Refusals nobody caught on purpose: the afterEach below fails the test when this is not empty (code may swallow the exception). */
const violations = []
const expected = []
let suspended = false

function asPath(value) {
  if (value instanceof URL) return fileURLToPath(value)
  return typeof value === 'string' ? value : Buffer.isBuffer(value) ? value.toString() : null
}

/** The real folder a path is under, or null. */
function realRootOf(value) {
  const raw = asPath(value)
  if (!raw) return null // a file descriptor or nothing: it was opened by a call that was checked
  const abs = path.resolve(raw)
  return REAL_ROOTS.find((root) => abs === root || abs.startsWith(root + path.sep)) ?? null
}

export function isRealData(value) {
  return realRootOf(value) !== null
}

/** Is this a read of the tracked, synthetic examples? (A write there is refused like any other.) */
function isAllowedRead(value) {
  const root = realRootOf(value)
  if (!root) return false
  const first = path.relative(root, path.resolve(asPath(value))).split(path.sep)[0]
  return ALLOWED_READ.includes(first)
}

function refuse(name, value, reading = false) {
  const root = realRootOf(value)
  const shown = path.relative(path.resolve(root, '..'), path.resolve(asPath(value)))
  const entry = `fs.${name} ${shown}`
  ;(expected.length ? expected[expected.length - 1] : violations).push(entry)
  throw new Error(`Refused: a test called fs.${name} on ${shown}, which is under the real data/ folder${reading ? ' (reading it is refused too)' : ''}. Point the code at a temp directory (HOLOJOB_DATA_DIR).`)
}

/** For the test that proves the guard: the refusals inside `fn` are returned, not counted as a failure. */
export function expectRefusals(fn) {
  const seen = []
  expected.push(seen)
  try { fn() } finally { expected.pop() }
  return seen
}
export async function expectRefusalsAsync(fn) {
  const seen = []
  expected.push(seen)
  try { await fn() } finally { expected.pop() }
  return seen
}
/** Only for the test of the guard itself, which provokes refusals on purpose and then forgets them. */
export function forgetRefusals() {
  violations.length = 0
}
/** The guard's own bookkeeping (the fingerprint and the temp-folder setup below) may look at paths without being refused. */
export function withoutGuard(fn) {
  suspended = true
  try { return fn() } finally { suspended = false }
}

// [function, which argument positions are paths that would be changed]
const PATH_WRITERS = {
  writeFileSync: [0], appendFileSync: [0], writeFile: [0], appendFile: [0],
  mkdirSync: [0], mkdir: [0], mkdtempSync: [0],
  rmSync: [0], rm: [0], rmdirSync: [0], rmdir: [0], unlinkSync: [0], unlink: [0],
  renameSync: [0, 1], rename: [0, 1],
  copyFileSync: [1], copyFile: [1], cpSync: [1], cp: [1],
  truncateSync: [0], truncate: [0],
  symlinkSync: [1], symlink: [1], linkSync: [1], link: [1],
  chmodSync: [0], chmod: [0], chownSync: [0], chown: [0], utimesSync: [0], utimes: [0],
  createWriteStream: [0],
}

// The promise forms reject instead of throwing, as the real ones do.
function wrap(target, name, positions, promises = false) {
  const original = target[name]
  if (typeof original !== 'function') return
  const check = (args) => {
    if (!suspended) for (const position of positions) if (isRealData(args[position])) refuse(name, args[position])
  }
  target[name] = promises
    ? async function guardedPromise(...args) { check(args); return original.apply(this, args) }
    : function guarded(...args) { check(args); return original.apply(this, args) }
}

for (const [name, positions] of Object.entries(PATH_WRITERS)) {
  wrap(fs, name, positions)
  wrap(fs.promises, name, positions, true)
}

// Opening for writing is the other way in: openSync(path, 'w' | 'wx' | 'a' | 'r+').
for (const target of [fs, fs.promises]) {
  for (const name of ['openSync', 'open']) {
    const original = target[name]
    if (typeof original !== 'function') continue
    const check = (file, flags) => {
      const writing = typeof flags === 'number' ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_APPEND)) !== 0 : FLAG_WRITES.test(String(flags))
      if (suspended || !isRealData(file)) return
      if (writing) refuse(name, file)
      else if (!isAllowedRead(file)) refuse(name, file, true)
    }
    target[name] = target === fs.promises
      ? async function guardedOpenPromise(file, flags = 'r', ...rest) { check(file, flags); return original.call(this, file, flags, ...rest) }
      : function guardedOpen(file, flags = 'r', ...rest) { check(file, flags); return original.call(this, file, flags, ...rest) }
  }
}

// Reading, listing and looking are access too: a test that reads or checks the owner's file is refused (the tracked examples excepted).
const PATH_READERS = {
  readFileSync: [0], readFile: [0], readdirSync: [0], readdir: [0], opendirSync: [0], opendir: [0], statSync: [0], stat: [0],
  lstatSync: [0], lstat: [0], existsSync: [0], accessSync: [0], access: [0], createReadStream: [0], readlinkSync: [0], readlink: [0],
  copyFileSync: [0], copyFile: [0], cpSync: [0], cp: [0], realpathSync: [0], realpath: [0],
}
function wrapReader(target, name, positions, promises = false) {
  const original = target[name]
  if (typeof original !== 'function') return
  const check = (args) => {
    if (suspended) return
    for (const position of positions) if (isRealData(args[position]) && !isAllowedRead(args[position])) refuse(name, args[position], true)
  }
  target[name] = promises
    ? async function guardedReadPromise(...args) { check(args); return original.apply(this, args) }
    : function guardedRead(...args) { check(args); return original.apply(this, args) }
}
for (const [name, positions] of Object.entries(PATH_READERS)) {
  wrapReader(fs, name, positions)
  wrapReader(fs.promises, name, positions, true)
}
// realpathSync.native is a separate function.
if (fs.realpathSync?.native) { const native = fs.realpathSync.native; fs.realpathSync.native = (p, ...rest) => { if (!suspended && isRealData(p) && !isAllowedRead(p)) refuse('realpathSync.native', p, true); return native(p, ...rest) } }

// `import { writeFileSync } from 'node:fs'` (and 'node:fs/promises') bind to the original functions until the builtin's ESM exports are
// re-synced from the patched objects above; without this a module that uses named imports would bypass the guard.
syncBuiltinESMExports()

// --- each test: its own empty data folder, and no refusal swallowed ---------------------------------------------------------------------
const GUARD_SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../python/guard_site')
const SKELETON = ['profile', 'intelligence', 'jobs', 'config', 'analytics', 'ai', 'cache', 'applications']
let testData = null
let savedEnv
beforeEach(() => {
  testData = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-test-data-'))
  for (const name of SKELETON) fs.mkdirSync(path.join(testData, name), { mode: 0o700 })
  savedEnv = { HOLOJOB_DATA_DIR: process.env.HOLOJOB_DATA_DIR, HOLOJOB_CONFIG_DIR: process.env.HOLOJOB_CONFIG_DIR, HOLOJOB_TEST_GUARD: process.env.HOLOJOB_TEST_GUARD, PYTHONPATH: process.env.PYTHONPATH }
  process.env.HOLOJOB_DATA_DIR = testData
  process.env.HOLOJOB_CONFIG_DIR = path.join(testData, 'config')
  // A Python process the test starts gets the same guard (tests/python/guard_site/sitecustomize.py).
  process.env.HOLOJOB_TEST_GUARD = '1'
  process.env.PYTHONPATH = [GUARD_SITE, savedEnv.PYTHONPATH].filter(Boolean).join(path.delimiter)
  violations.length = 0
})
afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv ?? {})) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  if (testData) fs.rmSync(testData, { recursive: true, force: true })
  testData = null
  const caught = [...violations]
  violations.length = 0
  expect(caught, 'this test reached the real data folder (the code may have swallowed the refusal)').toEqual([])
})
