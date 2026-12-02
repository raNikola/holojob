/**
 * User signals (owner brief 2026-12-02): Applied, Saved and Rejected, one line each in data/analytics/user-signals.jsonl. The lines are written by
 * python/job_scoring/signal_log.py, which fills the ad's company, title, source, region and fit from the server's own stores at the moment of the event; the
 * browser sends only what it always sent (an id). Keep is not a signal and is never passed here.
 *
 * A signal is never worth a failed request: it is handed to Python after the owner's write has succeeded, fire and forget, and every error is swallowed.
 * Tests replace the sink (`setSignalSink`).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VENV_PYTHON = process.platform === 'win32' ? path.join(CODE_ROOT, '.venv/Scripts/python.exe') : path.join(CODE_ROOT, '.venv/bin/python')
const CLI = path.join(CODE_ROOT, 'python/job_scoring/signal_log.py')

export const SIGNAL_TYPES = ['applied', 'saved', 'rejected', 'undo']
const LABELS = ['applied', 'saved', 'rejected']

// One recorder at a time: each one parses the ledger (tens of MB), so a burst of clicks is batched into the next process, not run side by side.
const queued = new Map() // root -> events waiting
let running = false

function runRecorder(root, events) {
  running = true
  const done = () => {
    running = false
    const next = queued.entries().next().value
    if (next) {
      queued.delete(next[0])
      runRecorder(next[0], next[1])
    }
  }
  const child = spawn(VENV_PYTHON, [CLI, 'record', '--root', root], { cwd: CODE_ROOT, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
  child.on('error', done)
  child.on('close', done)
  child.stdin.on('error', () => {})
  child.stdin.end(JSON.stringify({ events }))
}

function spawnRecorder(root, events) {
  if (!fs.existsSync(VENV_PYTHON)) return
  if (running) queued.set(root, [...(queued.get(root) || []), ...events])
  else runRecorder(root, events)
}

let sink = spawnRecorder

/** Tests replace the sink; pass nothing to restore it. */
export function setSignalSink(fn) {
  sink = fn || spawnRecorder
}

/** `events`: [{ type: 'applied' | 'saved' | 'rejected', jobId }] or [{ type: 'undo', undoes: <one of those>, jobId }]. Anything else is dropped here; never throws. */
export function emitSignals(root, events) {
  try {
    const clean = (events || []).filter((e) => SIGNAL_TYPES.includes(e?.type) && typeof e.jobId === 'string' && e.jobId && (e.type !== 'undo' || LABELS.includes(e.undoes)))
    if (clean.length) sink(root, clean.map(({ type, jobId, undoes }) => ({ type, jobId, ...(type === 'undo' ? { undoes } : {}), at: new Date().toISOString() })))
  } catch {
    // a signal is never worth a failed request
  }
}

/**
 * The ads whose status moved INTO saved or rejected between two states, and the ads set back to new from one of them (an `undo` that names the label it takes
 * back): `before` and `after` are the `jobs` maps of job-state.json.
 */
export function statusSignals(before, after) {
  const out = []
  for (const [key, entry] of Object.entries(after || {})) {
    const was = before?.[key]?.status ?? 'new'
    if (entry?.status === was) continue
    if (entry.status === 'saved' || entry.status === 'rejected') out.push({ type: entry.status, jobId: entry.jobId })
    else if (entry.status === 'new' && (was === 'saved' || was === 'rejected')) out.push({ type: 'undo', undoes: was, jobId: entry.jobId })
  }
  return out
}
