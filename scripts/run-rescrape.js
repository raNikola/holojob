/**
 * The background Re-scrape, Node side: start it, read its status. python/run_rescrape.py does the work and holds the lock.
 *
 * Node cannot flock, so every question about the lock goes to `run_rescrape.py reconcile` or `hold`. Node writes the mirrors the
 * browser sends, starts the orchestrator in its own session with no pipe back, and never signals a process: closing the tab
 * or restarting Node does not stop a run, and reading its status needs only the files in data/analytics/runs/.
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataPath } from './data-dir.js'
import { writeIntelligenceFile } from './save-intelligence.js'
import { writeProfileFile } from './save-profile.js'
import { candidateEnabledOrFalse, demoModeOn, syncProjections } from './candidate-store.js'
import { maskSecrets } from './secret-mask.js'
import { ensureViewCurrent } from './view-guard.js'
import { readJobsFile } from './master-store.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const VENV_PYTHON = path.join(ROOT, '.venv/bin/python')
const SCRIPT = path.join(ROOT, 'python/run_rescrape.py')
const INTELLIGENCE_PATH = () => dataPath('intelligence', 'candidate-intelligence.json')
const JOBS_PATH = () => dataPath('jobs', 'discovered_jobs.json')
const SCORED_PATH = () => dataPath('jobs', 'scored_jobs.json')

const EXIT_LOCKED = 75
const RECORD_NAME = /^\d{8}T\d{6}Z-([^/]+)\.json$/
const COMMIT_MARKER = '.commit-in-progress.json'
const PROVIDERS = /^[a-z0-9][a-z0-9_-]*(,[a-z0-9][a-z0-9_-]*)*$/i
const MAX_COUNTRY_CHARS = 100
const START_WAIT_MS = 15000
const START_POLL_MS = 50

const BUSY_TEXT = 'A job run is in progress (Re-scrape, scoring or pipeline); nothing started. Try again when it has finished.'

// `stderr` too: the older clients show that field, as they do for a run's own refusal.
export const RUN_ACTIVE = { ok: false, error: 'run_active', message: BUSY_TEXT, stderr: BUSY_TEXT }

/** A scripted run's HTTP status: exit code 75 means another run holds the lock. */
export function runHttpStatus(result) {
  if (result.ok) return 200
  return result.exitCode === EXIT_LOCKED ? 409 : 500
}

function runsDir() {
  return path.join(process.env.HOLOJOB_ANALYTICS_DIR || dataPath('analytics'), 'runs')
}

function cli(command, { python = VENV_PYTHON, script = SCRIPT, spawnFn = spawn, extra = [] } = {}) {
  return new Promise((resolve, reject) => {
    const out = []
    const child = spawnFn(python, [script, command, ...extra], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
    child.stdout.on('data', (d) => out.push(d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf-8') }))
  })
}

/** Is a run alive? Marks dead `running` records interrupted on the way (Python, holding the lock). Rejects when it cannot tell. */
export async function reconcileRuns(options) {
  const { code, stdout } = await cli('reconcile', options)
  if (code !== 0) throw new Error(`reconcile exited ${code}`)
  return JSON.parse(stdout.trim().split('\n').pop())
}

/** For the routes that write the mirrors before their run: true only when a run is known to hold the lock. Their script checks again. */
export async function isRunBusy(options) {
  try {
    return (await reconcileRuns(options)).busy
  } catch {
    return false
  }
}

/** Run `action` holding the lock. Answers { busy: true } without running it when a run holds the lock. Rejects when it cannot tell. */
export function withRunLock(action, { python = VENV_PYTHON, script = SCRIPT, spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(python, [script, 'hold'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] })
    let locked = false
    let finished = null
    let output = ''
    const unknown = (message) => Object.assign(new Error(message), { lockUnknown: true })
    child.on('error', () => reject(unknown('lock helper did not start')))
    child.stdout.on('data', async (chunk) => {
      output += chunk.toString()
      if (locked || !output.includes('locked')) return
      locked = true
      try {
        finished = { value: { busy: false, value: await action() } }
      } catch (error) {
        finished = { error }
      }
      child.stdin.end() // the lock goes when the helper sees this, or when this process dies
    })
    child.on('close', (code) => {
      if (finished?.error) reject(finished.error)
      else if (finished) resolve(finished.value)
      else if (code === EXIT_LOCKED) resolve({ busy: true })
      else reject(unknown(`lock helper exited ${code}`))
    })
  })
}

/** Reconcile when the server starts: a run that died with the last server is reported, not resumed. Never fails the start. */
export async function reconcileOnStart(options) {
  try {
    await reconcileRuns(options)
  } catch {
    // no venv in this checkout, or the data folder is missing: there is nothing to reconcile
  }
}

function writeRequestMirrors(body) {
  // While the server holds the profile and the intelligence, the copies the browser sends are ignored: the files are a projection of the database, healed here before the run reads them.
  const serverMaster = !demoModeOn() // the browser's copies are taken in demo mode only
  if (candidateEnabledOrFalse(ROOT)) syncProjections(ROOT)
  if (body.intelligence && !serverMaster) writeIntelligenceFile(body.intelligence)
  else if (!fs.existsSync(INTELLIGENCE_PATH())) return `Missing ${INTELLIGENCE_PATH()}. Generate intelligence in Module 2 first.`
  if (body.profile && !serverMaster) writeProfileFile(body.profile)
  return null
}

function recordExists(runId) {
  try {
    return fs.readdirSync(runsDir()).some((name) => RECORD_NAME.exec(name)?.[1] === runId)
  } catch {
    return false
  }
}

let starting = false

// What a start leaves running after it has answered: the run's own process, and the reconcile that follows its exit (it marks a run that crashed
// without writing its ending). It reads the environment when it starts, so a caller that changes the environment (a test, the next one) must
// wait for it: `whenIdle()`. Found 2026-12-15: that reconcile of one test swept the planted "running" record of the next.
const background = new Set()
function track() {
  let done
  const promise = new Promise((resolve) => { done = resolve })
  background.add(promise)
  promise.then(() => background.delete(promise))
  return done
}

/** Resolves when no started run's process and no reconcile after one is still going. */
export async function whenIdle(ms = 60000) {
  let timer
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('a started run did not end')), ms) })
  try { await Promise.race([Promise.all([...background]), limit]) } finally { clearTimeout(timer) }
}

