#!/usr/bin/env node
/**
 * File index vs slim index, on synthetic data (owner decision 2026-12-15, D). TEMP DATA ONLY. One way per process, so the heap of one never counts the other.
 *   python3 scripts/measure_recalc_commit.py --seed ROOT/data N      writes ROOT/data/jobs/scored_jobs.json (N rows) and fills the shadow
 *   node --expose-gc scripts/measure-slim-index.mjs ROOT/data file|slim
 */
import { readJobsFile } from './master-store.js'
import fs from 'node:fs'
import path from 'node:path'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'
import { readScoredTexts, readSlimScored } from './db/scored-slim.js'

const data = path.resolve(process.argv[2])
const way = process.argv[3]
if (data === '/mnt/storage/apps/holojob/data' || !fs.existsSync(path.join(data, 'db', 'holojob.db'))) throw new Error('give the temp data folder made by the --seed step')
process.env.HOLOJOB_DB_ISOLATION = '1'
const heap = () => { global.gc(); global.gc(); return Math.round(process.memoryUsage().heapUsed / 1e6) }
const time = (fn) => { const t = performance.now(); const out = fn(); return [out, Math.round(performance.now() - t)] }
const base = heap()
let held
if (way === 'file') {
  const [, ms] = time(() => { const doc = readJobsFile(path.join(data, 'jobs', 'scored_jobs.json')); held = importJobsFromFile({ meta: doc.meta, jobs: doc.jobs }, null).jobs })
  console.log(JSON.stringify({ way, rows: held.length, buildMs: ms, heapMb: heap() - base }))
} else {
  const [, cold] = time(() => { held = readSlimScored(data).jobs }) // the first build also works out the clear-remote phrase of every text
  held = null
  const [, warm] = time(() => { held = readSlimScored(data).jobs }) // a rebuild: only a changed text is read
  const [, one] = time(() => readScoredTexts(data, [held[0].jobId]))
  const [, all] = time(() => readScoredTexts(data, null).size)
  console.log(JSON.stringify({ way, rows: held.length, coldBuildMs: cold, warmBuildMs: warm, heapMb: heap() - base, textOfOneAdMs: one, allTextsForASearchMs: all }))
}
