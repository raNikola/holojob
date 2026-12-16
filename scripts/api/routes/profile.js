/**
 * /api routes: Profile import, profile save, backup and reset, and the intelligence save.
 * Storage: the writes go through `save-profile.js`, `save-intelligence.js`, `profile-backup.js` and `profile-reset.js`.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { saveProfileToDisk } from '../../save-profile.js'
import { backupProfileForImport, BACKUP_ERRORS, BackupError } from '../../profile-backup.js'
import { runProfileReset, RESET_CONFIRM_WORD, RESET_ERRORS } from '../../profile-reset.js'
import { saveIntelligenceToDisk } from '../../save-intelligence.js'
import { candidateEnabled } from '../../candidate-store.js'
import { FILE_LIMITS, IMPORT_ERRORS, MAX_IMPORT_BODY_BYTES, importImpact, parseImportFile, parseImportSource } from '../../run-profile-import.js'
import { MAX_LARGE_BODY_BYTES, readJsonBody, readRawBody } from '../../read-body.js'
import { sendJson, sendSaveFailure } from '../http.js'
import { ROOT } from '../paths.js'

/**
 * While the server holds the profile and the intelligence (storage flag candidate_data) the files are a derived projection: the two old whole-file saves are closed, every write goes
 * through PUT /api/candidate/... (scripts/candidate-store.js) with its revision. Answers true when it refused.
 */
function serverIsMaster(res) {
  if (!candidateEnabled(ROOT)) return false
  sendJson(res, 409, { ok: false, code: 'server_master', error: 'The server holds the profile now; this save route is closed. Use the app.' })
  return true
}

/** Profile import (parse, Word parse, impact), profile save, backup and reset, and the intelligence save. */
export const profileRoutes = [
  // Stateless: parses pasted text into an import draft and writes nothing. Every answer is fixed text; the text is never echoed.
  {
    id: 'profile.import-parse',
    methods: ['POST'],
    path: '/api/profile/import/parse',
    async handle(req, res) {
      const fail = (code) => {
        const { status, error } = IMPORT_ERRORS[code] ?? IMPORT_ERRORS.parse_failed
        sendJson(res, status, { ok: false, code, error })
      }
      let body
      try {
        const raw = await readRawBody(req, res, {
          limit: MAX_IMPORT_BODY_BYTES,
          tooLarge: { ok: false, code: 'too_large', error: IMPORT_ERRORS.too_large.error },
        })
        body = JSON.parse(raw.toString('utf-8') || '{}')
      } catch {
        fail('invalid_request')
        return true
      }
      const result = await parseImportSource(body?.source, body?.text)
      if (result.ok) sendJson(res, 200, { ok: true, draft: result.draft })
      else fail(result.code)
      return true
    },
  },
  // Stateless: a Word document's bytes in, an import draft out. The file is handed to the parser on stdin and never stored or logged;
  // every answer is a draft or fixed text.
  {
    id: 'profile.import-parse-docx',
    methods: ['POST'],
    path: '/api/profile/import/parse-docx',
    async handle(req, res) {
      const fail = (code) => {
        const { status, error } = IMPORT_ERRORS[code] ?? IMPORT_ERRORS.parse_failed
        sendJson(res, status, { ok: false, code, error })
      }
      let bytes
      try {
        bytes = await readRawBody(req, res, { limit: FILE_LIMITS.resume_docx, tooLarge: { ok: false, code: 'too_large', error: IMPORT_ERRORS.too_large.error } })
      } catch {
        fail('invalid_request')
        return true
      }
      const result = await parseImportFile('resume_docx', bytes)
      if (result.ok) sendJson(res, 200, { ok: true, draft: result.draft })
      else fail(result.code)
      return true
    },
  },
  // Read-only: what applying an import would do to the caches that depend on the profile (counts and versions, never text).
  {
    id: 'profile.import-impact',
    methods: ['POST'],
    path: '/api/profile/import/impact',
    async handle(req, res) {
      const fail = (code) => {
        const { status, error } = IMPORT_ERRORS[code] ?? IMPORT_ERRORS.impact_failed
        sendJson(res, status, { ok: false, code, error })
      }
      let body
      try {
        const raw = await readRawBody(req, res, { limit: MAX_LARGE_BODY_BYTES, tooLarge: { ok: false, code: 'too_large', error: IMPORT_ERRORS.too_large.error } })
        body = JSON.parse(raw.toString('utf-8') || '{}')
      } catch {
        fail('invalid_request')
        return true
      }
      const result = await importImpact(body?.before, body?.after)
      if (result.ok) sendJson(res, 200, { ok: true, impact: result.impact })
      else fail(result.code)
      return true
    },
  },
  {
    id: 'profile.save',
    methods: ['POST'],
    path: '/api/profile/save',
    async handle(req, res) {
      if (serverIsMaster(res)) return true
      try {
        const body = await readJsonBody(req, res)
        const result = saveProfileToDisk(body.profile)
        sendJson(res, 200, { ok: true, ...result })
      } catch (e) {
        sendSaveFailure(res, e)
      }
      return true
    },
  },
  // Backup taken when an import is applied: the browser's current profile (the master) is written, read back and kept (newest 10).
  // Fixed answers only.
  {
    id: 'profile.backup',
    methods: ['POST'],
    path: '/api/profile/backup',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res, { limit: MAX_LARGE_BODY_BYTES })
        const result = backupProfileForImport(ROOT, body?.profile)
        sendJson(res, 200, { ok: true, ...result })
      } catch (e) {
        const code = e instanceof BackupError ? e.code : 'invalid_profile'
        const { status, error } = BACKUP_ERRORS[code]
        sendJson(res, status, { ok: false, code, error })
      }
      return true
    },
  },
  // Moves the profile mirror, the stored CVs and the candidate intelligence into data/profile.bak-<time>.
  // Fixed answers only; nothing from the body or the disk is echoed.
  {
    id: 'profile.reset',
    methods: ['POST'],
    path: '/api/profile/reset',
    async handle(req, res) {
      const fail = (code) => {
        const { status, error } = RESET_ERRORS[code]
        sendJson(res, status, { ok: false, code, error })
      }
      let body
      try {
        body = await readJsonBody(req, res)
      } catch {
        body = null
      }
      if (body?.confirm !== RESET_CONFIRM_WORD) {
        fail('not_confirmed')
        return true
      }
      const result = runProfileReset()
      if (!result.ok) fail(result.code)
      else sendJson(res, 200, { ok: true, backup: result.backup ? `data/${result.backup}` : null })
      return true
    },
  },
  {
    id: 'profile.intelligence-save',
    methods: ['POST'],
    path: '/api/intelligence/save',
    async handle(req, res) {
      if (serverIsMaster(res)) return true
      try {
        const body = await readJsonBody(req, res)
        const result = saveIntelligenceToDisk(body.intelligence)
        sendJson(res, 200, { ok: true, ...result })
      } catch (e) {
        sendSaveFailure(res, e)
      }
      return true
    },
  },
]
