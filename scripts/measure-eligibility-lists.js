#!/usr/bin/env node
/**
 * Free measurement (Eligibility & Relevance): which ads the Jobs screen puts in which group, read only, ids and group names only.
 *
 * Runs the server's own list code (`queryJobList`, default filters, the Settings minFitScore / matchTarget / ranking the route reads) over the real data:
 *   - `active`: every ad of the Active list;
 *   - `recommended`: the ads of the Recommended window (`recommendedWindowIds` through the route's own `inRecommended` mark), Saved and Keep excluded;
 *   - `protected`: Saved, Keep and Applied ads (Applied from non-voided applications; Rejected wins over Saved and Keep), History included;
 *   - `band`: `matchBandOf` of the row (high | main | low | unclear | blocked | null), the screen's own Match band.
 * No title, company, text, note or contact is written. Used by `scripts/measure_eligibility.py`.
 *
 *   scripts/node-sandbox node scripts/measure-eligibility-lists.js [--root DIR]
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { readMutedKeys } from './company-mutes.js'
import { appliedJobIds } from '../src/modules/applications/appliedFilter.js'
import { importJobsFromFile, jobMatchKey } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { validMinFitScore } from '../src/modules/jobs/fitTier.js'
import { rankingConfigOf } from '../src/modules/jobs/rankingLayer.js'
import { matchBandOf } from '../src/modules/jobs/qualification.js'

const argv = process.argv.slice(2)
const rootAt = argv.indexOf('--root')
const ROOT = rootAt >= 0 && argv[rootAt + 1] ? argv[rootAt + 1] : (process.env.HOLOJOB_ROOT || '/mnt/storage/apps/holojob')
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)

const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const settings = fs.existsSync(`${ROOT}/data/ai/settings.json`) ? readDoc('data/ai/settings.json') : {}
const stateDoc = loadState(ROOT).doc
const store = loadStore(ROOT)
const common = {
  stored: importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs,
  server: answer.rows,
  jobStateDoc: stateDoc,
  mutedKeys: readMutedKeys(ROOT),
  applications: { status: 'ready', store, settings: loadApplicationSettings(ROOT) },
  reference: Date.now(), filters: {}, classes: [], recent: false, sort: null, offset: 0, limit: 100000, withIds: false, withCounts: true,
  activeWindowDays: settings.activeWindowDays ?? 14,
  minFitScore: validMinFitScore(settings.minFitScore),
  ranking: rankingConfigOf(settings),
}
const active = queryJobList({ ...common, mode: 'active' })
const all = queryJobList({ ...common, mode: 'all' })
const applied = appliedJobIds(store)
const protectedKind = (row) => {
  const state = stateDoc?.jobs?.[jobMatchKey(row)]
  const status = state?.status ?? row.status
  if (applied.has(row.jobId)) return 'applied'
  if (status === 'rejected') return null
  if (status === 'saved' || status === 'applied_manually') return 'saved'
  return state?.keep === true || row.keptByUser === true ? 'keep' : null
}
const rowsOut = new Map()
const note = (row, patch) => rowsOut.set(row.jobId, { id: row.jobId, ...(rowsOut.get(row.jobId) ?? {}), band: matchBandOf(row), ...patch })
for (const row of active.rows) {
  const kind = protectedKind(row)
  note(row, { active: true, recommended: row.inRecommended === true && !kind, protected: kind })
}
for (const row of all.rows) {
  const kind = protectedKind(row)
  if (kind) note(row, { protected: kind })
}
console.log(JSON.stringify({ settings: { matchTarget: settings.matchTarget ?? null, minFitScore: common.minFitScore, activeWindowDays: common.activeWindowDays }, rows: [...rowsOut.values()] }))
