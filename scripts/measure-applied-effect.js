#!/usr/bin/env node
/**
 * What taking the Applied ads out of the Active list changes, read only, counts only (owner decision 2026-12-09). Prints the Active list's figures with the applied ads
 * (the list as it was) and without them (the list now), the difference, and how the Recommended cut moves. No id, title or text is printed.
 *
 *   node scripts/measure-applied-effect.js [dataRoot]      (dataRoot defaults to /mnt/storage/apps/holojob; the data is only read)
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { rankingConfigOf } from '../src/modules/jobs/rankingLayer.js'
import { validMinFitScore } from '../src/modules/jobs/fitTier.js'
import { CATEGORY_IDS } from '../src/modules/jobs/listFigures.js'

const ROOT = process.argv[2] || '/mnt/storage/apps/holojob'
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)
const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const settings = readDoc('data/ai/settings.json')
const common = {
  stored: importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs, server: answer.rows, jobStateDoc: loadState(ROOT).doc,
  applications: { status: 'ready', store: loadStore(ROOT), settings: loadApplicationSettings(ROOT) },
  reference: Date.now(), classes: [], recent: false, sort: null, offset: 0, limit: 1, withCounts: true,
  activeWindowDays: settings.activeWindowDays ?? 14, minFitScore: validMinFitScore(settings.minFitScore), ranking: rankingConfigOf(settings),
}
const query = (withApplied, filters) => queryJobList({ ...common, mode: 'active', filters, withApplied })
const withApplied = query(true, { fitView: 'all' })
const now = query(false, { fitView: 'all' })
const line = (label, a, b) => console.log(`${label.padEnd(34)} ${String(a).padStart(7)} ${String(b).padStart(7)} ${String(a - b).padStart(7)}`)
console.log(`${''.padEnd(34)} ${'before'.padStart(7)} ${'now'.padStart(7)} ${'moved'.padStart(7)}`)
line('Active total', withApplied.counts.figures.active.total, now.counts.figures.active.total)
for (const id of CATEGORY_IDS) line(`  ${id}`, withApplied.counts.figures.active[id], now.counts.figures.active[id])
line('Recommended (derived figure)', withApplied.counts.figures.active.recommended, now.counts.figures.active.recommended)
line('Default view (rows shown)', query(true, {}).total, query(false, {}).total)
console.log(`matchTarget in Settings: ${settings.matchTarget ?? '(default)'}`)
const history = queryJobList({ ...common, mode: 'all', filters: {}, withCounts: false })
console.log(`History list (all ads): ${history.total}`)
