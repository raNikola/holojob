/**
 * /api routes: Local scoring: status, the scored job list, the run.
 *
 * Storage: `scoring.jobs` reads data/jobs/scored_jobs.json directly (inline fs).
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { buildScoringCommand, getScoringStatus, runScoring } from '../../run-scoring.js'
import { runHttpStatus } from '../../run-rescrape.js'
import { readJsonBody } from '../../read-body.js'
import { getAppConfig, getDemoBootstrap } from '../app-config.js'
import { sendJson } from '../http.js'
import { SCORED_PATH } from '../paths.js'
import { jobsFileExists, readJobsFile } from '../../master-store.js'

/** Local scoring: status, the scored job list, the run. */
export const scoringRoutes = [
  {
    id: 'scoring.status',
    access: 'private',
    methods: ['GET'],
    path: '/api/scoring/status',
    handle(req, res) {
      sendJson(res, 200, {
        available: true,
        ...getScoringStatus(),
        command: buildScoringCommand(),
      })
      return true
    },
  },
  {
    id: 'scoring.jobs',
    access: 'private',
    methods: ['GET'],
    path: '/api/scoring/jobs',
    handle(req, res) {
      try {
        if (getAppConfig().demoMode) {
          const bundle = getDemoBootstrap()
          if (bundle?.jobs) {
            sendJson(res, 200, bundle.jobs)
            return true
          }
        }
        if (!jobsFileExists(SCORED_PATH)) {
          sendJson(res, 404, { error: 'No scored_jobs.json yet' })
          return true
        }
        const payload = readJobsFile(SCORED_PATH) // from the database when the scored list is master there
        sendJson(res, 200, payload)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  // Local scoring only. A judge field in the body is ignored on purpose: the
  // judged run has its own route below.
  {
    id: 'scoring.run',
    access: 'private',
    methods: ['POST'],
    path: '/api/scoring/run',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await runScoring({ minScore: body.minScore })
        sendJson(res, runHttpStatus(result), result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
