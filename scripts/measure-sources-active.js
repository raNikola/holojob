#!/usr/bin/env node
/**
 * Read-only measurement (owner brief 2026-12-11, sources part 2): the Active list and the Recommended view by the list route's own code, one
 * line per ad: id, provider, and the stamps the diagnosis needs. Counts and ids only (no title, company, link or text). Nothing is written to
 * data, no model is called, no network.
 *
 *   .venv/bin/python scripts/measure_recommended_vs_walk.py --dump-settings scripts/.measure-settings.json     (once, on the host; delete the file after)
 *   scripts/node-sandbox node scripts/measure-sources-active.js > OUT.json
 *
 * Output: { active: [{ id, provider, protectedAd, jobopsScore, matchPercent, qualification, band, blocked, inRecommended }], recommended: N, window: N, keys: [row field names] }
 */
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { handleJobsListRequest } from './job-list.js'

const ROOT = '/mnt/storage/apps/holojob'
const CODE = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const spawnFn = (python, args, options) => spawn(python, args.map((a) => a.replace(`${ROOT}/python/`, `${CODE}/python/`)), { ...options, cwd: CODE })
const settings = JSON.parse(fs.readFileSync(new URL('./.measure-settings.json', import.meta.url), 'utf-8'))

async function ask(filters, query) {
  const url = `/api/jobs/list?${new URLSearchParams({ mode: 'active', filters: JSON.stringify(filters), ...query })}`
  let body = ''
  const res = { statusCode: 0, setHeader() {}, writeHead(code) { this.statusCode = code }, end(text) { body = text } }
  await handleJobsListRequest({ method: 'GET', url }, res, '/api/jobs/list', {
    root: ROOT, python: 'python3', spawnFn, ensureView: async () => {}, readPageSize: async () => 500, readSettings: async () => settings,
  })
  const answer = JSON.parse(body)
  if (answer.ok !== true) throw new Error(`list answered: ${answer.error ?? 'not ok'}`)
  return answer
}
async function all(filters) {
  const rows = []
  for (let offset = 0; ; ) {
    const page = await ask(filters, { offset: String(offset) })
    rows.push(...page.rows)
    if (page.nextOffset === null || page.nextOffset === undefined) break
    offset = page.nextOffset
  }
  return rows
}
const recommended = await all({ fitView: 'recommended' })
const active = await all({})
const rec = new Set(recommended.map((r) => r.jobId))
const out = active.map((r) => ({
  id: r.jobId, provider: r.provider ?? null, protectedAd: r.protectedAd === true, isClosed: r.isClosed ?? null, historyState: r.historyState ?? null,
  rankExcluded: r.rankExcluded ?? null, jobopsScore: r.jobopsScore ?? null, matchPercent: r.matchPercent ?? null, qualification: r.qualification ?? null,
  applyRecommendation: r.applyRecommendation ?? null, readStatus: r.readStatus ?? null, matchLabel: r.matchLabel ?? null, aiEnrichment: r.aiEnrichment ?? null,
  firstSeen: r.firstSeen ?? null, blockedKinds: Array.isArray(r.blockedBy) ? r.blockedBy.map((b) => b?.kind ?? '?') : [], companyKey: r.companyKey ?? null,
  keep: r.keptByUser === true, status: r.status ?? null, inRecommended: rec.has(r.jobId),
}))
console.log(JSON.stringify({
  settings: { matchTarget: settings.matchTarget ?? null, minFitScore: settings.minFitScore ?? null, matchMainPercent: settings.matchMainPercent ?? null, matchHighPercent: settings.matchHighPercent ?? null },
  recommended: recommended.length, window: recommended.filter((r) => r.protectedAd !== true).length, activeCount: active.length,
  recommendedOnlyNotInActive: [...rec].filter((id) => !active.some((a) => a.jobId === id)).length,
  keys: Object.keys(active[0] ?? {}), active: out,
}))
