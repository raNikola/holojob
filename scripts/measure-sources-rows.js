#!/usr/bin/env node
/**
 * Read-only measurement (owner brief 2026-12-11, work package "sources"): one row per ad of the Active list, as the server builds it, with what a per-source count needs.
 * Ids, provider names, match bands and states only: no title, company or text. No network, no model call, nothing is written.
 *   [{ id, provider, site, band, state }]   band: matchBandOf (high | main | low | unclear | blocked | null); state: saved | keep | other (protected through an application record that is not Applied now) | null
 * plus the Applied ads (they are in History, not in Active): { applied: [{ id, provider, site }] }.
 *
 *   scripts/node-sandbox node scripts/measure-sources-rows.js > rows.json
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { readMutedKeys } from './company-mutes.js'
import { importJobsFromFile, jobMatchKey } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { matchBandOf } from '../src/modules/jobs/qualification.js'
import { appliedJobIds } from '../src/modules/applications/appliedFilter.js'

const ROOT = '/mnt/storage/apps/holojob'
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)
const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 1024 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const stateDoc = loadState(ROOT).doc
const store = loadStore(ROOT)
const stored = importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs
const settings = readDoc('data/ai/settings.json')
const result = queryJobList({
  stored, server: answer.rows, jobStateDoc: stateDoc, mutedKeys: readMutedKeys(ROOT), applications: { status: 'ready', store, settings: loadApplicationSettings(ROOT) },
  reference: Date.now(), mode: 'active', filters: {}, classes: [], recent: false, sort: null, offset: 0, limit: 100000, withIds: true, withCounts: false, activeWindowDays: settings.activeWindowDays ?? 14,
})
const rows = result.rows.map((row) => {
  const state = stateDoc?.jobs?.[jobMatchKey(row)]
  const kind = state?.keep === true || row.keptByUser === true ? 'keep' : (state?.status ?? row.status) === 'saved' ? 'saved' : row.protectedAd === true ? 'other' : null // other: an application record that is not Applied now
  return { id: row.jobId, provider: row.provider ?? null, site: row.site ?? null, band: matchBandOf(row), state: kind }
})
const appliedIds = appliedJobIds(store)
const byId = new Map(stored.map((row) => [row.jobId, row]))
const applied = [...appliedIds].map((id) => ({ id, provider: byId.get(id)?.provider ?? null, site: byId.get(id)?.site ?? null }))
console.log(JSON.stringify({ rows, applied }))
