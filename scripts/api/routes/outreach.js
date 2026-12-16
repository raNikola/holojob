/**
 * /api routes: Outreach: discover, generate, stored contacts, stats. Storage goes through `run-outreach.js`.
 *
 * Each entry is { id, methods, path | prefix | regex, handle(req, res, url, match) }; `handle` returns true when it answered and false to
 * let the next entry try (see scripts/api/router.js). The order of the entries is the order of the old if-chain: first match wins.
 */

import { runOutreachDiscover, runOutreachGenerate, getOutreachContactsFromDisk, getOutreachStats } from '../../run-outreach.js'
import { readJsonBody } from '../../read-body.js'
import { sendJson } from '../http.js'

/** Outreach: discover, generate, stored contacts, stats. */
export const outreachRoutes = [
  {
    id: 'outreach.discover',
    access: 'private',
    methods: ['POST'],
    path: '/api/outreach/discover',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        if (body.deep === true && body.acceptTosRisk !== true) {
          sendJson(res, 400, {
            error: 'Deep LinkedIn mode requires acceptTosRisk: true. See README — LinkedIn deep mode risks.',
          })
          return true
        }
        const result = await runOutreachDiscover({
          job: body.job,
          fetchPages: body.fetchPages !== false,
          deep: body.deep === true,
          // The cookie is never read from the request: runOutreachDiscover takes it from the secret store.
          acceptTosRisk: body.acceptTosRisk === true,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'outreach.generate',
    access: 'private',
    methods: ['POST'],
    path: '/api/outreach/generate',
    async handle(req, res) {
      try {
        const body = await readJsonBody(req, res)
        const result = await runOutreachGenerate({
          job: body.job,
          contact: body.contact,
          messageType: body.messageType,
        })
        sendJson(res, result.ok ? 200 : 500, result)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'outreach.contacts',
    access: 'private',
    methods: ['GET'],
    path: '/api/outreach/contacts',
    handle(req, res) {
      try {
        const contacts = getOutreachContactsFromDisk()
        sendJson(res, 200, { contacts })
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
  {
    id: 'outreach.stats',
    access: 'private',
    methods: ['GET'],
    path: '/api/outreach/stats',
    handle(req, res) {
      try {
        const stats = getOutreachStats()
        sendJson(res, 200, stats)
      } catch (e) {
        sendJson(res, 500, { error: e.message })
      }
      return true
    },
  },
]