/**
 * POST /api/rescrape. Answers once the orchestrator holds the lock and its record is on disk, or has refused.
 * `options.schedule` ({ id, scheduledAt, name, whenBudgetUsedUp: 'free' | 'skip' }) is how the scheduler starts the same run with the record's trigger
 * "scheduled": it is an argument of this function and never read from the request body, so the browser cannot claim it.
 */
export async function startRescrape(body = {}, options = {}) {
  const { reconcile = reconcileRuns, writeMirrors = writeRequestMirrors, spawnFn = spawn, python = VENV_PYTHON, script = SCRIPT, schedule = null, onNoRecord = null, startWaitMs = START_WAIT_MS } = options
  // "Process pending jobs" (owner brief 2026-12-09) is the same run with no discovery: no providers, no country.
  // "Check expired ads" (owner brief 2026-12-11) is the same run with no discovery and no paid step: it reads public ad pages and closes only on a proven gone signal.
  const mode = body.mode ?? 'full'
  if (mode !== 'full' && mode !== 'pending' && mode !== 'expiry') return { status: 422, body: { ok: false, error: 'invalid', field: 'mode' } }
  const providers = mode !== 'full' ? '' : (body.providers ?? 'serbia')
  const country = mode !== 'full' ? '' : (body.country ?? '')
  if (mode === 'full' && (typeof providers !== 'string' || !PROVIDERS.test(providers))) return { status: 422, body: { ok: false, error: 'invalid', field: 'providers' } }
  if (typeof country !== 'string' || country.length > MAX_COUNTRY_CHARS) return { status: 422, body: { ok: false, error: 'invalid', field: 'country' } }
  if (starting) return { status: 409, body: RUN_ACTIVE }
  starting = true
  try {
    let state
    try {
      state = await reconcile({ python, script, spawnFn })
    } catch {
      return { status: 503, body: { ok: false, error: 'no_python', message: 'The job tools are not set up on the server, so nothing started.' } }
    }
    // Before the mirrors: a request that is refused must not change an active run's input.
    if (state.busy) return { status: 409, body: RUN_ACTIVE }
    const missing = mode === 'expiry' ? null : writeMirrors(body)
    if (missing) return { status: 422, body: { ok: false, error: 'no_intelligence', message: missing } }

    const runId = randomBytes(6).toString('hex')
    const scheduled = schedule ? ['--trigger', 'scheduled', '--schedule-id', schedule.id, '--scheduled-at', schedule.scheduledAt, ...(schedule.name ? ['--schedule-name', schedule.name] : []), '--when-budget-used-up', schedule.whenBudgetUsedUp === 'skip' ? 'skip' : 'free'] : []
    const args = [script, 'start', '--run-id', runId, ...(mode !== 'full' ? ['--mode', mode] : ['--providers', providers]), ...(country ? ['--country', country] : []), ...scheduled]
    // Its own session and no pipes: nothing that happens to this process or the browser can reach the run.
    const child = spawnFn(python, args, { cwd: ROOT, detached: true, stdio: 'ignore', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    const ended = track()
    if (!child.pid) setImmediate(ended) // a stand-in child (a test double) has no process to wait for; a real one that failed to start emits 'error'
    return await new Promise((resolve) => {
      let answered = false
      let unconfirmed = false // answered 504: the run may still write its record, or end without ever doing so
      const answer = (reply) => {
        if (answered) return
        answered = true
        clearInterval(timer)
        resolve(reply)
      }
      const started = Date.now()
      const timer = setInterval(() => {
        if (recordExists(runId)) answer({ status: 202, body: { ok: true, runId } })
        else if (Date.now() - started > startWaitMs) {
          unconfirmed = true
          answer({ status: 504, body: { ok: false, error: 'no_answer', runId, message: 'The run did not confirm its start. Reload to see whether it is running.' } })
        }
      }, START_POLL_MS)
      child.on('error', () => { answer({ status: 500, body: { ok: false, error: 'failed', message: 'The run could not be started.' } }); ended() })
      child.on('exit', (code) => {
        if (unconfirmed && onNoRecord && !recordExists(runId)) Promise.resolve(onNoRecord(code === EXIT_LOCKED ? 'locked' : 'failed')).catch(() => {})
        if (code === EXIT_LOCKED) {
          answer({ status: 409, body: RUN_ACTIVE })
          ended()
        } else {
          answer(recordExists(runId) && code === 0 ? { status: 202, body: { ok: true, runId } } : { status: 500, body: { ok: false, error: 'failed', message: `The run stopped at once (exit code ${code}).` } })
          reconcile({ python, script, spawnFn }).catch(() => {}).finally(ended) // a crash that skipped the orchestrator's own ending shows as interrupted
        }
      })
      child.unref?.()
    })
  } finally {
    starting = false
  }
}

const RUN_ID = /^[0-9A-Za-z]{1,32}$/
const CANCEL_ANSWERS = {
  cancel_requested: [202, 'Cancel requested. The run stops at its next safe point. The ads it has already collected are saved, nothing else changes, and scoring is skipped.'],
  cancel_already_requested: [200, 'A cancel was already requested for this run.'],
  already_cancelled: [200, 'This run was already cancelled. Nothing changed.'],
  already_finished: [200, 'This run has already finished. Nothing changed.'],
  not_running: [200, 'This run is no longer running (it stopped without finishing). Nothing changed.'],
  not_cancellable: [409, 'Only a Re-scrape can be cancelled. Nothing changed.'],
  unknown_run: [404, 'There is no such run.'],
  invalid_run_id: [422, 'The run id is not valid.'],
}

// A Process pending jobs run collects no ads: the text must not say so.
const PENDING_CANCEL_ANSWER = [202, 'Cancel requested. The run stops at its next safe point. Paid answers already received are kept, no ad is added or removed, and scoring is skipped.']

/**
 * POST /api/rescrape/cancel {runId}. Asks the run to stop; it never signals a process (Python's orchestrator does, on seeing the
 * request). Takes no lock and writes one small file beside the run's record, so it can neither block nor corrupt the next run.
 * Every answer other than a new request changes nothing and says why.
 */
export async function cancelRescrape(body = {}, options = {}) {
  const runId = body?.runId
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) return { status: 422, body: { ok: false, error: 'invalid', field: 'runId', message: CANCEL_ANSWERS.invalid_run_id[1] } }
  let answer
  try {
    const { code, stdout } = await cli('cancel', { ...options, extra: ['--run-id', runId] })
    if (code !== 0) throw new Error(`cancel exited ${code}`)
    answer = JSON.parse(stdout.trim().split('\n').pop())
  } catch {
    return { status: 503, body: { ok: false, error: 'no_python', message: 'The job tools are not set up on the server, so nothing was cancelled.' } }
  }
  const known = answer.runType === 'pending' && answer.result === 'cancel_requested' ? PENDING_CANCEL_ANSWER : CANCEL_ANSWERS[answer.result]
  if (!known) return { status: 500, body: { ok: false, error: 'failed', message: 'The cancel request was not understood.' } }
  const [status, message] = known
  return { status, body: { ok: status < 400, result: answer.result, runId, runStatus: answer.status ?? null, message } }
}

/** The complete lines of an event log from line `after` on. A last line with no newline is not read yet; an unparsable line is skipped. */
export function readEventsFile(file, after = 0) {
  let text
  try {
    text = fs.readFileSync(file, 'utf-8')
  } catch {
    return { events: [], next: 0 }
  }
  const lines = text.split('\n')
  lines.pop() // what follows the last newline: nothing, or a torn line
  const events = []
  for (const line of lines.slice(after)) {
    try {
      events.push(JSON.parse(line))
    } catch {
      // torn by a killed writer; the line count still includes it, so the cursor stays right
    }
  }
  return { events, next: lines.length }
}

function latestRecordName() {
  try {
    return fs.readdirSync(runsDir()).filter((name) => RECORD_NAME.test(name)).sort().pop() ?? null
  } catch {
    return null
  }
}

function readJson(file) {
  try {
    return readJobsFile(file) // the scored list from the database when that store is master
  } catch {
    return null
  }
}

/** The commit marker in report form, or null. With the lock held (or no run active) a marker means a commit did not finish. */
export function incompleteCommit() {
  const file = path.join(runsDir(), COMMIT_MARKER)
  if (!fs.existsSync(file)) return null
  const marker = readJson(file)
  if (!marker || typeof marker !== 'object') return { unreadable: true, written: [], pending: [] }
  const written = marker.written ?? []
  return { runId: marker.runId ?? null, startedAt: marker.startedAt ?? null, written, pending: (marker.files ?? []).filter((name) => !written.includes(name)) }
}

/**
 * True when the scored file does not come from the latest discovery file: scoring did not finish, or did not run. Unknown is false.
 * Also false while the lock is held: a pipeline's record ends with its discovery, and its scoring is still to come.
 */
async function scoringIsBehind({ discoveredPath = JOBS_PATH(), scoredPath = SCORED_PATH(), reconcile = reconcileRuns, ensureView = ensureViewCurrent, ...options }) {
  // The run id is read from the job list, which must be the ledger's view first. If it cannot be rebuilt, nothing is claimed.
  if (discoveredPath === JOBS_PATH()) {
    try { await ensureView() } catch { return false }
  }
  const discovered = readJson(discoveredPath)?.meta?.sourceRunId
  const scoredFrom = readJson(scoredPath)?.meta?.discoveryRunId
  if (!discovered || !scoredFrom || discovered === scoredFrom) return false
  try {
    return !(await reconcile(options)).busy
  } catch {
    return false
  }
}

/** Python cleans what it writes by pattern; only this process knows the stored key values, so every string is masked here too. */
function maskStrings(value) {
  if (typeof value === 'string') return maskSecrets(value)
  if (Array.isArray(value)) return value.map(maskStrings)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskStrings(item)]))
  return value
}

