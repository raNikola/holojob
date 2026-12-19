#!/usr/bin/env node
/**
 * Does a Python write transaction freeze the Node server? (owner decision 2026-12-15, B.) TEMP DATA ONLY: needs a root made by `scripts/measure_node_busy.py seed ROOT/data N`.
 *
 *   node scripts/measure-node-busy.mjs ROOT [seconds]
 *
 * A Python process saves the whole history ledger in a loop (the longest real write: one whole-store replace in one write transaction). Meanwhile Node runs, on the same
 * database: the DB part of the Jobs list (a read of the ledger), a Keep write (job_state, BEGIN IMMEDIATE), a health request, and the AI budget read (a Python child process).
 * Per case: how long it took, and the longest stall of the event loop (a 5 ms timer) while it ran. Prints numbers only.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeStoreDbs } from './db/storage.js'
import { setGateRunner, readAiUsage } from './ai-gate.js'
import { patchState } from './job-state-store.js'
import { readLedgerDocument } from './master-store.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(process.argv[2] ?? '')
const SECONDS = Number(process.argv[3] ?? 20)
const PYTHON = process.env.MEASURE_PYTHON || 'python3'
const STOP = path.join(ROOT, 'stop-holder')
if (ROOT === '/mnt/storage/apps/holojob' || !fs.existsSync(path.join(ROOT, 'data', 'db', 'holojob.db'))) throw new Error('give the temp root made by measure_node_busy.py seed')
process.env.HOLOJOB_DATA_DIR = path.join(ROOT, 'data')
process.env.HOLOJOB_DB_ISOLATION = '1'
setGateRunner((command) => new Promise((resolve, reject) => {
  const child = spawn(PYTHON, [path.join(HERE, '..', 'python/llm/ai_gate.py'), command], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.on('close', () => { try { resolve(JSON.parse(out.trim().split('\n').pop())) } catch (e) { reject(e) } })
  child.stdin.end('')
}))

const server = http.createServer((req, res) => res.end('ok'))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const health = () => new Promise((resolve, reject) => http.get({ port, host: '127.0.0.1', path: '/health' }, (res) => { res.resume(); res.on('end', resolve) }).on('error', reject))

let n = 0
const keepWrite = () => patchState(ROOT, { key: `url:https://x.example/${n % 300}`, jobId: `j${String(n % 300).padStart(6, '0')}`, patch: { keep: (n += 1) % 2 === 1 } })

/** Runs `fn` and reports its duration and the longest event-loop stall while it ran. */
async function measure(name, fn, times = 5) {
  const rows = []
  for (let i = 0; i < times; i += 1) {
    let last = performance.now()
    let stall = 0
    const timer = setInterval(() => { const now = performance.now(); stall = Math.max(stall, now - last - 5); last = now }, 5)
    const t0 = performance.now()
    let outcome = 'ok'
    try { await fn() } catch (err) { outcome = err?.code || err?.name || 'error' }
    const ms = performance.now() - t0
    await new Promise((r) => setTimeout(r, 20)) // lets a blocked timer report its stall
    clearInterval(timer)
    rows.push({ ms: Math.round(ms), stallMs: Math.round(stall), outcome })
  }
  const worst = rows.reduce((a, b) => (b.ms > a.ms ? b : a))
  return { name, runs: rows.length, medianMs: rows.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(rows.length / 2)], worstMs: worst.ms, worstStallMs: Math.max(...rows.map((r) => r.stallMs)), outcomes: [...new Set(rows.map((r) => r.outcome))].join(',') }
}

const cases = [
  ['Jobs list: ledger read', () => readLedgerDocument(ROOT)],
  ['Keep write', () => keepWrite()],
  ['health request while a Keep write is waiting', async () => { const w = Promise.resolve().then(keepWrite); await health(); await w }],
  ['AI budget read (Python child)', () => readAiUsage()],
]

const quiet = []
for (const [name, fn] of cases) quiet.push(await measure(`${name} (no writer)`, fn))
fs.rmSync(STOP, { force: true })
const holder = spawn(PYTHON, [path.join(HERE, 'measure_node_busy.py'), 'hold', path.join(ROOT, 'data'), STOP], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
let holderOut = ''
holder.stdout.on('data', (d) => { holderOut += d })
await new Promise((r) => { const t = setInterval(() => { if (holderOut.includes('ready')) { clearInterval(t); r() } }, 50) })
await new Promise((r) => setTimeout(r, 1500))
const busy = []
const t0 = Date.now()
for (const [name, fn] of cases) busy.push(await measure(`${name} (history write loop)`, fn, 5))
fs.writeFileSync(STOP, '')
await new Promise((r) => holder.on('close', r))
console.log(JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), requestedSeconds: SECONDS, holder: JSON.parse(holderOut.trim().split('\n').pop()), quiet, busy }, null, 1))
closeStoreDbs()
server.close()
