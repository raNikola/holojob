#!/usr/bin/env node
/**
 * Read only (owner brief 2026-12-10, item 4): where does an ad by public title sit, and why. Prints ad ids, the public ad title and company, the class and the
 * states that decide Applied / Active (server status, Keep, application store, copy group). No notes, links, texts or contact data. Nothing is written.
 *
 *   node scripts/measure-applied-in-active.js [dataRoot] "title fragment"
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { readMutedKeys } from './company-mutes.js'
import { importJobsFromFile, jobMatchKey } from '../src/modules/jobs/jobStorage.js'
import { composeJobList } from '../src/modules/jobs/allAds.js'
import { appliedJobIds } from '../src/modules/applications/appliedFilter.js'
import { foldApplication } from '../src/modules/applications/foldApplication.js'

const ROOT = process.argv[2] || '/mnt/storage/apps/holojob'
const FRAGMENT = (process.argv[3] || 'Mobile Games Portfolio').toLowerCase()
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)
const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 1024 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const settings = readDoc('data/ai/settings.json')
const stored = importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs
const store = loadStore(ROOT)
const state = loadState(ROOT).doc
const apps = Object.values(store?.applications ?? {})
const matches = (r) => String(r.title ?? '').toLowerCase().includes(FRAGMENT)

const routeRows = answer.rows.filter(matches)
const storedRows = stored.filter(matches)
console.log(`route rows with the title: ${routeRows.length}; stored (scored list) rows: ${storedRows.length}; applications naming such an ad: ${apps.filter((a) => matches(a.posting ?? {})).length}`)
const appliedNow = appliedJobIds(store)
const reference = Date.now()
const composed = composeJobList({ stored, server: answer.rows, applications: { status: 'ready', store, settings: loadApplicationSettings(ROOT) }, reference, activeWindowDays: settings.activeWindowDays ?? 14, jobStateDoc: state, mutedKeys: readMutedKeys(ROOT) })
const activeIds = new Set(composed.active.map((r) => r.jobId))
const ids = new Set([...routeRows, ...storedRows].map((r) => r.jobId))
for (const id of ids) {
  const route = routeRows.find((r) => r.jobId === id)
  const local = storedRows.find((r) => r.jobId === id)
  const row = route ?? local
  const key = jobMatchKey(row)
  const st = state?.jobs?.[key]
  console.log(`- ${id}: "${row.title}" / ${row.company}; class ${route?.class ?? '-'}; copyGroup ${route?.copyGroup ?? '-'}; stored ${Boolean(local)}; stored status ${local?.status ?? '-'}; server status ${st?.status ?? '-'}; keep ${st?.keep === true}; closed ${row.isClosed === true}`)
  console.log(`    application in store: ${apps.filter((a) => a.posting?.jobId === id).map((a) => `${a.id ?? '?'} voided=${foldApplication(a).voided}`).join(', ') || 'none'}; appliedJobIds has it: ${appliedNow.has(id)}; in Active: ${activeIds.has(id)}; in History (all): ${composed.all.some((r) => r.jobId === id)}`)
}
for (const a of apps.filter((x) => matches(x.posting ?? {}))) {
  console.log(`  application ${a.id ?? '?'} names job ${a.posting?.jobId}; voided ${foldApplication(a).voided}; stage ${foldApplication(a).stage ?? '-'}`)
}
const group = new Set(routeRows.map((r) => r.copyGroup).filter(Boolean))
for (const g of group) {
  const copies = answer.rows.filter((r) => r.copyGroup === g)
  console.log(`  copy group ${g}: ${copies.length} copies: ${copies.map((c) => `${c.jobId}(${c.class},${activeIds.has(c.jobId) ? 'Active' : 'not Active'})`).join(' ')}`)
}
