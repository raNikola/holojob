#!/usr/bin/env node
/**
 * The job ids of the current Recommended list and of the Active list, as the screen builds them (the shipped `queryJobList`, not a copy of it).
 * Read only, no model call, nothing written under the data directory. Used by scripts/measure_regional_rules.py.
 *
 *   scripts/node-sandbox node scripts/measure_recommended_ids.js [--root DIR] [--out FILE]
 *
 * Output (JSON to --out, or stdout): { recommended: [ids], active: [ids], minFitScore }. Ids only.
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'

const argv = process.argv.slice(2)
const arg = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : null)
const ROOT = arg('--root') || process.env.HOLOJOB_ROOT || '/mnt/storage/apps/holojob'
const OUT = arg('--out')
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)

const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const settings = fs.existsSync(`${ROOT}/data/ai/settings.json`) ? readDoc('data/ai/settings.json') : {}
const minFitScore = Number.isInteger(settings.minFitScore) ? settings.minFitScore : 70
const input = {
  stored: importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs,
  server: answer.rows,
  jobStateDoc: loadState(ROOT).doc,
  applications: { status: 'ready', store: loadStore(ROOT), settings: loadApplicationSettings(ROOT) },
  reference: Date.now(), mode: 'active', classes: [], recent: false, sort: null, offset: 0, limit: 100000, withIds: true, withCounts: true,
  activeWindowDays: settings.activeWindowDays ?? 14, minFitScore,
}
const ask = (fitView) => queryJobList({ ...input, filters: { fitView }, ranking: null })
const result = { recommended: ask('recommended').rows.map((r) => r.jobId), active: ask('all').rows.map((r) => r.jobId), minFitScore }
const text = JSON.stringify(result)
if (OUT) fs.writeFileSync(OUT, text, { mode: 0o600 })
else process.stdout.write(text)
