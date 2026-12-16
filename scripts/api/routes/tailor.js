/**
 * /api routes: CV tailoring: status, preview, the streamed run and the plain run. No storage access of its own: the run modules own it.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { buildTailorCommand, CONFIRM_REQUIRED, getTailorStatus, mayTailor, previewTailor, runTailor, runTailorStream } from '../../run-tailor.js'
import { readJsonBody } from '../../read-body.js'
import { sendJson } from '../http.js'

/** CV tailoring: status, preview, the streamed run and the plain run. */
export const tailorRoutes = [
  {
    id: 'tailor.status',
    access: 'private',
    methods: ['GET'],
    path: '/api/tailor/status',
    handle(req, res) {
      sendJson(res, 200, {
        available: true,
        ...getTailorStatus(),
        command: buildTailorCommand({ limit: 5 }),
      })
      return true
    },
  },
  // Shows exactly what a run would send (redacted) and what the AI gate says. Calls no model.
  {
    id: 'tailor.preview',
    access: 'private',
    methods: ['POST'],
    path: '/api/tailor/preview',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await previewTailor({
          jobId: body.jobId,
          jobIds: body.jobIds,
          priority: body.priority,
          applyRecommendation: body.applyOnly ? 'Apply' : body.applyRecommendation,
          applyOnly: Boolean(body.applyOnly),
          limit: body.limit,
          profile: body.profile,
        })
        sendJson(res, result.status, result.body)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'tailor.stream',
    access: 'private',
    methods: ['POST'],
    path: '/api/tailor/stream',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        if (!mayTailor(body)) {
          sendJson(res, 409, CONFIRM_REQUIRED)
          return true
        }
        await runTailorStream(res, {
          confirm: body.confirm === true,
          noLlm: body.noLlm === true,
          jobId: body.jobId,
          jobIds: body.jobIds,
          priority: body.priority,
          applyRecommendation: body.applyOnly ? 'Apply' : body.applyRecommendation,
          applyOnly: Boolean(body.applyOnly),
          limit: body.limit,
          profile: body.profile,
        })
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'tailor.run',
    access: 'private',
    methods: ['POST'],
    path: '/api/tailor/run',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        if (!mayTailor(body)) {
          sendJson(res, 409, CONFIRM_REQUIRED)
          return true
        }
        const result = await runTailor({
          confirm: body.confirm === true,
          noLlm: body.noLlm === true,
          jobId: body.jobId,
          jobIds: body.jobIds,
          priority: body.priority,
          applyRecommendation: body.applyOnly ? 'Apply' : body.applyRecommendation,
          applyOnly: Boolean(body.applyOnly),
          limit: body.limit,
          profile: body.profile,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
