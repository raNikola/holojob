#!/usr/bin/env node
/**
 * Storage baseline, Node side (TD-01, owner brief 2026-12-15). READ ONLY: opens the data files for reading, writes nothing, prints timings, counts and sizes only
 * (no id, title, company or text). Pair of `scripts/measure_storage_baseline.py`; run the SAME script again after a storage migration and compare the same keys.
 *
 * What it measures, per repeat (the route's own code, `handleJobsListRequest`, with the view check off because that is the one step that can write):
 *   - read / parse of scored_jobs.json alone (fs.readFileSync, JSON.parse), heap and RSS
 *   - the cold route: builds the index (Python all_ads.py child reads job_history.json + filtered_ads.json, Node imports the scored file)
 *   - warm requests: Active page, Search, Sort, History, Recommended window, ids-only, counts-only, second page
 *   - synthetic growth: the held index's rows duplicated in memory with new ids (SCALES), then the same queries on `queryJobList` directly
 *   - with a database (plan section 10): its size and WAL, and on a fresh process per size (1x and 5x) the route, its peak RSS, a status write, a row write,
 *     the first request after a scoring write, and write times while another process reads. Route measurements then run on a private temporary copy of the
 *     data (in --scratch, default the container's /tmp), removed at the end; the data itself is only read.
 * Output: one JSON document on stdout.
 *
 *   podman run --rm --security-opt label=disable -v <worktree>:/work:ro -v /mnt/storage/apps/holojob/data:/work/data:ro -w /work \
 *     docker.io/library/node:26-bookworm node --expose-gc scripts/measure-storage-baseline.js [--repeats 3] [--scales 1,2,5] [--min-avail-mb 6000]
 *
 * Safety: before each synthetic scale the script estimates the memory it needs from the measured 1x and stops (reporting the scale as not run) when MemAvailable
 * would fall under --min-avail-mb. A timer aborts the process cleanly if MemAvailable drops under the margin while running.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import v8 from 'node:v8'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { handleJobsListRequest, clearListIndex } from './job-list.js'
import { failedChild, keptStderr } from './measure-stderr.js'
import { connect } from './db/connect.js'
import { tx } from './db/tx.js'
import { patchState } from './job-state-store.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { importJobsFromFile } from '../src/modules/jobs/jobStorage.js'

const CODE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback }
const ROOT = arg('root', CODE)
const REPEATS = Number(arg('repeats', 3))
const SCALES = arg('scales', '1,2,5').split(',').map(Number)
const MIN_AVAIL_MB = Number(arg('min-avail-mb', 6000))
const PYTHON = process.env.MEASURE_PYTHON || 'python3'

const availMb = () => Number(/MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf-8'))[1]) / 1024
const mb = (n) => Math.round(n / 1048576)
const ms = (t0) => Math.round((performance.now() - t0) * 10) / 10
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const stat = (xs) => ({ median: median(xs), min: Math.min(...xs), max: Math.max(...xs), runs: xs })
const rss = () => mb(process.memoryUsage().rss)
const peakRss = () => mb(process.resourceUsage().maxRSS * 1024)

// With a database the route cannot run on the read-only data (it opens the database for writing), so every route measurement below runs on a private
// temporary copy of the same data, removed at the end (scripts/measure_storage_copy.py). The file reads in part 1 stay on the original.
const DATABASE = path.join(ROOT, 'data/db/holojob.db')
const CHILD = arg('child-root', null)
const scratch = !CHILD && fs.existsSync(DATABASE) ? fs.mkdtempSync(path.join(arg('scratch', os.tmpdir()), 'storage-measure-')) : null
process.on('exit', () => { if (scratch) fs.rmSync(scratch, { recursive: true, force: true }) })
function buildCopy(scale, name = `x${scale}`) {
  const dest = path.join(scratch, name)
  fs.mkdirSync(dest, { mode: 0o700 })
  for (const name of ['python', 'src', 'db']) fs.symlinkSync(path.join(CODE, name), path.join(dest, name))
  const made = spawnSync(PYTHON, [path.join(CODE, 'scripts/measure_storage_copy.py'), 'build', ROOT, dest, String(scale)], { encoding: 'utf-8' })
  if (made.status !== 0) throw new Error(`the copy at ${scale}x could not be built:\n${keptStderr(made.stderr)}`)
  return { dest, info: JSON.parse(made.stdout) }
}
const walBytes = () => { try { return fs.statSync(`${DATABASE}-wal`).size } catch { return 0 } }
const original = fs.existsSync(DATABASE) ? { database_bytes: fs.statSync(DATABASE).size, wal_bytes: walBytes() } : null // before anything here opens a copy
const copy1 = scratch ? buildCopy(1) : null
const RUN = CHILD ?? copy1?.dest ?? ROOT

const guard = setInterval(() => {
  if (availMb() < MIN_AVAIL_MB) {
    console.error(`ABORT: MemAvailable ${Math.round(availMb())} MB under the margin ${MIN_AVAIL_MB} MB`)
    process.exit(3)
  }
}, 500)

// the effective numbers the list route reads from Settings (read only; no defaults merged, so a missing key stays missing)
const settingsFile = path.join(RUN, 'data/ai/settings.json')
const settings = { jobsPageSize: 50, ...(fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf-8')) : {}) }

// the reader child runs under a tiny wrapper that prints its own peak RSS (KB) on stderr: the node image has no /usr/bin/time
const WRAP = 'import resource,subprocess,sys;r=subprocess.call(sys.argv[1:]);sys.stderr.write(str(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss));sys.exit(r)'
let childMs = 0
let childPeakKb = 0
const spawnFn = (python, args, options) => {
  const t0 = performance.now()
  const child = spawn(python, ['-c', WRAP, python, ...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stderr.on('data', (c) => { err += c })
  child.on('close', () => { childMs = ms(t0); childPeakKb = Number(err.trim().split('\n').pop()) || 0 })
  child.stderr.on('error', () => {})
  return { stdout: child.stdout, on: (...a) => child.on(...a) }
}

async function ask(body) {
  const raw = JSON.stringify(body)
  const req = Object.assign(Readable.from([Buffer.from(raw)]), { method: 'POST', url: '/api/jobs/list', headers: { 'content-length': String(raw.length) } })
  let text = ''
  const res = { statusCode: 200, setHeader() {}, end(t) { text = t } }
  const t0 = performance.now()
  await handleJobsListRequest(req, res, '/api/jobs/list', { root: RUN, python: PYTHON, spawnFn, ensureView: async () => {}, readSettings: async () => settings })
  const json = JSON.parse(text)
  if (json.ok !== true) throw new Error(`list answered: ${json.error ?? 'not ok'}`)
  return { ms: ms(t0), total: json.total ?? null, bytes: text.length }
}

const base = { mode: 'active', offset: 0, filters: {}, classes: [], recent: false, sort: null, extraRows: [] }
const QUERIES = {
  'active_first_page': base,
  'active_search_term': { ...base, filters: { searchText: ['manager'] } },
  'active_search_and_location': { ...base, filters: { searchText: ['manager'], location: ['remote'] } },
  'active_sort_title': { ...base, sort: { key: 'title', dir: 'asc' } },
  'active_recommended_window': { ...base, filters: { fitView: 'recommended' } },
  'active_all_fit': { ...base, filters: { fitView: 'all' } },
  'active_second_page': { ...base, offset: 50 },
  'history_first_page': { ...base, mode: 'all' },
  'active_ids_only': { ...base, ids: true },
  'active_counts_only': { ...base, countsOnly: true },
}

// ---- the database keys (plan section 10): one child process per data size, the real route on the copy
if (CHILD) {
  // the child has Node's default heap, as the server does: the parent's --max-old-space-size is deliberately not passed on
  const out = { heap_limit_mb: mb(v8.getHeapStatistics().heap_size_limit), peak_rss_mb: 0, warm: {} }
  // as in part 2: per repeat a fresh index, then each query once (a query asked twice in a row would measure the route's answer cache)
  const colds = []; const runs = Object.fromEntries(Object.keys(QUERIES).map((k) => [k, []]))
  for (let i = 0; i < REPEATS; i += 1) {
    clearListIndex(); global.gc?.()
    colds.push((await ask(QUERIES.active_first_page)).ms)
    for (const [k, q] of Object.entries(QUERIES)) runs[k].push((await ask(q)).ms)
  }
  out.cold_ms = median(colds)
  out.warm = Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, stat(v)]))
  out.peak_rss_mb = peakRss() // the list route alone: nothing else was read into this process
  Object.assign(out, await writes(CHILD))
  clearInterval(guard)
  console.log(JSON.stringify(out))
  process.exit(0)
}

async function writes(root) {
  const file = path.join(root, 'data/db/holojob.db')
  const statusWrite = async (i) => { const t = performance.now(); await patchState(root, { key: `url:https://measure.invalid/${i}`, jobId: `measure${i}`, patch: { status: 'saved' } }); return ms(t) }
  const status = []; for (let i = 0; i < 5; i += 1) status.push(await statusWrite(i))
  const db = connect(file)
  const id = db.prepare('SELECT job_id FROM jobs ORDER BY job_id LIMIT 1').get()?.job_id
  const row = []
  for (let i = 0; i < 5 && id; i += 1) {
    const t = performance.now()
    tx(db, 'write', () => {
      db.prepare("UPDATE jobs SET row_json = json_set(row_json, '$.measured', ?), rev = rev + 1 WHERE job_id = ?").run(i, id)
      db.prepare("INSERT INTO store_docs (store, key, value_json) VALUES ('master', 'scored_jobs.revision', '1') ON CONFLICT (store, key) DO UPDATE SET value_json = CAST(value_json AS INTEGER) + 1").run()
    })
    row.push(ms(t))
  }
  db.close()
  // the first request after a scoring write: the known, accepted deviation (reported, never a criterion)
  const t0 = performance.now(); await ask(QUERIES.active_first_page); const afterWrite = ms(t0)
  // writer wait under a concurrent read: another process holds read transactions over the whole list while status writes go on
  const stop = path.join(root, 'stop-reading')
  const reader = spawn(PYTHON, [path.join(CODE, 'scripts/measure_storage_copy.py'), 'read-loop', file, stop], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve, reject) => { reader.stdout.once('data', resolve); reader.on('close', () => reject(new Error('the reader did not start'))) })
  const waited = []; for (let i = 100; i < 140; i += 1) waited.push(await statusWrite(i))
  fs.writeFileSync(stop, '')
  await new Promise((resolve) => reader.on('close', resolve))
  return { status_update_ms: stat(status), row_update_ms: row.length ? stat(row) : null, after_scoring_write_first_request_ms: afterWrite, writer_under_read_ms: { median: median(waited), max: Math.max(...waited), writes: waited.length } }
}

const out = { env: { node: process.version, cpus: 'see python script', totalMemMb: mb(Number(/MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf-8'))[1]) * 1024), availAtStartMb: Math.round(availMb()), minAvailMb: MIN_AVAIL_MB, repeats: REPEATS }, files: {}, readParse: {}, cold: {}, warm: {}, growth: {} }
const scoredFile = path.join(ROOT, 'data/jobs/scored_jobs.json')
out.env.sqlite = process.versions.sqlite ?? null
out.files.scored_jobs_bytes = fs.statSync(scoredFile).size

// 1. read and parse of the scored file alone
{
  const reads = []; const parses = []; const heaps = []
  for (let i = 0; i < REPEATS; i += 1) {
    global.gc?.()
    const before = process.memoryUsage().heapUsed
    let t0 = performance.now(); const text = fs.readFileSync(scoredFile, 'utf-8'); reads.push(ms(t0))
    t0 = performance.now(); const doc = JSON.parse(text); parses.push(ms(t0))
    heaps.push(mb(process.memoryUsage().heapUsed - before))
    out.files.scored_rows = doc.jobs.length
  }
  out.readParse.scored_read_ms = stat(reads); out.readParse.scored_parse_ms = stat(parses); out.readParse.scored_heap_delta_mb = stat(heaps)
  out.readParse.peak_rss_mb_so_far = peakRss()
}

// 2. cold route, then warm requests
const coldRuns = []; const warmRuns = Object.fromEntries(Object.keys(QUERIES).map((k) => [k, []]))
let python = {}
for (let i = 0; i < REPEATS; i += 1) {
  clearListIndex(); global.gc?.()
  const r = await ask(QUERIES.active_first_page)
  coldRuns.push(r.ms); python = { child_wall_ms: childMs, child_peak_rss_mb: Math.round(childPeakKb / 1024) }
  out.cold.active_total = r.total
  for (const [k, q] of Object.entries(QUERIES)) warmRuns[k].push((await ask(q)).ms)
}
out.cold.route_ms = stat(coldRuns); out.cold.python_all_ads_last_run = python; out.cold.node_rss_after_mb = rss(); out.cold.node_peak_rss_mb = peakRss()
out.warm = Object.fromEntries(Object.entries(warmRuns).map(([k, v]) => [k, stat(v)]))

// 3. synthetic growth: the held index duplicated in memory with new ids (never written)
{
  // the parsed file is not part of the index: it goes out of scope here, so the heap figures are the index alone
  const stored1 = (() => { const doc = JSON.parse(fs.readFileSync(scoredFile, 'utf-8')); return importJobsFromFile({ meta: doc.meta, jobs: doc.jobs }, null).jobs })()
  // the server rows (ledger side) come from the route's own index by one more cold read
  const answer = await new Promise((resolve, reject) => {
    const c = spawn(PYTHON, [path.join(RUN, 'python/job_discovery/all_ads.py'), '--root', RUN], { stdio: ['ignore', 'pipe', 'ignore'] })
    const chunks = []; c.stdout.on('data', (d) => chunks.push(d)); c.on('close', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')))); c.on('error', reject)
  })
  const server1 = answer.rows
  global.gc?.()
  out.growth.rows_1x = { stored: stored1.length, server: server1.length, heap_after_load_mb: mb(process.memoryUsage().heapUsed) }
  // a deep copy per record (structuredClone): a shallow copy would share the nested objects and the text, and the memory would not grow with the scale
  const dup = (rows, copy) => rows.map((r) => { const x = structuredClone(r); x.jobId = `${r.jobId}~${copy}`; return x })
  const now = Date.now()
  const query = (stored, server, extra) => queryJobList({
    stored, server, applications: { status: 'ready', store: { applications: [] }, settings: {} }, jobStateDoc: null, mutedKeys: null, reference: now, mode: 'active',
    filters: {}, recent: false, sort: null, offset: 0, limit: 50, withIds: false, withCounts: true, activeWindowDays: Number(settings.activeWindowDays) || 14, minFitScore: Number(settings.minFitScore) || 70, ranking: null, ...extra,
  })
  let heapPerX = null
  for (const scale of SCALES) {
    global.gc?.()
    const base0 = process.memoryUsage().heapUsed
    const need = heapPerX ? heapPerX * scale : null
    if (need !== null && availMb() - need < MIN_AVAIL_MB) { out.growth[`scale_${scale}x`] = { skipped: `needs about ${Math.round(need)} MB, only ${Math.round(availMb())} MB available over a ${MIN_AVAIL_MB} MB margin` }; continue }
    let stored = stored1; let server = server1
    if (scale > 1) {
      stored = [...stored1]; server = [...server1]
      for (let c = 1; c < scale; c += 1) { stored.push(...dup(stored1, c)); server.push(...dup(server1, c)) }
    }
    const heapMb = mb(process.memoryUsage().heapUsed)
    if (scale === 1) heapPerX = heapMb
    const cases = { first_page: {}, search_term: { filters: { searchText: ['manager'] } }, sort_title: { sort: { key: 'title', dir: 'asc' } }, recommended: { filters: { fitView: 'recommended' } }, history: { mode: 'all' } }
    const res = {}
    for (const [k, extra] of Object.entries(cases)) {
      const runs = []
      for (let i = 0; i < (scale <= 2 ? REPEATS : 1); i += 1) { const t0 = performance.now(); query(stored, server, extra); runs.push(ms(t0)) }
      res[`${k}_ms`] = stat(runs)
    }
    out.growth[`scale_${scale}x`] = { stored_rows: stored.length, server_rows: server.length, heap_mb: heapMb, rss_mb: rss(), ...res }
    void base0
  }
  out.growth.peak_rss_mb = peakRss()
}
// 4. the database keys: its size and WAL, then the route, the writes and the concurrent reader at 1x and 5x, each in a fresh process on its own copy
if (copy1) {
  out.database = { ...original, job_rows: copy1.info.job_rows, quick_check: copy1.info.quick_check, scales: {} }
  for (const scale of [1, 5]) {
    const need = scale * (out.database.peak_1x_mb ?? 1500)
    if (availMb() - need < MIN_AVAIL_MB) { out.database.scales[`${scale}x`] = { skipped: `needs about ${Math.round(need)} MB over the ${MIN_AVAIL_MB} MB margin, ${Math.round(availMb())} MB available` }; continue }
    const copy = buildCopy(scale, `database-x${scale}`)
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child-root', copy.dest, '--repeats', String(REPEATS), '--min-avail-mb', String(MIN_AVAIL_MB)], { encoding: 'utf-8', maxBuffer: 1 << 24 })
    out.database.scales[`${scale}x`] = child.status === 0 ? { ...copy.info, ...JSON.parse(child.stdout.trim().split('\n').pop()) } : failedChild(child)
    if (scale === 1) out.database.peak_1x_mb = out.database.scales['1x'].peak_rss_mb
    fs.rmSync(copy.dest, { recursive: true, force: true })
  }
}
clearInterval(guard)
console.log(JSON.stringify(out, null, 1))
