#!/usr/bin/env node
/**
 * Run job scoring (CLI + Vite dev API).
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jobsFileExists, readJobsFile } from './master-store.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const INTELLIGENCE_PATH = path.join(ROOT, 'data/intelligence/candidate-intelligence.json')
const JOBS_PATH = path.join(ROOT, 'data/jobs/discovered_jobs.json')
const SCORED_PATH = path.join(ROOT, 'data/jobs/scored_jobs.json')
const MANUAL_PATH = path.join(ROOT, 'data/jobs/manual_jobs.json')
const VENV_PYTHON = process.platform === 'win32' ? path.join(ROOT, '.venv/Scripts/python.exe') : path.join(ROOT, '.venv/bin/python')
const RUN_SCORING = path.join(ROOT, 'python/job_scoring/run_scoring.py')

function venvReady() {
  return fs.existsSync(VENV_PYTHON)
}

function readScoredFile() {
  if (!jobsFileExists(SCORED_PATH)) return null
  return readJobsFile(SCORED_PATH)
}

export function getScoringStatus() {
  const scored = readScoredFile()
  return {
    venvReady: venvReady(),
    intelligenceOnDisk: fs.existsSync(INTELLIGENCE_PATH),
    jobsOnDisk: fs.existsSync(JOBS_PATH),
    lastRunAt: scored?.meta?.generatedAt ?? null,
    jobCount: scored?.jobs?.length ?? 0,
    scoredPath: SCORED_PATH,
    summary: scored?.meta?.summary ?? null,
  }
}

export function buildScoringCommand() {
  return 'source .venv/bin/activate && python python/job_scoring/run_scoring.py'
}

/** Why a scoring run cannot start, as a fixed code (`not_set_up`, `no_intelligence`, `no_jobs`), or null. The scheduler records a skip for it instead of failing silently. */
export function scoringInputProblem() {
  if (!venvReady()) return 'not_set_up'
  if (!fs.existsSync(INTELLIGENCE_PATH)) return 'no_intelligence'
  if (!fs.existsSync(JOBS_PATH) && !jobsFileExists(MANUAL_PATH)) return 'no_jobs'
  return null
}

function checkInputs() {
  if (!venvReady()) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: 'Python venv not found. Run: npm run setup:jobs',
      scoredPath: SCORED_PATH,
      payload: null,
      jobCount: 0,
    }
  }

  if (!fs.existsSync(INTELLIGENCE_PATH)) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `Missing ${INTELLIGENCE_PATH}. Generate intelligence in Module 2 first.`,
      scoredPath: SCORED_PATH,
      payload: null,
      jobCount: 0,
    }
  }

  // Before the first discovery run, hand-entered jobs are a valid input on their own.
  if (!fs.existsSync(JOBS_PATH) && !jobsFileExists(MANUAL_PATH)) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `Missing ${JOBS_PATH}. Run discovery first.`,
      scoredPath: SCORED_PATH,
      payload: null,
      jobCount: 0,
    }
  }

  return null
}

/** Local scoring. Re-applies cached fit judgements; never calls a model. */
export function runScoring(opts = {}) {
  const args = [RUN_SCORING]
  // Recalculate scores leaves a minimal run record in Activity (owner brief 2026-12-09); the id is made here, the record is written by the process holding the lock.
  const runId = opts.runId ?? randomBytes(6).toString('hex')
  if (opts.record !== false) args.push('--record-run', runId)
  // The scheduler's own Recalculate scores: the same run with the record's trigger "scheduled" (an argument, never from a request body).
  if (opts.schedule) args.push('--trigger', 'scheduled', '--schedule-id', opts.schedule.id, '--scheduled-at', opts.schedule.scheduledAt, ...(opts.schedule.name ? ['--schedule-name', opts.schedule.name] : []))
  if (opts.minScore) args.push('--min-score', String(opts.minScore))
  const blocked = checkInputs()
  return blocked ? Promise.resolve(blocked) : spawnScoring(args, { readPayload: !opts.schedule })
}

function spawnScoring(args, { readPayload = true } = {}) {
  return new Promise((resolve) => {
    const chunks = { out: [], err: [] }
    const child = spawn(VENV_PYTHON, args, { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    child.stdout.on('data', (d) => chunks.out.push(d))
    child.stderr.on('data', (d) => chunks.err.push(d))
    child.on('close', (code) => {
      const stdout = Buffer.concat(chunks.out).toString('utf-8')
      const stderr = Buffer.concat(chunks.err).toString('utf-8')
      let payload = null
      let jobCount = 0
      try {
        if (readPayload && jobsFileExists(SCORED_PATH)) {
          payload = readJobsFile(SCORED_PATH)
          jobCount = payload.jobs?.length ?? 0
        }
      } catch {
        // ignore
      }
      resolve({
        ok: code === 0 && (payload !== null || !readPayload),
        exitCode: code ?? 1,
        stdout,
        stderr,
        scoredPath: SCORED_PATH,
        payload,
        jobCount,
      })
    })
    child.on('error', (err) => {
      resolve({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: err.message,
        scoredPath: SCORED_PATH,
        payload: null,
        jobCount: 0,
      })
    })
  })
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  runScoring().then((result) => {
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
    console.log(result.ok ? `\nScoring OK: ${result.jobCount} jobs` : '\nScoring failed')
    process.exit(result.ok ? 0 : 1)
  })
}
