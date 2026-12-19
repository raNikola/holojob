/**
 * Starting one scheduled occurrence: the same internal start functions as the buttons (startRescrape, runScoring), with the record's trigger "scheduled".
 * A run that cannot start is SKIPPED, never queued, and a skip is written as a finished record in the run history with a fixed reason, so Activity shows it.
 *
 * Which run a set of actions starts: src/modules/schedule/recurrence.js `runKind` (one run, never two: a second would meet the first one's lock).
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runKind } from '../src/modules/schedule/recurrence.js'
import { searchCountry } from '../src/utils/searchCountry.js'
import { getRun } from './run-history.js'
import { isRunBusy, startRescrape } from './run-rescrape.js'
import { runScoring, scoringInputProblem } from './run-scoring.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VENV_PYTHON = path.join(ROOT, '.venv/bin/python')
const SCRIPT = path.join(ROOT, 'python/run_rescrape.py')
const PROFILE_PATH = path.join(ROOT, 'data/profile/candidate-profile.json')
const INTELLIGENCE_PATH = path.join(ROOT, 'data/intelligence/candidate-intelligence.json')
const RECORD_NAME = /^\d{8}T\d{6}Z-[0-9A-Za-z]{1,32}\.json$/
const SCAN = 6 // the newest records looked at to tell which run holds the lock

const runsDir = () => path.join(process.env.HOLOJOB_ANALYTICS_DIR || path.join(ROOT, 'data/analytics'), 'runs')

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

/** The country a scheduled full run searches: as the Jobs screen does (the intelligence mirror first, then the profile's location). Empty: none is passed. */
export function mirrorCountry() {
  return searchCountry(readJson(PROFILE_PATH), readJson(INTELLIGENCE_PATH)) || ''
}

/** The newest run record that still says running: { trigger, runType } or null. */
export function activeRun(dir = runsDir()) {
  let names
  try {
    names = fs.readdirSync(dir).filter((n) => RECORD_NAME.test(n)).sort().reverse().slice(0, SCAN)
  } catch {
    return null
  }
  for (const name of names) {
    const record = readJson(path.join(dir, name))
    if (record?.status === 'running') return { trigger: record.trigger ?? null, runType: record.runType ?? null }
  }
  return null
}

/** Why a start found the lock taken: the previous scheduled run, Process pending, a manual run, or something this screen cannot name. */
export function busyReason(active) {
  if (!active) return 'other_active'
  if (active.trigger === 'scheduled') return 'scheduled_active'
  if (active.runType === 'pending') return 'pending_active'
  if (active.trigger === 'manual') return 'manual_active'
  return 'other_active'
}

/** Write the skipped record of an occurrence that did not start (python `record-skip`: no lock, no data change). Resolves to the exit code. */
export function recordSkip({ runId, mode, reason, schedule, spawnFn = spawn, python = VENV_PYTHON, script = SCRIPT }) {
  return new Promise((resolve) => {
    const args = [script, 'record-skip', '--run-id', runId, '--mode', mode, '--reason', reason, '--schedule-id', schedule.id, '--scheduled-at', schedule.scheduledAt, ...(schedule.name ? ['--schedule-name', schedule.name] : [])]
    const child = spawnFn(python, args, { cwd: ROOT, stdio: 'ignore' })
    child.on('error', () => resolve(1))
    child.on('close', (code) => resolve(code ?? 1))
  })
}

/**
 * The function the scheduler's clock calls for one occurrence: { outcome: 'started', runId } or { outcome: 'skipped', reason, runId }.
 * Everything that touches the outside is a parameter, so the rules can be tested without a process.
 */
