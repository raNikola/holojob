/**
 * The answers every /api route shares: one JSON writer (masks credentials in `error`) and the failure answer of the two save routes.
 */

import { maskErrorField } from '../secret-mask.js'

export function sendJson(res, status, data) {
  if (res.writableEnded) return // read-body.js has already answered 413
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(maskErrorField(data)))
}

/**
 * The two save routes' failures: a save the guard refused is 409 (`would_lose_data`, with the field names), a backup that could not be
 * made is 500 (`backup_failed`, nothing was written), anything else (a bad payload) stays 400. Messages hold field names, never values.
 */
export function sendSaveFailure(res, e) {
  const status = e.status === 409 || e.status === 500 ? e.status : 400
  sendJson(res, status, { error: e.message, ...(e.code ? { code: e.code } : {}), ...(Array.isArray(e.fields) ? { fields: e.fields } : {}) })
}
