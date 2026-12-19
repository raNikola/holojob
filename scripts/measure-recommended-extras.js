#!/usr/bin/env node
/**
 * Read-only measurement (owner brief 2026-12-11, voided applications): what the Recommended view holds on the real data by the route's own code path, and what each ad
 * beyond the window is (Saved, Keep, or something else). Counts and ids only: no title, company, link or text. Nothing is written, no model is called.
 *
 *   .venv/bin/python scripts/measure_recommended_vs_walk.py --dump-settings scripts/.measure-settings.json     (once, on the host; delete the file after)
 *   scripts/node-sandbox node scripts/measure-recommended-extras.js
 *
 * Output: { settings: { matchTarget, minFitScore }, recommended: N, window: N, extras: [{ id, why, statusAt }], timing (cold index build and later pages), voidedApplications: { ads, inRecommended: [ids] } }
 */
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { handleJobsListRequest } from './job-list.js'
import { loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { appliedJobIds } from '../src/modules/applications/appliedFilter.js'

const ROOT = '/mnt/storage/apps/holojob' // the data (read only, mounted there); the code runs from the worktree this script lives in
const CODE = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const spawnFn = (python, args, options) => spawn(python, args.map((a) => a.replace(`${ROOT}/python/`, `${CODE}/python/`)), { ...options, cwd: CODE })
const settings = JSON.parse(fs.readFileSync(new URL('./.measure-settings.json', import.meta.url), 'utf-8'))

async function ask(query) {
  const url = `/api/jobs/list?${new URLSearchParams({ mode: 'active', filters: JSON.stringify({ fitView: 'recommended' }), ...query })}`
  let body = ''
  const res = { statusCode: 0, setHeader() {}, writeHead(code) { this.statusCode = code }, end(text) { body = text } }
  await handleJobsListRequest({ method: 'GET', url }, res, '/api/jobs/list', {
    root: ROOT, python: 'python3', spawnFn, ensureView: async () => {}, readPageSize: async () => 500, readSettings: async () => settings,
  })
  const answer = JSON.parse(body)
  if (answer.ok !== true) throw new Error(`list answered: ${answer.error ?? 'not ok'}`)
  return answer
}

const rows = []
const timing = {}
for (let offset = 0; ; ) {
  const began = Date.now()
  const page = await ask({ offset: String(offset) })
  timing[offset === 0 ? 'firstPageMs' : 'laterPageMs'] = Date.now() - began // the first read builds the index (cold), the later ones are served from it
  rows.push(...page.rows)
  if (page.nextOffset === null || page.nextOffset === undefined) break
  offset = page.nextOffset
}
const store = loadStore(ROOT)
const stateByUrl = loadState(ROOT).doc.jobs
const applied = appliedJobIds(store)
const withApplication = new Set(Object.values(store.applications ?? {}).map((app) => app.posting?.jobId).filter(Boolean))
const voided = [...withApplication].filter((id) => !applied.has(id))
const extras = rows.filter((row) => row.protectedAd === true).map((row) => {
  const entry = Object.values(stateByUrl).find((e) => e.jobId === row.jobId)
  const why = [entry?.status === 'saved' || row.status === 'saved' ? 'saved' : null, entry?.keep === true || row.keptByUser === true ? 'keep' : null, applied.has(row.jobId) ? 'applied' : null, voided.includes(row.jobId) ? 'voided application' : null].filter(Boolean)
  return { id: row.jobId, why: why.length ? why.join('+') : 'other', statusAt: entry?.statusAt ?? null }
})
console.log(JSON.stringify({
  settings: { matchTarget: settings.matchTarget ?? null, minFitScore: settings.minFitScore ?? null },
  recommended: rows.length,
  window: rows.length - extras.length,
  extras,
  timing,
  voidedApplications: { ads: voided.length, inRecommended: rows.filter((row) => voided.includes(row.jobId)).map((row) => row.jobId) },
}))
