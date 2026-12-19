#!/usr/bin/env node
/**
 * What each ranking-layer signal would change on the CURRENT list, at a few example values (owner brief 2026-12-01). Read only, no model call, nothing written.
 * It runs the shipped `queryJobList` and `rankingLayer.js` (not a copy of them) over the Active list as the screen builds it (the input of
 * `scripts/list-active-groups.js`), once with the layer off and once per scenario.
 *
 *   scripts/node-sandbox node scripts/measure_ranking_layer.js [--root DIR]
 *
 * Output (JSON on stdout): counts, ids and public ad titles only. Never a score of a private file, never notes, links or profile fields.
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { rankingConfigOf, signalsOf, isExpiredUnprotected, adjustmentsOf } from '../src/modules/jobs/rankingLayer.js'
import { splitMissingSkills } from '../src/modules/jobs/missingSkills.js'
import { workModeStateOf } from '../src/modules/jobs/workAuthorization.js'
import { fitScoreOf } from '../src/modules/jobs/listRanking.js'
import { isClosedAd } from '../src/modules/jobs/jobHistory.js'

const argv = process.argv.slice(2)
const rootAt = argv.indexOf('--root')
const ROOT = rootAt >= 0 && argv[rootAt + 1] ? argv[rootAt + 1] : (process.env.HOLOJOB_ROOT || '/mnt/storage/apps/holojob')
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
const ask = (ranking, fitView) => queryJobList({ ...input, filters: { fitView }, ranking })
const NOW = input.reference

const base = ask(null, 'recommended')
const baseAll = ask(null, 'all')
const baseIds = base.rows.map((r) => r.jobId)
const baseTop = baseIds.slice(0, 50)
const rowById = new Map(baseAll.rows.map((r) => [r.jobId, r]))
const titleOf = (id) => String(rowById.get(id)?.title ?? '').slice(0, 70)

const quantiles = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]) : null)
  return { n: sorted.length, min: at(0), p25: at(0.25), median: at(0.5), p75: at(0.75), max: at(1) }
}

function scenario(name, settingsPatch) {
  const config = rankingConfigOf(settingsPatch)
  const rec = ask(config, 'recommended')
  const all = ask(config, 'all')
  const ids = rec.rows.map((r) => r.jobId)
  const top = ids.slice(0, 50)
  const kept = new Set(ids)
  const dropped = baseIds.filter((id) => !kept.has(id))
  const added = ids.filter((id) => !new Set(baseIds).has(id))
  const pos = new Map(ids.map((id, i) => [id, i]))
  let moved = 0
  let sumMove = 0
  let maxMove = 0
  let leftTop50 = 0
  for (let i = 0; i < baseTop.length; i += 1) {
    const now = pos.get(baseTop[i])
    if (now === undefined || now >= 50) leftTop50 += 1
    if (now !== undefined) {
      const move = Math.abs(now - i)
      if (move > 0) moved += 1
      sumMove += move
      maxMove = Math.max(maxMove, move)
    }
  }
  const sameTop = top.filter((id, i) => id === baseTop[i]).length
  return {
    name,
    recommended: ids.length,
    deltaRecommended: ids.length - baseIds.length,
    top50: { changedPosition: moved, leftTop50, meanAbsMove: Math.round((sumMove / Math.max(1, baseTop.length)) * 10) / 10, maxMove, samePosition: sameTop },
    droppedOut: dropped.length,
    droppedSample: dropped.slice(0, 8).map((id) => ({ id, title: titleOf(id) })),
    cameIn: added.length,
    line: rec.fitView.line,
    countsFit: all.counts.fit,
  }
}

// What the signals look like on today's Recommended ads (the population the weights act on).
const recRows = base.rows
const signals = recRows.map((r) => signalsOf(r, NOW))
const ages = signals.map((s) => s.ageDays).filter((v) => v !== null)
const prevalence = {
  recommended: recRows.length,
  ageDays: quantiles(ages),
  ageUnknown: signals.filter((s) => s.ageDays === null).length,
  withReposts: signals.filter((s) => s.reposts > 0).length,
  repostsMax: Math.max(0, ...signals.map((s) => s.reposts)),
  authUnconfirmed: signals.filter((s) => s.authUnconfirmed).length,
  workModeNotStated: signals.filter((s) => s.modeNotStated).length,
}

// Closed / expired: where such ads are today.
const everything = baseAll.rows
const closedStates = {
  activeRows: everything.length,
  isClosedAd: everything.filter((r) => isClosedAd(r)).length,
  historyStateExpired: everything.filter((r) => r.historyState === 'expired').length,
  historyStateArchived: everything.filter((r) => r.historyState === 'archived').length,
  protectedAd: everything.filter((r) => r.protectedAd === true).length,
  expiredUnprotected: everything.filter((r) => isExpiredUnprotected(r)).length,
  recommendedThatIsClosedAd: recRows.filter((r) => isClosedAd(r)).length,
  recommendedThatIsExpiredState: recRows.filter((r) => r.historyState === 'expired').length,
  recommendedThatIsExpiredAndProtected: recRows.filter((r) => r.historyState === 'expired' && r.protectedAd === true).length,
  recommendedThatIsExpiredUnprotected: recRows.filter((r) => isExpiredUnprotected(r)).length,
  scoredAtOrAboveMinInAll: everything.filter((r) => fitScoreOf(r) !== null && fitScoreOf(r) >= minFitScore).length,
}

const scenarios = [
  scenario('adAge 1 per 30 days', { rankWeightAdAge: 1 }),
  scenario('adAge 2 per 30 days', { rankWeightAdAge: 2 }),
  scenario('adAge 5 per 30 days', { rankWeightAdAge: 5 }),
  scenario('reposts 2 each', { rankWeightReposts: 2 }),
  scenario('reposts 5 each', { rankWeightReposts: 5 }),
  scenario('reposts 10 each', { rankWeightReposts: 10 }),
  scenario('authUnconfirmed 5', { rankWeightAuthUnconfirmed: 5 }),
  scenario('authUnconfirmed 10', { rankWeightAuthUnconfirmed: 10 }),
  scenario('authUnconfirmed 20', { rankWeightAuthUnconfirmed: 20 }),
  scenario('modeNotStated 5', { rankWeightModeNotStated: 5 }),
  scenario('modeNotStated 10', { rankWeightModeNotStated: 10 }),
  scenario('modeNotStated 20', { rankWeightModeNotStated: 20 }),
  scenario('exclude closed/expired switch on', { rankExcludeClosed: true }),
  scenario('percentile top 10%', { recommendedPercentile: 10 }),
  scenario('percentile top 20%', { recommendedPercentile: 20 }),
  scenario('percentile top 30%', { recommendedPercentile: 30 }),
  scenario('percentile top 50%', { recommendedPercentile: 50 }),
]

// Checks that the labels of Job Details are true on today's data (counts only).
const storedRows = input.stored
const withMissing = storedRows.filter((r) => Array.isArray(r.missingSkills) && r.missingSkills.length)
const split = withMissing.map((r) => splitMissingSkills(r))
const missingCheck = {
  storedRows: storedRows.length,
  withMissingSkills: withMissing.length,
  withoutLlmFacts: withMissing.filter((r) => r.llmFacts === undefined).length,
  withFactsButNoMustHaves: withMissing.filter((r) => r.llmFacts !== undefined && !(r.llmFacts?.mustHaves || []).length).length,
  entriesRequirementsHalf: split.reduce((n, x) => n + x.unmatchedRequirements.length, 0),
  entriesKeywordHalf: split.reduce((n, x) => n + x.unnamedSkills.length, 0),
  entriesUnsplit: split.reduce((n, x) => n + x.unsplit.length, 0),
}
const modeCounts = {}
const modeSource = { boardMode: 0, adReadMode: 0, isRemoteTrue: 0, descriptionWording: 0 }
for (const r of storedRows) {
  const state = workModeStateOf(r)
  modeCounts[state] = (modeCounts[state] ?? 0) + 1
  if (state === 'onsite' || state === 'hybrid') {
    const board = String(r.workMode ?? '').toLowerCase()
    if (board && board !== 'unclear' && board !== 'unknown') modeSource.boardMode += 1
    else modeSource.adReadMode += 1
  }
  if (state === 'remote') {
    if (r.isRemote === true) modeSource.isRemoteTrue += 1
    else modeSource.descriptionWording += 1
  }
}
const boardModes = {}
for (const r of storedRows) boardModes[String(r.workMode ?? '(none)')] = (boardModes[String(r.workMode ?? '(none)')] ?? 0) + 1
// List position parity: Job Details recomputes from the stored row; the list's stamped adjustments came from the composed row.
const ones = rankingConfigOf({ rankWeightAdAge: 1, rankWeightReposts: 1, rankWeightAuthUnconfirmed: 1, rankWeightModeNotStated: 1 })
const withOnes = ask(ones, 'recommended')
const storedById = new Map(storedRows.map((r) => [r.jobId, r]))
let compared = 0
let differs = 0
for (const r of withOnes.rows) {
  const stored = storedById.get(r.jobId)
  if (!stored) continue
  compared += 1
  const a = (r.rankAdjustments ?? []).reduce((n, x) => n + x.points, 0)
  const b = adjustmentsOf(stored, ones, NOW, r.repostCount).reduce((n, x) => n + x.points, 0)
  if (Math.abs(a - b) > 0.05) differs += 1
}
const checks = { missingCheck, workMode: { states: modeCounts, source: modeSource, boardWorkModeValues: boardModes }, listPositionParity: { recommendedCompared: compared, differs, recommendedRowsNotInStored: withOnes.rows.length - compared } }

console.log(JSON.stringify({ checks, minFitScore, baseline: { recommended: baseIds.length, countsFit: baseAll.counts.fit }, prevalence, closedStates, scenarios }, null, 1))
