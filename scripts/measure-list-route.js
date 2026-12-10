#!/usr/bin/env node
/**
 * How long the Jobs list route takes on the real data, read only (owner brief 2026-12-10, list route 502). Runs the route's own handler (`handleJobsListRequest`)
 * with the view check switched off (it is the one step that can write) and prints, per request, the time and the status. No id, title or text is printed.
 *
 *   node scripts/measure-list-route.js [dataRoot]      (dataRoot defaults to the repo root; mount `data/` read-only when you run it in a container)
 *
 * Cold = the index is built (Python reads the ledger, Node imports the scored file). Warm = the same revision, so the index is held. The first warm
 * request with filters is the one a changed filter makes; the "More" row asks for a page after the first.
 */
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { handleJobsListRequest, clearListIndex } from './job-list.js'

const ROOT = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PYTHON = process.env.MEASURE_PYTHON || 'python3'

async function ask(body) {
  const raw = JSON.stringify(body)
  const req = Object.assign(Readable.from([Buffer.from(raw)]), { method: 'POST', url: '/api/jobs/list', headers: { 'content-length': String(raw.length) } })
  let status = 0
  let text = ''
  const res = { statusCode: 200, setHeader() {}, end(t) { status = this.statusCode; text = t } }
  const t0 = performance.now()
  await handleJobsListRequest(req, res, '/api/jobs/list', {
    root: ROOT, python: PYTHON, ensureView: async () => {}, readPageSize: async () => 50, readWindowDays: async () => 14, readMinFitScore: async () => null,
  })
  const ms = Math.round(performance.now() - t0)
  const json = JSON.parse(text)
  return { ms, status, total: json.total ?? null, viewTotal: json.counts?.viewTotal ?? null, bytes: text.length }
}

const base = { mode: 'active', offset: 0, filters: {}, classes: [], recent: false, sort: null, extraRows: [] }
const cases = [
  ['cold, Active, no filters', base],
  ['warm, Active, no filters', base],
  ['warm, Active, Search term', { ...base, filters: { searchText: ['manager'] } }],
  ['warm, Active, Search + Location', { ...base, filters: { searchText: ['manager'], location: ['remote'] } }],
  ['warm, History, no filters', { ...base, mode: 'all' }],
  ['warm, Active, second page', { ...base, offset: 50 }],
]
clearListIndex()
for (const [label, body] of cases) {
  const r = await ask(body)
  console.log(`${label.padEnd(36)} ${String(r.ms).padStart(6)} ms  status ${r.status}  total ${r.total}  M ${r.viewTotal}  ${Math.round(r.bytes / 1024)} KB`)
}
const again = []
for (let i = 0; i < 5; i += 1) again.push((await ask({ ...base, filters: { searchText: [`term${i}`] } })).ms)
console.log(`5 warm filter changes: ${again.join(', ')} ms`)
