#!/usr/bin/env node
/**
 * Three order cases of the default Active list, read only, counts and ids only (owner brief 2026-12-10, A5; nothing is changed):
 *   (a) rows that say "Not read" and carry no Fit score inside the "Unclear: review these yourself" group,
 *   (b) Applied-looking rows in Active, and whether one leads the Unclear group,
 *   (c) "Ranked by fit" ads (scored, not matched yet) listed above "Match below N%" ads that have a higher Fit score.
 * The list is the server's own (`queryJobList`, default filters, the Settings ranking), the group is `defaultGroupOf`, the label is `isNotRead`. No title, company or text is printed.
 *
 *   node scripts/measure-list-order-cases.js [dataRoot]      (mount `data/` read-only when you run it in a container)
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { readMutedKeys } from './company-mutes.js'
import { foldApplication } from '../src/modules/applications/foldApplication.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { defaultGroupOf, fitScoreOf } from '../src/modules/jobs/listRanking.js'
import { isNotRead } from '../src/modules/jobs/matchScore.js'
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
const groups = []
rows.forEach((r, i) => { const g = defaultGroupOf(r); if (groups.at(-1)?.group !== g) groups.push({ group: g, start: i + 1, n: 0 }); groups.at(-1).n += 1 })
console.log('groups in order:', groups.map((g) => `${g.group} from #${g.start} (${g.n})`).join('; '))

const unclear = rows.filter((r) => defaultGroupOf(r) === 'match_unclear')
console.log(`\n(a) Unclear group: ${unclear.length} rows`)
console.log('  Not read:', tally(unclear, isNotRead), '| no Fit score (jobopsScore):', tally(unclear, (r) => fitScoreOf(r) === null))
const nr = unclear.filter((r) => isNotRead(r) && fitScoreOf(r) === null)
console.log(`  Not read and no Fit score: ${nr.length}; by qualification`, tally(nr, (r) => r.qualification), '; readStatus', tally(nr, (r) => r.readStatus ?? r.dataStatus ?? '-'), '; description empty', tally(nr, (r) => !String(r.description ?? '').trim()))
console.log('  by matchPercent present:', tally(nr, (r) => Number.isInteger(r.matchPercent)), '; ids (first 5):', nr.slice(0, 5).map((r) => r.jobId).join(','))
console.log('  all Unclear rows by qualification reason field llmFacts present:', tally(unclear, (r) => r.llmFacts !== undefined), '; aiEnrichment', tally(unclear, (r) => r.aiEnrichment ?? '-'))

const appliedLike = (r) => r.status === 'applied_manually' || Boolean(r.applicationTracking) || r.appliedOtherCopy === true
const applied = rows.filter(appliedLike)
console.log(`\n(b) Applied-looking rows in Active: ${applied.length}`)
console.log('  by group:', tally(applied, defaultGroupOf), '| by marker:', tally(applied, (r) => `${r.status === 'applied_manually' ? 'status ' : ''}${r.applicationTracking ? 'tracking ' : ''}${r.appliedOtherCopy ? 'otherCopy' : ''}`.trim()))
const first = unclear[0]
console.log(`  first row of Unclear: applied-looking ${first ? appliedLike(first) : 'n/a'}${first && appliedLike(first) ? `, id ${first.jobId}, status ${first.status}, application ${Boolean(first.applicationTracking)}, other copy ${first.appliedOtherCopy === true}` : ''}`)
for (const r of applied.filter((x) => defaultGroupOf(x) === 'match_unclear').slice(0, 5)) {
  console.log(`  - ${r.jobId}: status ${r.status}, application ${Boolean(r.applicationTracking)}, other copy ${r.appliedOtherCopy === true}, kept ${r.keptByUser === true}, position in Unclear ${unclear.indexOf(r) + 1}`)
}
const store = loadStore(ROOT)
const ids = new Set(Object.values(store?.applications ?? {}).filter((a) => a?.status !== 'voided').map((a) => a?.posting?.jobId))
console.log('  of the applied-looking rows: an application in the store names this job id:', tally(applied, (r) => ids.has(r.jobId)))

const ranked = rows.filter((r) => defaultGroupOf(r) === 'scored')
const low = rows.filter((r) => defaultGroupOf(r) === 'match_low')
const range = (list) => { const s = list.map(fitScoreOf).filter((v) => v !== null); return s.length ? `${Math.min(...s)}..${Math.max(...s)} (n ${s.length})` : 'none' }
console.log(`\n(c) Ranked by fit (scored, not matched): ${ranked.length}, Fit ${range(ranked)}; Match below: ${low.length}, Fit ${range(low)}`)
const lowFits = low.map(fitScoreOf).filter((v) => v !== null)
const rankedFits = ranked.map(fitScoreOf).filter((v) => v !== null)
const lowest = rankedFits.length ? Math.min(...rankedFits) : null
console.log(`  Match-below rows with a higher Fit than the lowest Ranked-by-fit row (${lowest}): ${lowFits.filter((v) => v > lowest).length} of ${lowFits.length}`)
const pairs = ranked.reduce((n, r) => n + lowFits.filter((v) => v > fitScoreOf(r)).length, 0)
console.log(`  pairs (a Ranked row above a Match-below row of higher Fit): ${pairs}`)
console.log('  Ranked-by-fit rows by qualification:', tally(ranked, (r) => r.qualification ?? 'none'), '| matchPercent present', tally(ranked, (r) => Number.isInteger(r.matchPercent)))

// Wider look for (b): every status the Active rows carry, the applications of the store (voided included) whose job id is in Active, and the first rows of Unclear.
console.log('\n(b, wider) status of all Active rows:', tally(rows, (r) => r.status ?? 'none'))
const everyApp = Object.values(store?.applications ?? {})
const activeIds = new Set(rows.map((r) => r.jobId))
console.log(`  applications in the store: ${everyApp.length} (by status ${JSON.stringify(tally(everyApp, (a) => a?.status ?? 'none'))}); their job ids in Active: ${everyApp.filter((a) => activeIds.has(a?.posting?.jobId)).length}`)
console.log('  first 3 rows of Unclear: status / keptByUser / saved-state / history state:', unclear.slice(0, 3).map((r) => `${r.status}/${r.keptByUser === true}/${r.serverState?.status ?? '-'}/${r.historyState ?? '-'}`).join(' | '))
console.log('  Unclear rows by status:', tally(unclear, (r) => r.status ?? 'none'))

// The applications whose ad is in Active: voided (so the ad is rightly still there) or not, and where each sits.
for (const a of everyApp.filter((x) => activeIds.has(x?.posting?.jobId))) {
  const row = rows.find((r) => r.jobId === a.posting.jobId)
  const g = defaultGroupOf(row)
  const inGroup = rows.filter((r) => defaultGroupOf(r) === g)
  console.log(`  application ${a.posting.jobId}: voided ${foldApplication(a).voided}, row status ${row.status}, group ${g}, position ${inGroup.indexOf(row) + 1} of ${inGroup.length}, application marker on row ${Boolean(row.applicationTracking)}`)
}
