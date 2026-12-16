/**
 * /api routes: Discovery status, the discovered job list, the Re-scrape run and its history.
 *
 * Storage: `discovery.jobs` reads data/jobs/discovered_jobs.json directly (inline fs), after the view guard.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import fs from 'node:fs'
import { buildDiscoveryCommand, getDiscoveryStatus } from '../../run-discovery.js'
import { ViewUnrecoverable, ensureViewCurrent, viewUnrecoverableAnswer } from '../../view-guard.js'
import { getRun, listRuns } from '../../run-history.js'
import { cancelRescrape, rescrapeStatus, startRescrape } from '../../run-rescrape.js'
import { readJsonBody } from '../../read-body.js'
import { sendJson } from '../http.js'
import { JOBS_PATH } from '../paths.js'

/** Discovery status, the discovered job list, the Re-scrape run and the run history. */
export const discoveryRoutes = [
  {
    id: 'discovery.status',
    access: 'private',
    methods: ['GET'],
    path: '/api/discovery/status',
    async handle(req, res) {
      try {
        await ensureViewCurrent()
      } catch (e) {
        if (e instanceof ViewUnrecoverable) {
          sendJson(res, 503, viewUnrecoverableAnswer(e))
          return true
        }
        throw e
      }
      sendJson(res, 200, {
        available: true,
        ...getDiscoveryStatus(),
        command: buildDiscoveryCommand({ providers: 'serbia' }),
      })
      return true
    },
  },
  {
    id: 'discovery.jobs',
    access: 'private',
    methods: ['GET'],
    path: '/api/discovery/jobs',
    async handle(req, res) {
      try {
        await ensureViewCurrent() // the job list is a view of the ledger: never serve one that is behind it
        if (!fs.existsSync(JOBS_PATH)) {
          sendJson(res, 404, { error: 'No discovered_jobs.json yet' })
          return true
        }
        const payload = JSON.parse(fs.readFileSync(JOBS_PATH, 'utf-8'))
        sendJson(res, 200, payload)
      } catch (e) {
        if (e instanceof ViewUnrecoverable) sendJson(res, 503, viewUnrecoverableAnswer(e))
        else sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  // Re-scrape as one background run (python/run_rescrape.py): the browser starts it and reads its status.
  {
    id: 'discovery.rescrape',
    access: 'private',
    methods: ['POST'],
    path: '/api/rescrape',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const { status, body: answer } = await startRescrape(body)
        sendJson(res, status, answer)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  // Run history (S7a): read-only, slim, bounded. No lock, no process, no recovery, no ledger or staging.
  {
    id: 'discovery.runs',
    access: 'private',
    methods: ['GET'],
    path: '/api/runs',
    handle(req, res) {
      try {
        const { status, body: answer } = listRuns(new URL(req.url, 'http://localhost').searchParams)
        sendJson(res, status, answer)
      } catch {
        sendJson(res, 500, { error: 'The run history could not be read.' })
      }
      return true
    },
  },
  // One run, live (S7c): the record and its events from a cursor. Node only: no lock, no process, no recovery, no write.
  {
    id: 'discovery.run',
    access: 'private',
    methods: ['GET'],
    regex: /^\/api\/runs\/([^/]+)$/,
    handle(req, res, url, match) {
      try {
        const { status, body: answer } = getRun(match[1], new URL(req.url, 'http://localhost').searchParams)
        sendJson(res, status, answer)
      } catch {
        sendJson(res, 500, { error: 'The run could not be read.' })
      }
      return true
    },
  },
  // Cancel a running Re-scrape: writes a request file, never signals (S6). Idempotent; an unknown, finished or cancelled run changes nothing.
  {
    id: 'discovery.rescrape-cancel',
    access: 'private',
    methods: ['POST'],
    path: '/api/rescrape/cancel',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const { status, body: answer } = await cancelRescrape(body)
        sendJson(res, status, answer)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'discovery.rescrape-status',
    access: 'private',
    methods: ['GET'],
    path: '/api/rescrape/status',
    async handle(req, res) {
      try {
        const after = new URL(req.url, 'http://localhost').searchParams.get('after')
        const { status, body: answer } = await rescrapeStatus(after)
        sendJson(res, status, answer)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
