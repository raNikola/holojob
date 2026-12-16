/**
 * /api routes: Quality audit: status, the stored report, the run. Storage goes through `run-quality-audit.js`.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { getQualityStatus, loadQualityReport, runQualityAudit } from '../../run-quality-audit.js'
import { readJsonBody } from '../../read-body.js'
import { sendJson } from '../http.js'

/** Quality audit: status, the stored report, the run. */
export const qualityRoutes = [
  {
    id: 'quality.status',
    access: 'private',
    methods: ['GET'],
    path: '/api/quality/status',
    handle(req, res) {
      try {
        sendJson(res, 200, getQualityStatus())
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'quality.report',
    access: 'private',
    methods: ['GET'],
    path: '/api/quality/report',
    handle(req, res) {
      try {
        const result = loadQualityReport()
        sendJson(res, result.ok ? 200 : 404, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'quality.run',
    access: 'private',
    methods: ['POST'],
    path: '/api/quality/run',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await runQualityAudit({
          sampleMe: Boolean(body.sampleMe),
          limit: body.limit || 0,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
