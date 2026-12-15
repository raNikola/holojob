/**
 * Routes of the Scheduled runs panel (Settings). The rules live in src/modules/schedule/recurrence.js (validation, recurrence) and scripts/schedule-store.js.
 *
 *   GET /api/schedules  -> { schedules, state: { <id>: { evaluated, seriesKey, lastAt, next, last } }, costHistory, now }   (state is runtime: the browser shows it and never sends it back)
 *   PUT /api/schedules  { schedules: [...] }  -> { ok, schedules, overlaps }   (the whole list, as the one Save button sends it)
 *
 *   GET  /api/schedules/notice       -> { ok, count, failed, partial, skipped }   scheduled runs that ended Failed, Partial or Skipped since the owner last opened Activity (status and count only)
 *   POST /api/schedules/notice/seen  -> { ok }   the owner opened Activity: the marker moves to now (runtime state on the server, the same on every device)
 *
 * 200 saved or read, 405 wrong method, 422 invalid (names the entry and the fields), 500 could not be written.
 */

import { nextOccurrence, overlaps } from '../src/modules/schedule/recurrence.js'
import { readJsonObject } from './read-body.js'
import { readNoticeSeen, reconcileState, readSchedules, readState, saveSchedules, writeNoticeSeen } from './schedule-store.js'
import { noticeCounts, recentRunCosts, runStatusOf } from './schedule-start.js'
import { scheduleService } from './schedule-service.js'

const MAX_BODY = 256 * 1024

function send(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

/** What the panel shows per schedule: the count, the next occurrence (null when paused, ended or past) and the last one with its run's status. */
export function describeState(schedules, state, now, statusOf = runStatusOf) {
  return Object.fromEntries(schedules.map((s) => {
    const entry = state.schedules[s.id]
    const evaluated = entry?.evaluated ?? 0
    const lastAt = Date.parse(entry?.lastAt ?? '') || 0
    const next = s.enabled ? nextOccurrence(s, Math.max(now, lastAt), { evaluated }) : null
    const last = entry?.last ? { ...entry.last, ...(entry.last.runId ? (statusOf(entry.last.runId) ?? {}) : {}) } : null
    return [s.id, { evaluated, seriesKey: entry?.seriesKey ?? null, lastAt: entry?.lastAt ?? null, next: next ? new Date(next.at).toISOString() : null, last }]
  }))
}

/** Returns true when it answered the request. `deps` are for the tests. */
export async function handleSchedulesRequest(req, res, deps = {}) {
  const url = req.url?.split('?')[0] ?? ''
  if (url !== '/api/schedules' && url !== '/api/schedules/notice' && url !== '/api/schedules/notice/seen') return false
  const { now = Date.now, service = scheduleService, costs = recentRunCosts, statusOf = runStatusOf, counts = noticeCounts } = deps
  if (url === '/api/schedules/notice') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET')
      send(res, 405, { error: 'Use GET' })
      return true
    }
    try {
      let seen = readNoticeSeen()
      if (!seen) { // never looked yet: from now on, so the first notice is about runs after this moment
        seen = new Date(now()).toISOString()
        writeNoticeSeen(seen)
      }
      send(res, 200, { ok: true, ...counts(Date.parse(seen)) })
    } catch (e) {
      send(res, 500, { ok: false, error: 'The notice could not be read.', detail: String(e.message).slice(0, 200) })
    }
    return true
  }
  if (url === '/api/schedules/notice/seen') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      send(res, 405, { error: 'Use POST' })
      return true
    }
    try {
      writeNoticeSeen(new Date(now()).toISOString())
      send(res, 200, { ok: true })
    } catch (e) {
      send(res, 500, { ok: false, error: 'The marker could not be written.', detail: String(e.message).slice(0, 200) })
    }
    return true
  }
  if (req.method === 'GET') {
    const schedules = readSchedules()
    send(res, 200, { schedules, state: describeState(schedules, readState(), now(), statusOf), costHistory: costs(), now: new Date(now()).toISOString() })
    return true
  }
  if (req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, PUT')
    send(res, 405, { error: 'Use GET or PUT' })
    return true
  }
  let body
  try {
    body = await readJsonObject(req, res, { limit: MAX_BODY })
  } catch (e) {
    send(res, 400, { error: e.message })
    return true
  }
  try {
    const result = saveSchedules(body.schedules)
    if (!result.ok) {
      send(res, 422, { ok: false, error: 'invalid', errors: result.errors })
      return true
    }
    reconcileState(result.schedules)
    service.reload() // the clock re-reads the list: a changed or re-enabled schedule looks ahead from now
    const state = readState()
    send(res, 200, { ok: true, schedules: result.schedules, overlaps: overlaps(result.schedules, now(), { evaluatedOf: (s) => state.schedules[s.id]?.evaluated ?? 0 }) })
  } catch (e) {
    send(res, 500, { ok: false, error: 'The schedules could not be saved.', detail: String(e.message).slice(0, 200) })
  }
  return true
}
