#!/usr/bin/env node
/**
 * Save candidate intelligence to data/intelligence/candidate-intelligence.json
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { backupBeforeWrite } from './auto-backup.js'
import { assertSafeToReplace, readExistingJson } from './save-guard.js'
import { candidateEnabledOrFalse } from './candidate-store.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
export const INTELLIGENCE_PATH = path.join(ROOT, 'data/intelligence/candidate-intelligence.json')

/**
 * The one Node write of the intelligence file. The modes apply only when the file or folder is created. The file is replaced whole (temp file,
 * fsync, rename), so an interrupted write leaves the old file.
 * An incoming copy whose content equals the file's writes nothing and makes no backup (returns false): the Re-scrape start sends the browser's
 * copy every time, and an identical one must not touch the file. Otherwise the save guard may refuse the write (SaveRefused, 409) and the
 * automatic backup is made first (BackupError, no write without it); returns true.
 */
export function writeIntelligenceFile(intelligence, file = INTELLIGENCE_PATH, options = {}) {
  const text = JSON.stringify(intelligence, null, 2)
  const existing = readExistingJson(file)
  if (existing && JSON.stringify(existing, null, 2) === text) return false
  assertSafeToReplace('intelligence', existing, intelligence)
  backupBeforeWrite(file, text, options)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(file, text, { mode: PRIVATE_FILE_MODE })
  return true
}

export function saveIntelligenceToDisk(intelligence, file = INTELLIGENCE_PATH, options = {}) {
  if (!intelligence || typeof intelligence !== 'object') {
    throw new Error('Invalid intelligence payload')
  }
  if (file === INTELLIGENCE_PATH && candidateEnabledOrFalse(ROOT)) { // the server holds the profile and the intelligence: the files are a projection, written only by scripts/candidate-store.js
    throw Object.assign(new Error('The server holds the profile now; this save route is closed. Use the app.'), { status: 409, code: 'server_master' })
  }
  const clone = JSON.parse(JSON.stringify(intelligence))
  writeIntelligenceFile(clone, file, options)
  return { path: file, savedAt: clone.meta?.generatedAt || new Date().toISOString() }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const input = fs.readFileSync(0, 'utf-8')
  const intelligence = JSON.parse(input)
  const result = saveIntelligenceToDisk(intelligence)
  console.log(`Saved intelligence → ${result.path}`)
}
