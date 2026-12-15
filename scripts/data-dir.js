// Where the data folder is. One place, so a test (or a second instance) can point it elsewhere.
//
// HOLOJOB_DATA_DIR names the folder; unset, it is <repo>/data. Production never sets it. Every test sets it to its own temporary folder
// (tests/js/setup/realDataGuard.js; the Python twin is HOLOJOB_DATA_DIR in tests/python/conftest.py), and the test guard refuses any access to
// the real folder, so code that still builds <repo>/data/... by hand fails the test instead of reading or changing the owner's files.
// Read at call time, not import time: a test sets the variable after the module is loaded.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function dataDir() {
  return process.env.HOLOJOB_DATA_DIR || path.join(ROOT, 'data')
}

/** dataPath('jobs', 'job_history.json') is the file in the data folder. */
export function dataPath(...parts) {
  return path.join(dataDir(), ...parts)
}

/** The data folder of a handler that takes a `root` (default: the repo): the injected folder for the repo itself, `<root>/data` for any other root. */
export function dataUnder(root) {
  return path.resolve(root) === ROOT ? dataDir() : path.join(root, 'data')
}
