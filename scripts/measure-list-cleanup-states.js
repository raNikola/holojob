#!/usr/bin/env node
/**
 * Read only, counts and ids only (owner brief 2026-12-10, packages 2 and 3; nothing is changed, nothing is written):
 *   - the Not read / Not matched yet / Unclear states of the Active list under the effective state (`matchBandOf`), against the stored `qualification` field:
 *     the stored unclear rows with no usable text must now count as Not matched yet, and every Unclear row must have usable text;
 *   - the order of All active (Fit score alone): descending Fit among the rows that are neither Blocked nor closed, unscored after the scored ones.
 * The list is the server's own (`queryJobList`, default filters, the Settings ranking), as `measure-list-order-cases.js` builds it.
 *
 *   node scripts/measure-list-cleanup-states.js [dataRoot]      (mount `data/` read-only when you run it in a container)
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { readMutedKeys } from './company-mutes.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { fitScoreOf } from '../src/modules/jobs/listRanking.js'
import { isClosedAd } from '../src/modules/jobs/jobHistory.js'
import { isNotRead } from '../src/modules/jobs/matchScore.js'
import { matchBandOf } from '../src/modules/jobs/qualification.js'
import { categoryCounts } from '../src/modules/jobs/listFigures.js'
import { rankingConfigOf } from '../src/modules/jobs/rankingLayer.js'
import { validMinFitScore } from '../src/modules/jobs/fitTier.js'

const ROOT = process.argv[2] || '/mnt/storage/apps/holojob'
const readDoc = (rel) => readJobsFile(`${ROOT}/${rel}`)
const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', ROOT], { encoding: 'utf-8', maxBuffer: 1024 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const settings = readDoc('data/ai/settings.json')
const result = queryJobList({
  stored: importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs, server: answer.rows, jobStateDoc: loadState(ROOT).doc,
  applications: { status: 'ready', store: loadStore(ROOT), settings: loadApplicationSettings(ROOT) }, mutedKeys: readMutedKeys(ROOT),
  reference: Date.now(), mode: 'active', filters: {}, classes: [], recent: false, sort: null, offset: 0, limit: 1000000, withCounts: false,
  activeWindowDays: settings.activeWindowDays ?? 14, minFitScore: validMinFitScore(settings.minFitScore), ranking: rankingConfigOf(settings),
})
const rows = result.rows
const tally = (list, f) => list.reduce((m, r) => { const k = String(f(r)); m[k] = (m[k] ?? 0) + 1; return m }, {})
console.log(`Active list: ${rows.length} rows`)

const storedUnclear = rows.filter((r) => r.qualification === 'unclear')
const storedNoText = storedUnclear.filter((r) => isNotRead(r))
console.log(`\nStored qualification "unclear": ${storedUnclear.length}; of them with no usable text (Not read): ${storedNoText.length}; no Fit score: ${storedNoText.filter((r) => fitScoreOf(r) === null).length}; description empty: ${storedNoText.filter((r) => !String(r.description ?? '').trim()).length}`)
console.log('  ids (first 5):', storedNoText.slice(0, 5).map((r) => r.jobId).join(','))
const effective = tally(rows, (r) => matchBandOf(r) ?? 'notMatched')
console.log('Effective band of the Active rows:', JSON.stringify(effective))
console.log('Effective Unclear rows that are Not read (must be 0):', rows.filter((r) => matchBandOf(r) === 'unclear' && isNotRead(r)).length)
console.log('Not matched yet rows that keep the Not read badge:', rows.filter((r) => matchBandOf(r) === null && isNotRead(r)).length, 'of', rows.filter((r) => matchBandOf(r) === null).length)
console.log('Counters (listFigures categories):', JSON.stringify(categoryCounts(rows)))

// Order: All active by the Fit score alone.
const open = rows.filter((r) => !isClosedAd(r) && (r.blockedBy || []).length === 0)
const fits = open.map(fitScoreOf)
let ascents = 0
let sawUnscored = false
let unscoredBeforeScored = 0
for (const f of fits) {
  if (f === null) sawUnscored = true
  else if (sawUnscored) unscoredBeforeScored += 1
}
const scoredFits = fits.filter((f) => f !== null)
for (let i = 1; i < scoredFits.length; i += 1) if (scoredFits[i] > scoredFits[i - 1]) ascents += 1
console.log(`\nOrder of All active (open, not Blocked): ${open.length} rows; scored ${scoredFits.length}; Fit ascents (a higher Fit below a lower one; must be 0 with the ranking layer's adjustments off): ${ascents}; unscored above a scored row: ${unscoredBeforeScored}`)
console.log('  first 5 Fit:', scoredFits.slice(0, 5).join(','), '| first 5 effective bands:', open.slice(0, 5).map((r) => matchBandOf(r) ?? 'notMatched').join(','))
const lastOpen = rows.indexOf(open.at(-1))
const tail = rows.slice(lastOpen + 1)
console.log(`  after the last open row: ${tail.length} rows, all Blocked or closed: ${tail.every((r) => isClosedAd(r) || (r.blockedBy || []).length > 0)}`)