export function createStarter({
  start = startRescrape, score = runScoring, busy = isRunBusy, active = activeRun, skipRecord = recordSkip, country = mirrorCountry, newId = () => randomBytes(6).toString('hex'),
  inputProblem = scoringInputProblem, hasRecord = (runId) => runStatusOf(runId) !== null,
} = {}) {
  return async function startOccurrence(s, { scheduledAt }) {
    const kind = runKind(s.actions)
    const schedule = { id: s.id, scheduledAt, name: s.name || null }
    const mode = kind === 'score' ? 'recalculate' : kind
    const skip = async (reason) => {
      const runId = newId()
      await skipRecord({ runId, mode, reason, schedule })
      return { outcome: 'skipped', reason, runId }
    }
    if (kind === 'score') {
      const problem = inputProblem()
      if (problem) return skip(problem)
      if (await busy()) return skip(busyReason(active()))
      const runId = newId()
      // Local scoring, not awaited to its end. The process takes the lock itself: if it was taken meanwhile it exits 75, and a process that never wrote its record (it could not
      // start) leaves nothing on Activity. Either way the skip is written under the same run id, so the table and Activity agree and nothing fails silently.
      const unrecorded = (reason) => skipRecord({ runId, mode, reason, schedule })
      score({ runId, schedule })
        .then((result) => {
          if (result.exitCode === 75) return unrecorded(busyReason(active()))
          return !result.ok && !hasRecord(runId) ? unrecorded('not_started') : null
        })
        .catch(() => (hasRecord(runId) ? null : unrecorded('not_started')))
      return { outcome: 'started', runId }
    }
    const body = { mode: kind, ...(kind === 'full' && country() ? { country: country() } : {}) }
    // A start that did not confirm (504) keeps its own run id: the record may still appear and is then this occurrence's run. Only a process that ends
    // without one gets the skipped record, under that same id.
    let unconfirmedId = null
    const onNoRecord = (why) => skipRecord({ runId: unconfirmedId, mode, reason: why === 'locked' ? busyReason(active()) : 'not_started', schedule })
    const answer = await start(body, { schedule: { ...schedule, whenBudgetUsedUp: s.freeOnlyWhenBudgetUsed ? 'free' : 'skip' }, onNoRecord })
    if (answer.status === 202) return { outcome: 'started', runId: answer.body.runId }
    if (answer.status === 504 && answer.body?.runId) {
      unconfirmedId = answer.body.runId
      return { outcome: 'started', runId: unconfirmedId }
    }
    if (answer.status === 409) return skip(busyReason(active()))
    if (answer.status === 422 && answer.body?.error === 'no_intelligence') return skip('no_intelligence')
    if (answer.status === 503) return skip('not_set_up')
    return skip('not_started')
  }
}

/** A run's status as the table shows it, from its record: ok | waiting | partial | failed | skipped | running | interrupted | cancelled, or null when it cannot be read. */
export function runStatusOf(runId, options = {}) {
  if (typeof runId !== 'string' || !runId) return null
  try {
    const answer = getRun(runId, new URLSearchParams(), options)
    return answer.status === 200 ? { status: answer.body.run.status, skipReason: answer.body.run.schedule?.skipReason ?? null } : null
  } catch {
    return null
  }
}

const PROBLEM_STATUS = { failed: 'failed', interrupted: 'failed', partial: 'partial', skipped: 'skipped' }

/**
 * The scheduled runs (a skipped occurrence included) that ended Failed, Partial or Skipped after `sinceMs`: { count, failed, partial, skipped }. Status and count only,
 * read from the run records; no ad data, no names. A run still running, a cancelled one and a good one are not counted. Looks at the newest `limit` records.
 */
export function noticeCounts(sinceMs, dir = runsDir(), limit = 200) {
  const out = { count: 0, failed: 0, partial: 0, skipped: 0 }
  let names
  try {
    names = fs.readdirSync(dir).filter((x) => RECORD_NAME.test(x)).sort().reverse().slice(0, limit)
  } catch {
    return out
  }
  for (const name of names) {
    const record = readJson(path.join(dir, name))
    if (record?.trigger !== 'scheduled') continue
    const kind = PROBLEM_STATUS[record.status]
    const finished = Date.parse(record.finishedAt ?? '')
    if (!kind || !Number.isFinite(finished) || finished <= sinceMs) continue
    out[kind] += 1
    out.count += 1
  }
  return out
}

/** The paid cost of recent finished runs of one type, for the cost line: { runs, averageUsd } over the newest `n` (default 5). Runs with no recorded cost are not counted. */
export function recentRunCosts(dir = runsDir(), n = 5) {
  const out = { full: [], pending: [] }
  let names
  try {
    names = fs.readdirSync(dir).filter((x) => RECORD_NAME.test(x)).sort().reverse()
  } catch {
    names = []
  }
  for (const name of names) {
    if (out.full.length >= n && out.pending.length >= n) break
    const record = readJson(path.join(dir, name))
    const type = record?.runType === 'pending' ? 'pending' : record?.runType === 'full' || (record?.orchestrator === 'rescrape' && !record?.runType) ? 'full' : null
    const usd = record?.paid?.spentUsd
    if (!type || out[type].length >= n || !['ok', 'waiting', 'partial'].includes(record.status) || !Number.isFinite(usd) || usd < 0) continue
    if (record.schedule?.freeOnly) continue // a free-steps-only run says nothing about what a paid one costs
    out[type].push(usd)
  }
  const summary = (list) => ({ runs: list.length, averageUsd: list.length ? list.reduce((a, b) => a + b, 0) / list.length : null })
  return { full: summary(out.full), pending: summary(out.pending) }
}
