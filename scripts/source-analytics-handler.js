/**
 * GET /api/source-analytics -> per-source figures (python/job_discovery/source_analytics.py; read only, no network, no AI call).
 * `?days=N` (7, 30, 90; omitted = all time) is the period of the columns marked "in period". Answers { ok, minFitScore, days, sources: [{ source, fetched, passedFilters, seen,
 * ledgerAds, newUnique, duplicates, fit, inWindow, boards, saved, rejected, applied }], runsRead, windowKnown, limits: [...] }; each column is defined in the Python module.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadStore } from './application-store.js'
import { appliedJobIds } from '../src/modules/applications/appliedFilter.js'
import { recommendedWindowMembers } from './job-list.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PY = process.platform === 'win32' ? path.join(ROOT, '.venv/Scripts/python.exe') : path.join(ROOT, '.venv/bin/python')
const CLI = path.join(ROOT, 'python/job_discovery/source_analytics.py')
export const PERIODS = [7, 30, 90]

function runCli(options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(PY, [CLI], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
    const out = []
    const err = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.stdin.end(JSON.stringify({ appliedJobIds: [...appliedJobIds(loadStore(ROOT))], days: options.days ?? null, windowJobIds: options.windowJobIds ?? null })) // the application store and the list's window are read by Node only
    child.on('close', (code) => {
      clearTimeout(timer)
      try { resolve(JSON.parse(Buffer.concat(out).toString('utf-8').trim().split('\n').pop())) } catch { reject(new Error(`Analytics exited ${code}: ${Buffer.concat(err).toString('utf-8').slice(0, 300)}`)) }
    })
  })
}

let runner = runCli
let windowReader = recommendedWindowMembers
export function setWindowReader(fn) { windowReader = fn || recommendedWindowMembers }
export function setAnalyticsRunner(fn) { runner = fn || runCli }

export async function handleSourceAnalyticsRequest(req, res) {
  if ((req.url?.split('?')[0] ?? '') !== '/api/source-analytics') return false
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.statusCode = 405; res.end(JSON.stringify({ error: 'Use GET' })); return true }
  try {
    const asked = new URL(req.url, 'http://local').searchParams.get('days')
    const days = asked === null || asked === '' || asked === 'all' ? null : Number(asked)
    if (days !== null && !PERIODS.includes(days)) { res.statusCode = 400; res.end(JSON.stringify({ error: `days must be one of ${PERIODS.join(', ')}, or left out for all time` })); return true }
    const windowJobIds = await windowReader()
    res.statusCode = 200
    res.end(JSON.stringify(await runner({ days, windowJobIds })))
  } catch (e) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: e.message }))
  }
  return true
}
