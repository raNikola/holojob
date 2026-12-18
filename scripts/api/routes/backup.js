/**
 * /api routes: Backup export and restore. Both hold the run lock; the archive code is `backup-handler.js`, loaded on first use.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { pipeline } from 'node:stream/promises'
import { RUN_ACTIVE, incompleteCommit, withRunLock } from '../../run-rescrape.js'
import { ViewUnrecoverable, ensureViewCurrent, viewUnrecoverableAnswer } from '../../view-guard.js'
import { MAX_LARGE_BODY_BYTES, readJsonBody, readRawBody } from '../../read-body.js'
import { sendJson } from '../http.js'
import { ROOT } from '../paths.js'

function retentionFailure(res, e) {
  if (e.status) sendJson(res, e.status, { ok: false, error: e.code, message: e.message })
  else sendJson(res, 500, { ok: false, error: 'retention_failed', message: 'The backups could not be read or removed.' })
}

function commitIncompleteAnswer(commit) {
  const files = commit.unreadable ? '' : ` Written: ${commit.written.join(', ') || 'none'}. Not written: ${commit.pending.join(', ') || 'none'}.`
  return {
    ok: false,
    error: 'commit_incomplete',
    message: `No backup was made: a save of the job files did not finish, so they may not match each other.${files} Run a Re-scrape to the end, then back up.`,
  }
}

/** Backup export and restore (both hold the run lock). */
export const backupRoutes = [
  {
    id: 'backup.retention',
    access: 'private',
    methods: ['GET', 'PUT'],
    path: '/api/backups/retention',
    async handle(req, res) {
      try {
        const retention = await import('../../backup-retention.js')
        if (req.method === 'PUT') retention.writeKeep(ROOT, (await readJsonBody(req, res)).keep)
        sendJson(res, 200, retention.retentionPlan(ROOT))
      } catch (e) {
        retentionFailure(res, e)
      }
      return true
    },
  },
  {
    id: 'backup.retention-apply',
    access: 'private',
    methods: ['POST'],
    path: '/api/backups/retention/apply',
    async handle(req, res) {
      try {
        const retention = await import('../../backup-retention.js')
        sendJson(res, 200, retention.applyRetention(ROOT, await readJsonBody(req, res)))
      } catch (e) {
        retentionFailure(res, e)
      }
      return true
    },
  },
  {
    id: 'backup.export',
    access: 'private',
    methods: ['POST'],
    path: '/api/backup/export',
    async handle(req, res) {
      try {
        const { createBackupStream } = await import('../../backup-handler.js')
        const body = await readJsonBody(req, res, { limit: MAX_LARGE_BODY_BYTES })
        // The lock is held until the last byte, so every file in the archive comes from one state: no run writes during it.
        let held
        try {
          held = await withRunLock(async () => {
            const unfinished = incompleteCommit()
            if (unfinished) return { refused: commitIncompleteAnswer(unfinished) }
            // The job files must agree in the archive. The pipeline lock is held, so no commit can happen during the export;
            // the rebuild takes only the view lock, so it can run under it.
            try {
              await ensureViewCurrent()
            } catch (e) {
              if (e instanceof ViewUnrecoverable) return { refused: viewUnrecoverableAnswer(e), status: 503 }
              throw e
            }
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/zip')
            res.setHeader('Content-Disposition', 'attachment; filename="holojob-backup.zip"')
            await pipeline(createBackupStream(ROOT, {
              profile: body.profile,
              intelligence: body.intelligence,
              jobs: body.jobs,
            }), res)
            return {}
          })
        } catch (e) {
          if (res.headersSent) {
            res.destroy() // the download broke off: there is no status left to send
            return true
          }
          if (e.lockUnknown) {
            sendJson(res, 503, { ok: false, error: 'lock_unknown', message: 'Could not check for a running job run, so no backup was made.' })
            return true
          }
          throw e
        }
        if (held.busy) sendJson(res, 409, RUN_ACTIVE)
        else if (held.value.refused) sendJson(res, held.value.status ?? 409, held.value.refused)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'backup.import',
    access: 'private',
    methods: ['POST'],
    path: '/api/backup/import',
    async handle(req, res) {
      try {
        const { importBackupZip } = await import('../../backup-handler.js')
        const zipBuffer = await readRawBody(req, res, { limit: MAX_LARGE_BODY_BYTES })
        if (!zipBuffer.length) {
          sendJson(res, 400, { error: 'Empty backup file' })
          return true
        }
        // A restore overwrites the job files, so it holds the run lock: no run under it, and none starts during it.
        let held
        try {
          held = await withRunLock(() => importBackupZip(ROOT, zipBuffer))
        } catch (e) {
          if (e.lockUnknown) {
            sendJson(res, 503, { ok: false, error: 'lock_unknown', message: 'Could not check for a running job run, so nothing was restored.' })
            return true
          }
          throw e
        }
        if (held.busy) {
          sendJson(res, 409, RUN_ACTIVE)
          return true
        }
        sendJson(res, 200, held.value)
      } catch (e) {
        sendJson(res, 400, { error: e.message })
      }
      return true
    },
  },
]
