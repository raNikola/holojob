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
 * Output: one JSON document on stdout.
 *
 *   podman run --rm --security-opt label=disable -v <worktree>:/work:ro -v /srv/holojob/data:/work/data:ro -w /work \
 *     docker.io/library/node:26-bookworm node --expose-gc scripts/measure-storage-baseline.js [--repeats 3] [--scales 1,2,5] [--min-avail-mb 6000]
 *
 * Safety: before each synthetic scale the script estimates the memory it needs from the measured 1x and stops (reporting the scale as not run) when MemAvailable
 * would fall under --min-avail-mb. A timer aborts the process cleanly if MemAvailable drops under the margin while running.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { handleJobsListRequest, clearListIndex } from './job-list.js'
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

const guard = setInterval(() => {
  if (availMb() < MIN_AVAIL_MB) {
    console.error(`ABORT: MemAvailable ${Math.round(availMb())} MB under the margin ${MIN_AVAIL_MB} MB`)
    process.exit(3)
  }
}, 500)

// the effective numbers the list route reads from Settings (read only; no defaults merged, so a missing key stays missing)
const settingsFile = path.join(ROOT, 'data/ai/settings.json')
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
  await handleJobsListRequest(req, res, '/api/jobs/list', { root: ROOT, python: PYTHON, spawnFn, ensureView: async () => {}, readSettings: async () => settings })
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

const out = { env: { node: process.version, cpus: 'see python script', totalMemMb: mb(Number(/MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf-8'))[1]) * 1024), availAtStartMb: Math.round(availMb()), minAvailMb: MIN_AVAIL_MB, repeats: REPEATS }, files: {}, readParse: {}, cold: {}, warm: {}, growth: {} }
const scoredFile = path.join(ROOT, 'data/jobs/scored_jobs.json')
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
    const c = spawn(PYTHON, [path.join(ROOT, 'python/job_discovery/all_ads.py'), '--root', ROOT], { stdio: ['ignore', 'pipe', 'ignore'] })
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
clearInterval(guard)
console.log(JSON.stringify(out, null, 1))
