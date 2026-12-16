/**
 * Shared /api route handler for Vite dev middleware and production local-server.
 *
 * The routes live in scripts/api/: `table.js` is the ordered route table, `routes/<domain>.js` the handlers, `router.js` the matching rules.
 * This file is the dispatcher and the names other files import from it.
 */

import { guardApiRequest } from './request-guard.js'
import { authGate } from './auth/gate.js'
import { sendJson } from './api/http.js'
import { matchRoute } from './api/router.js'
import { API_ROUTES, SETTINGS_HANDLERS } from './api/table.js'

export { getAppConfig, getDemoBootstrap } from './api/app-config.js'
export { sendSaveFailure } from './api/http.js'
export { getPipelineHealth } from './api/routes/system.js'

/**
 * Every /api request enters here: the request checks, the auth gate, then the settings and budget handlers, then the route table.
 * The production server and the Vite dev middleware both call this and nothing else.
 */
export async function handleApiRoutes(req, res) {
  if (guardApiRequest(req, res)) return true
  if (authGate(req, res)) return true // default deny: nothing below runs without a live session, except the four public routes (scripts/auth/access.js)
  for (const { handle } of SETTINGS_HANDLERS) {
    const answered = await handle(req, res)
    if (answered) return answered
  }
  return handleApiRequest(req, res)
}

/**
 * Handle an /api/* request. Returns true if handled, false if not an API route.
 * The first route in the table that matches and answers wins; none: 404.
 */
export async function handleApiRequest(req, res) {
  const url = req.url?.split('?')[0] ?? ''

  if (!url.startsWith('/api/')) {
    return false
  }

  for (const route of API_ROUTES) {
    const match = matchRoute(route, req.method, url)
    if (match && (await route.handle(req, res, url, match))) {
      return true
    }
  }

  sendJson(res, 404, { error: 'API route not found' })
  return true
}
