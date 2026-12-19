#!/usr/bin/env node
/**
 * Read-only measurement (owner brief 2026-12-11): what the Jobs list's Recommended view holds on the real data, by the route's own code path
 * (`handleJobsListRequest`, GET, ids only). No model call, nothing is written (the derived view is not rebuilt: `ensureView` is a no-op).
 * Output on stdout: JSON of ids and counts only, no title, company or text:
 *   { settings: { minFitScore, matchTarget, ... numbers }, recommended: [ids], all: [ids], counts }
 *
 *   scripts/node-sandbox node scripts/measure-recommended-list.js
 */
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { handleJobsListRequest } from './job-list.js'

const ROOT = '/mnt/storage/apps/holojob' // the data (read only, mounted there); the code runs from the worktree this script lives in
const CODE = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
// the reader script is the worktree's, the data is ROOT's
const spawnFn = (python, args, options) => spawn(python, args.map((a) => a.replace(`${ROOT}/python/`, `${CODE}/python/`)), { ...options, cwd: CODE })
// The effective Settings numbers (defaults merged, as the gate gives them), dumped by the host beside this script (the sandbox has no Python environment for the gate):
//   .venv/bin/python scripts/measure_recommended_vs_walk.py --dump-settings scripts/.measure-settings.json
const settings = JSON.parse(fs.readFileSync(new URL('./.measure-settings.json', import.meta.url), 'utf-8'))

async function ask(filters) {
  const url = `/api/jobs/list?mode=active&ids=1&filters=${encodeURIComponent(JSON.stringify(filters))}`
  let body = ''
  const res = { statusCode: 0, setHeader() {}, writeHead(code) { this.statusCode = code }, end(text) { body = text } }
  await handleJobsListRequest({ method: 'GET', url }, res, '/api/jobs/list', {
    root: ROOT, python: 'python3', spawnFn, ensureView: async () => {}, readPageSize: async () => 50, readSettings: async () => settings,
  })
  const answer = JSON.parse(body)
  if (answer.ok !== true) throw new Error(`list answered: ${answer.error ?? 'not ok'}`)
  return answer
}

const recommended = await ask({ fitView: 'recommended' })
const all = await ask({ fitView: 'all' })
const numbers = Object.fromEntries(['minFitScore', 'matchTarget', 'matchHighPercent', 'matchMainPercent', 'recommendedPercentile', 'activeWindowDays', 'allowQualification'].map((k) => [k, settings[k] ?? null]))
console.log(JSON.stringify({ settings: numbers, fitView: recommended.fitView, recommended: recommended.ids, all: all.ids, totals: { recommended: recommended.total, all: all.total } }))
