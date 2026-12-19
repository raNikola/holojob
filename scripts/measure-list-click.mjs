#!/usr/bin/env node
/**
 * The pass criteria of the SQLite plan (section 10) on synthetic data, one process per run. TEMP DATA ONLY (refuses /mnt/storage/apps/holojob/data).
 *   python3 scripts/measure_recalc_commit.py --seed ROOT/data N        scored_jobs.json of N rows, shadow filled
 *   (master only) cut scored_jobs and job_state over with storage.cutover, then
 *   node --expose-gc scripts/measure-list-click.mjs ROOT master|file    and, when it creates ROOT/.write-ready, rewrite one scored row and create ROOT/.write-done
 * Prints one JSON line: cold first list, warm clicks (a changed filter, sort or page each time), RSS and heap after the first list, the rebuild after ONE scored row
 * is rewritten by a writer (the "scoring write"), and one job_state row written (Keep).
 */
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { clearListIndex, handleJobsListRequest } from './job-list.js'
import { patchState } from './job-state-store.js'

const root = path.resolve(process.argv[2])
const way = process.argv[3]
if (root === '/mnt/storage/apps/holojob' || !fs.existsSync(path.join(root, 'data', 'db', 'holojob.db'))) throw new Error('give the temp ROOT made by the --seed step (ROOT/data)')
process.env.HOLOJOB_DB_ISOLATION = '1'
const data = path.join(root, 'data')
// No Python in this process (the throwaway Node container has none): the owner's host runs the steps between the phases, see scripts/measure-list-click.sh
const NOW = Date.parse('2026-12-14T12:00:00Z')
const fakeSpawn = () => () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: { filteredFile: 'ok', counts: {} }, rows: [] }))); child.emit('close', 0) })
  return child
}
const ask = (query) => new Promise((resolve, reject) => {
  const res = { statusCode: 200, headers: {}, setHeader() {}, end(text) { resolve(JSON.parse(text)) } }
  handleJobsListRequest({ method: 'GET', url: `/api/jobs/list?${query}`, headers: {} }, res, '/api/jobs/list', {
    root, spawnFn: fakeSpawn(), ensureView: async () => {}, readPageSize: async () => 50, readWindowDays: async () => 14, readMinFitScore: async () => 70, now: () => NOW,
  }).then((ok) => { if (!ok) reject(new Error('not handled')) }, reject)
})
const q = (p) => new URLSearchParams(p).toString()
const timed = async (fn) => { const t = performance.now(); const out = await fn(); return [out, Math.round(performance.now() - t)] }
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]

const [first, cold] = await timed(() => ask(q({ mode: 'active' })))
global.gc?.(); global.gc?.()
const mem = { rssMb: Math.round(process.memoryUsage().rss / 1e6), heapMb: Math.round(process.memoryUsage().heapUsed / 1e6) }
const clicks = [
  { mode: 'active', page: '2' }, { mode: 'all' }, { mode: 'active', filters: JSON.stringify({ fitView: 'all' }) }, { mode: 'active', filters: JSON.stringify({ remoteOnly: true }) },
  { mode: 'all', page: '3' }, { mode: 'active', filters: JSON.stringify({ company: ['Acme'] }) }, { mode: 'active', filters: JSON.stringify({ searchText: ['roadmap'] }) },
].map(q)
const warm = []
const rounds = []
for (let round = 0; round < 3; round++) { const ms = []; for (const click of clicks) ms.push((await timed(() => ask(click)))[1]); warm.push(...ms); rounds.push(ms) }

// A restart of the server on the same database (MEASURE_RESTART=1): the phrases of the ad texts are already kept in it, no write phase.
if (process.env.MEASURE_RESTART === '1') {
  console.log(JSON.stringify({ way, restart: true, coldFirstListMs: cold, warmClickMedianMs: median(warm), warmClickMaxMs: Math.max(...warm), warmRounds: rounds, ...mem }))
  process.exit(0)
}
// one scored row rewritten by a writer on the host (what a scoring write is to the list cache): the list must come back without a whole rebuild
fs.writeFileSync(path.join(root, '.write-ready'), '')
while (!fs.existsSync(path.join(root, '.write-done'))) await new Promise((r) => setTimeout(r, 200))
const [, afterWrite] = await timed(() => ask(q({ mode: 'active', page: '2' })))
const [, afterWriteWarm] = await timed(() => ask(q({ mode: 'active', page: '3' })))
const jobId = first.rows?.[0]?.jobId ?? 'j0'
const keep = []
for (let i = 0; i < 5; i++) keep.push((await timed(async () => patchState(root, { key: `url:https://x.example/${i}`, jobId, patch: { status: 'saved' } }, { now: () => new Date(NOW) })))[1])
console.log(JSON.stringify({ way, coldFirstListMs: cold, warmClickMedianMs: median(warm), warmClickMaxMs: Math.max(...warm), warmRounds: rounds, ...mem, firstAfterScoringWriteMs: afterWrite, nextClickMs: afterWriteWarm, singleRowStateWriteMs: median(keep) }))
