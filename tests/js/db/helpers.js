// Shared helpers of the database tests: a temp folder inside the test's own data folder (HOLOJOB_DATA_DIR), never the real one.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const PYTHON = process.env.HOLOJOB_PYTHON || 'python3'

export function tempDir(prefix = 'db-test-') {
  return fs.mkdtempSync(path.join(process.env.HOLOJOB_DATA_DIR || os.tmpdir(), prefix))
}

/** Run a Python program against python/storage; resolves { code, stdout, stderr }. The child gets the same isolation environment. */
export function runPython(code, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, ['-c', code, ...args], { env: { ...process.env, PYTHONPATH: path.join(ROOT, 'python'), HOLOJOB_DB_ISOLATION: '1' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    // The test container's own Python may carry an affected SQLite (the writer record warns once per process): that line is not the failure under test.
    child.on('close', (code) => resolve({ code, stdout, stderr: stderr.split('\n').filter((line) => line && !/WAL-reset|^python writer on /.test(line)).join('\n') }))
  })
}

export function pythonVersion() {
  const r = spawnSync(PYTHON, ['-c', 'import sqlite3;print(sqlite3.sqlite_version)'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}
