#!/usr/bin/env node
/**
 * Why the Jobs counts used to differ, read only, counts only (owner brief 2026-12-09). Prints, for the same data and the same Settings:
 *   - the stored scored list (what the old Analytics "Total Jobs" and "Scored" counted: History included, scored by the old Fit Score),
 *   - the Active list (the whole list, before the owner's filters), by the shared categories (`listFigures.js`),
 *   - the old fit counts of the Active list (open ads only), and the number shown after a default Recommended view.
 * No id, title or text is printed.
 *
 *   node scripts/measure-list-figures.js [dataRoot]      (dataRoot defaults to /mnt/storage/apps/holojob; the data is only read)
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { computeJobStats } from '../src/modules/jobs/jobStats.js'
import { fitScoreOf as oldFitScoreOf } from '../src/modules/jobs/matchScore.js'
import { rankingConfigOf } from '../src/modules/jobs/rankingLayer.js'
import { validMinFitScore } from '../src/modules/jobs/fitTier.js'
import { CATEGORY_IDS, categoryLabels } from '../src/modules/jobs/listFigures.js'

const ROOT = process.argv[2] || '/mnt/storage/apps/holojob'
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)
const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const settings = readDoc('data/ai/settings.json')
const stored = importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs
const common = {
  stored, server: answer.rows, jobStateDoc: loadState(ROOT).doc, applications: { status: 'ready', store: loadStore(ROOT), settings: loadApplicationSettings(ROOT) },
  reference: Date.now(), classes: [], recent: false, sort: null, offset: 0, limit: 1, withCounts: true,
  activeWindowDays: settings.activeWindowDays ?? 14, minFitScore: validMinFitScore(settings.minFitScore), ranking: rankingConfigOf(settings),
}
const active = queryJobList({ ...common, mode: 'active', filters: { fitView: 'all' } })
const defaultView = queryJobList({ ...common, mode: 'active', filters: {} })
const all = queryJobList({ ...common, mode: 'all', filters: {} })
const { figures, stats, fit } = active.counts

const oldStored = computeJobStats(stored, { minFitScore: common.minFitScore })
const labels = categoryLabels(figures.cuts)
console.log(`thresholds in force: high ${figures.cuts.high}, main ${figures.cuts.main}; minFitScore ${common.minFitScore}`)
console.log(`stored scored list (History included): ${stored.length} rows; old "Scored" (old Fit Score present): ${stored.filter((row) => oldFitScoreOf(row) !== null).length}; old stats.total ${oldStored.total}`)
console.log(`"All" list (Active + History): ${all.counts.baseTotal}`)
console.log(`Active list: ${active.counts.baseTotal} rows; figures.active.total ${figures.active.total}; stats.total ${stats.total}`)
for (const id of CATEGORY_IDS) console.log(`  ${labels[id].padEnd(24)} ${figures.active[id]}`)
console.log(`  Recommended (derived)    ${figures.active.recommended}`)
console.log(`Active, old open-only fit counts: all ${fit.all} (rows before the fit view, closed ads left out of the bands: recommended ${fit.recommended}, notScored ${fit.notScored}, blocked ${fit.blocked})`)
console.log(`Active, the default view with the owner's default filters: ${defaultView.total} shown; after filters: ${defaultView.counts.figures.filtered?.total}`)
