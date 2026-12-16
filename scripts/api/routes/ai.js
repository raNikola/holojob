/**
 * /api routes: AI: the cover-letter accept, usage, status, models, the stored-finding check, chat and the nine feature routes.
 * No storage access of its own: `run-ai.js`, `ai-gate.js` and `ai-draft-accept.js` own it.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { acceptCoverLetter } from '../../ai-draft-accept.js'
import { checkAiFinding, runAiFeature, runAiFeatureStream, runAiChat, getAiStatus, getAiModels } from '../../run-ai.js'
import { readAiUsage } from '../../ai-gate.js'
import { readJsonBody } from '../../read-body.js'
import { sendJson } from '../http.js'

const AI_ROUTES = {
  '/api/ai/job-analysis': 'jobAnalysis',
  '/api/ai/resume-enhance': 'resumeEnhancement',
  '/api/ai/cover-letter': 'coverLetter',
  '/api/ai/interview-prep': 'interviewPrep',
  '/api/ai/outreach': 'outreach',
  '/api/ai/company-intelligence': 'companyIntelligence',
  '/api/ai/career-strategy': 'careerStrategy',
  '/api/ai/skill-gap': 'skillGap',
  '/api/ai/application-strategy': 'applicationStrategy',
}

/** AI: the cover-letter accept, usage, status, models, stored-finding check, chat and the nine feature routes. */
export const aiRoutes = [
  // The AI cover letter is saved as a draft. This is the only way it becomes a document: the server re-runs the fact gate on its
  // own copy of the draft; the request is the job id and `confirm: true`.
  {
    id: 'ai.cover-letter-accept',
    access: 'private',
    methods: ['POST'],
    path: '/api/ai/cover-letter/accept',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await acceptCoverLetter({ jobId: body.jobId, confirm: body.confirm })
        sendJson(res, result.status, result.body)
      } catch (e) {
        sendJson(res, 500, { ok: false, error: e.message })
      }
      return true
    },
  },
  // AI budget gate: effective settings and today's / this month's usage (python/llm/ai_gate.py).
  {
    id: 'ai.usage',
    access: 'private',
    methods: ['GET'],
    path: '/api/ai/usage',
    async handle(req, res) {
      try {
        sendJson(res, 200, await readAiUsage())
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'ai.status',
    access: 'private',
    methods: ['GET'],
    path: '/api/ai/status',
    async handle(req, res) {
      try {
        const status = await getAiStatus()
        sendJson(res, 200, { available: true, ...status })
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'ai.models',
    access: 'private',
    methods: ['GET', 'POST'],
    path: '/api/ai/models',
    async handle(req, res) {
      try {
        const body = req.method === 'POST' ? await readJsonBody(req, res) : {}
        const result = await getAiModels(body.settings || {})
        sendJson(res, 200, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  // Read-only: is there a stored finding for these inputs? Makes no call and reserves no budget.
  {
    id: 'ai.findings-check',
    access: 'private',
    methods: ['POST'],
    path: '/api/ai/findings/check',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        sendJson(res, 200, await checkAiFinding({ feature: body.feature, context: body.context }))
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'ai.chat',
    access: 'private',
    methods: ['POST'],
    path: '/api/ai/chat',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await runAiChat({
          context: body.context,
          message: body.message || body.context?.message,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'ai.feature',
    access: 'private',
    methods: ['POST'],
    path: Object.keys(AI_ROUTES),
    async handle(req, res, url) {
      try {
        const body = await readJsonBody(req, res)
        const feature = body.feature || AI_ROUTES[url]
        if (body.stream) {
          await runAiFeatureStream(res, {
            feature,
            context: body.context,
            refresh: body.refresh === true,
          })
          return true
        }
        const result = await runAiFeature({
          feature,
          context: body.context,
          refresh: body.refresh === true,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