/**
 * GET /api/rescrape/status?after=N: the latest run, its events from line N on, and whether it is alive. The files answer; Python
 * is asked only about a record that says running, so a finished run costs no process. Also reports a stale commit marker.
 */
export async function rescrapeStatus(after, options = {}) {
  const { reconcile = reconcileRuns } = options
  const cursor = /^\d+$/.test(String(after ?? '')) ? Number(after) : 0
  let name = latestRecordName()
  if (!name) return { status: 200, body: { ok: true, active: false, run: null, events: [], next: 0, incompleteCommit: incompleteCommit(), scoringBehind: false } }
  let run = readJson(path.join(runsDir(), name))
  let active = false
  if (run?.status === 'running') {
    try {
      active = (await reconcile(options)).busy
      if (!active) {
        name = latestRecordName()
        run = readJson(path.join(runsDir(), name))
      }
    } catch {
      active = true // it cannot tell, and the record says running: report what is written
    }
  }
  const { events, next } = readEventsFile(path.join(runsDir(), name.replace(/\.json$/, '.events.jsonl')), cursor)
  const cancelRequested = fs.existsSync(path.join(runsDir(), name.replace(/\.json$/, '.cancel')))
  const answer = { ok: true, active, run, events, next, cancelRequested, incompleteCommit: active ? null : incompleteCommit(), scoringBehind: active ? false : await scoringIsBehind(options) }
  return { status: 200, body: maskStrings(answer) }
}
