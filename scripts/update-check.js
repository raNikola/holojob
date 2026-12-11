/**
 * Dependency update check (Settings > System > Updates; owner brief 2026-12-09). Read-only and information only: it compares the
 * pinned version of each DIRECT dependency with the latest published one and shows the list. It never edits requirements, package.json,
 * lock files or the image; updating stays the owner's rebuild.
 *
 *   GET  /api/updates            -> the state (settings, last result, `checking`, `unseenNewer`)
 *   POST /api/updates/tick       -> the app calls it once on load; starts a background check only when an automatic one is due; answers at once
 *   POST /api/updates/check      -> a manual check, always allowed; answers when it is done (502 and the state unchanged when a fetch failed)
 *   PUT  /api/updates/settings   { enabled, intervalDays }  (days: whole number, 1 to 90, default 3)
 *   POST /api/updates/seen       -> the toast for the current result was shown (so it is not shown again)
 *
 * What is sent out: public package names to pypi.org and registry.npmjs.org, one GET each, with a generic User-Agent. Nothing from the
 * owner's data (.claude/rules/privacy-inventory.md).
 *
 * What counts as direct (an owner-visible choice, listed here and in docs/ARCHITECTURE.md): Python = the packages the code imports itself
 * (`PYTHON_DIRECT`, from requirements.txt) plus pytest and pytest-xdist (dev tools) and `jobdrop` from requirements-jobdrop.txt. Every other
 * pin in those two files is a transitive one (`curl-cffi` among them: it is pinned below 0.8 because JobDrop needs it). npm = every key of
 * package.json "dependencies", pinned at the version in package-lock.json; "devDependencies" are not checked.
 *
 * State, in data/config/update-check.json (600): settings; `lastAttemptAt` (the last check that started or finished, manual or automatic);
 * `lastAutoAttemptAt`; `result` ({ checkedAt, items }); `notifiedAt` (the `checkedAt` the toast was shown for). An automatic check is due when it
 * is on, `intervalDays` have passed since `lastAttemptAt` and a day since `lastAutoAttemptAt`. Both are written when it STARTS, so a failure
 * (or a crash) is not retried before the next interval, and `result` is replaced only by a check in which every package answered.
 * A manual check changes the stored state only when it succeeds, and then postpones the next automatic one.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'
import { readJsonObject } from './read-body.js'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DAY_MS = 24 * 60 * 60 * 1000
export const DEFAULT_INTERVAL_DAYS = 3
export const MIN_INTERVAL_DAYS = 1
export const MAX_INTERVAL_DAYS = 90
const FETCH_TIMEOUT_MS = 10_000
const CONCURRENCY = 6
const USER_AGENT = 'dependency-update-check'

export const PYTHON_DIRECT = [
  'python-jobspy', 'duckdb', 'pandas', 'numpy', 'requests', 'beautifulsoup4', 'playwright', 'jinja2', 'pypdf', 'python-docx', 'pytest', 'pytest-xdist',
]
export const JOBDROP_DIRECT = ['jobdrop']
export const NOTES = {
  jobdrop: 'Tested only on the pinned version. It runs in its own environment (.venv-jobdrop) because it needs curl-cffi<0.8.',
}

// --- version comparison ---------------------------------------------------------------------------------------------------

const PHASE_RANK = { dev: 0, a: 1, alpha: 1, b: 2, beta: 2, c: 3, rc: 3, pre: 3, preview: 3 }
const FINAL_RANK = 4
const POST_RANK = 5

/** `{ release, rank, num }`, or null for a version this does not understand (then it is never called newer). */
export function parseVersion(text) {
  const m = /^v?(\d+(?:\.\d+)*)(?:[-._]?(dev|alpha|beta|preview|rc|pre|a|b|c)[-._]?(\d*))?(?:[-._]?(?:post|rev|r)[-._]?(\d*))?(?:\+[\w.]+)?$/i.exec(String(text ?? '').trim())
  if (!m) return null
  const release = m[1].split('.').map(Number)
  while (release.length > 1 && release[release.length - 1] === 0) release.pop()
  if (m[4] !== undefined && !m[2]) return { release, rank: POST_RANK, num: Number(m[4] || 0) }
  if (m[2]) return { release, rank: PHASE_RANK[m[2].toLowerCase()], num: Number(m[3] || 0) }
  return { release, rank: FINAL_RANK, num: 0 }
}

/** -1, 0 or 1; null when either side cannot be read. */
export function compareVersions(a, b) {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return null
  for (let i = 0; i < Math.max(pa.release.length, pb.release.length); i += 1) {
    const x = pa.release[i] ?? 0
    const y = pb.release[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  if (pa.rank !== pb.rank) return pa.rank < pb.rank ? -1 : 1
  if (pa.num !== pb.num) return pa.num < pb.num ? -1 : 1
  return 0
}

/** True only when `latest` is strictly newer than `pinned`; an unreadable version is never newer. */
export const isNewer = (pinned, latest) => compareVersions(pinned, latest) === -1

/**
 * A newer version whose first number is higher (a "major" step, where a package may break the code): 2.3.1 -> 3.0.0. Under 1.0 the second number counts as the first, as
 * semver says of 0.x: 0.4.2 -> 0.5.0 is major, 0.4.2 -> 0.4.9 is not. False when either side cannot be read.
 */
export function isMajorNewer(pinned, latest) {
  if (!isNewer(pinned, latest)) return false
  const a = parseVersion(pinned).release
  const b = parseVersion(latest).release
  const lead = (release) => (release[0] === 0 && release.length > 1 ? [0, release[1]] : [release[0]])
  const [x, y] = [lead(a), lead(b)]
  return x.length === y.length ? x.some((n, i) => y[i] !== n) : true
}

// --- what is pinned -------------------------------------------------------------------------------------------------------

function pinnedFromRequirements(file, direct) {
  let text
  try { text = fs.readFileSync(file, 'utf-8') } catch { return [] }
  const wanted = new Set(direct)
  const items = []
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*==\s*([^\s#;]+)/.exec(line)
    if (m && wanted.has(m[1].toLowerCase())) items.push({ ecosystem: 'pypi', name: m[1].toLowerCase(), pinned: m[2], source: path.basename(file) })
  }
  return items
}

function pinnedFromNpm(root) {
  let pkg
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) } catch { return [] }
  let lock = {}
  try { lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf-8')).packages ?? {} } catch { /* the declared range is then the fallback */ }
  return Object.entries(pkg.dependencies ?? {}).map(([name, range]) => ({
    ecosystem: 'npm', name,
    pinned: lock[`node_modules/${name}`]?.version ?? String(range).replace(/^[\^~>=<\s]+/, ''),
    source: 'package.json',
  }))
}

/** Every direct dependency with its pinned version; a file that is missing in this install contributes nothing. */
export function listDirectDependencies(root) {
  return [
    ...pinnedFromRequirements(path.join(root, 'requirements.txt'), PYTHON_DIRECT),
    ...pinnedFromRequirements(path.join(root, 'requirements-jobdrop.txt'), JOBDROP_DIRECT),
    ...pinnedFromNpm(root),
  ]
}

// --- the registries -------------------------------------------------------------------------------------------------------

async function latestOf(dep, fetchImpl) {
  const url = dep.ecosystem === 'pypi'
    ? `https://pypi.org/pypi/${encodeURIComponent(dep.name)}/json`
    : `https://registry.npmjs.org/${encodeURIComponent(dep.name)}/latest`
  const res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`${dep.name}: the registry answered ${res.status}`)
  const body = await res.json()
  const version = dep.ecosystem === 'pypi' ? body?.info?.version : body?.version
  if (typeof version !== 'string' || !version) throw new Error(`${dep.name}: no version in the answer`)
  return version
}

/** One pass over all direct dependencies. Rejects when ANY fetch fails: a partial list would look like a complete one. */
export async function checkAll(root, fetchImpl) {
  const deps = listDirectDependencies(root)
  const items = new Array(deps.length)
  let next = 0
  const worker = async () => {
    while (next < deps.length) {
      const i = next++
      const latest = await latestOf(deps[i], fetchImpl)
      items[i] = { ...deps[i], latest, newer: isNewer(deps[i].pinned, latest), major: isMajorNewer(deps[i].pinned, latest) }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, deps.length) }, worker))
  return items
}

// --- the stored state -----------------------------------------------------------------------------------------------------

const stateFile = (root) => path.join(root, 'data', 'config', 'update-check.json')

function readState(root) {
  let doc = {}
  try { doc = JSON.parse(fs.readFileSync(stateFile(root), 'utf-8')) } catch { /* none yet, or unreadable: start from the defaults */ }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) doc = {}
  const days = Number.isInteger(doc.settings?.intervalDays) ? Math.min(MAX_INTERVAL_DAYS, Math.max(MIN_INTERVAL_DAYS, doc.settings.intervalDays)) : DEFAULT_INTERVAL_DAYS
  return {
    settings: { enabled: doc.settings?.enabled !== false, intervalDays: days },
    lastAttemptAt: typeof doc.lastAttemptAt === 'string' ? doc.lastAttemptAt : null,
    lastAutoAttemptAt: typeof doc.lastAutoAttemptAt === 'string' ? doc.lastAutoAttemptAt : null,
    result: Array.isArray(doc.result?.items) && typeof doc.result.checkedAt === 'string' ? doc.result : null,
    notifiedAt: typeof doc.notifiedAt === 'string' ? doc.notifiedAt : null,
  }
}

function writeState(root, state) {
  fs.mkdirSync(path.dirname(stateFile(root)), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(stateFile(root), `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
}

const ageMs = (iso, now) => (iso ? now.getTime() - Date.parse(iso) : Infinity)

/** An automatic check is due: on, `intervalDays` since the last attempt of any kind, and a day since the last automatic one. */
export function autoCheckDue(state, now) {
  if (!state.settings.enabled) return false
  return ageMs(state.lastAttemptAt, now) >= state.settings.intervalDays * DAY_MS && ageMs(state.lastAutoAttemptAt, now) >= DAY_MS
}

// --- one check at a time per root ------------------------------------------------------------------------------------------

const inflight = new Map()

/** What the screen shows. `unseenNewer` is true while the current result has newer packages and its toast has not been shown. */
export function describeState(root, now = new Date()) {
  const state = readState(root)
  const items = (state.result?.items ?? []).map((item) => (NOTES[item.name] && item.ecosystem === 'pypi' ? { ...item, note: NOTES[item.name] } : item))
  const newerCount = items.filter((i) => i.newer).length
  return {
    settings: state.settings,
    checkedAt: state.result?.checkedAt ?? null,
    items,
    newerCount,
    checking: inflight.has(root),
    unseenNewer: newerCount > 0 && state.notifiedAt !== state.result?.checkedAt,
    nextAutomaticAfter: state.settings.enabled && state.lastAttemptAt
      ? new Date(Math.max(Date.parse(state.lastAttemptAt) + state.settings.intervalDays * DAY_MS, state.lastAutoAttemptAt ? Date.parse(state.lastAutoAttemptAt) + DAY_MS : 0)).toISOString()
      : null,
    now: now.toISOString(),
  }
}

function startCheck(root, { fetchImpl, now, automatic }) {
  const started = now()
  if (automatic) { // written first: a failure or a crash is then not retried before the next interval
    const state = readState(root)
    writeState(root, { ...state, lastAttemptAt: started.toISOString(), lastAutoAttemptAt: started.toISOString() })
  }
  const run = checkAll(root, fetchImpl).then((items) => {
    const state = readState(root)
    const checkedAt = now().toISOString()
    writeState(root, { ...state, lastAttemptAt: checkedAt, result: { checkedAt, items } })
  }).finally(() => inflight.delete(root))
  inflight.set(root, run)
  return run
}

/** The app's on-load call: starts an automatic check in the background when one is due, and never waits for it. */
export function tick(root, { fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  if (!inflight.has(root) && autoCheckDue(readState(root), now())) {
    startCheck(root, { fetchImpl, now, automatic: true }).catch(() => { /* kept as the attempt; nothing else changes */ })
  }
  return describeState(root, now())
}

/** A manual check: always allowed. Resolves with the new state; rejects (the stored state unchanged) when any fetch failed. */
export async function checkNow(root, { fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  if (inflight.has(root)) await inflight.get(root).catch(() => {})
  else await startCheck(root, { fetchImpl, now, automatic: false })
  return describeState(root, now())
}

export function saveSettings(root, body) {
  const days = body?.intervalDays
  if (body?.enabled !== undefined && typeof body.enabled !== 'boolean') return { error: 'enabled must be true or false' }
  if (days !== undefined && (!Number.isInteger(days) || days < MIN_INTERVAL_DAYS || days > MAX_INTERVAL_DAYS)) {
    return { error: `The interval is a whole number of days, ${MIN_INTERVAL_DAYS} to ${MAX_INTERVAL_DAYS}` }
  }
  const state = readState(root)
  writeState(root, { ...state, settings: { enabled: body?.enabled ?? state.settings.enabled, intervalDays: days ?? state.settings.intervalDays } })
  return { ok: true }
}

export function markSeen(root) {
  const state = readState(root)
  if (state.result) writeState(root, { ...state, notifiedAt: state.result.checkedAt })
}

// --- the routes -----------------------------------------------------------------------------------------------------------

let deps = { root: APP_ROOT, fetchImpl: undefined, now: undefined }
/** Tests inject a temp root, a fake fetch and a clock; call with nothing to restore. */
export function setUpdateCheckDeps(next) {
  deps = { root: APP_ROOT, fetchImpl: undefined, now: undefined, ...(next ?? {}) }
}

const ROUTES = {
  '/api/updates': ['GET'],
  '/api/updates/tick': ['POST'],
  '/api/updates/check': ['POST'],
  '/api/updates/settings': ['PUT'],
  '/api/updates/seen': ['POST'],
}

function send(res, status, data) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

/** Returns true when it answered the request. */
export async function handleUpdateCheckRequest(req, res) {
  const url = req.url?.split('?')[0] ?? ''
  const allowed = ROUTES[url]
  if (!allowed) return false
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.join(', '))
    send(res, 405, { error: `Use ${allowed.join(' or ')}` })
    return true
  }
  const options = { fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now ?? (() => new Date()) }
  try {
    if (url === '/api/updates') send(res, 200, describeState(deps.root, options.now()))
    else if (url === '/api/updates/tick') send(res, 200, tick(deps.root, options))
    else if (url === '/api/updates/seen') { markSeen(deps.root); send(res, 200, describeState(deps.root, options.now())) }
    else if (url === '/api/updates/settings') {
      const result = saveSettings(deps.root, await readJsonObject(req, res, { limit: 1024 }))
      if (result.error) send(res, 400, result)
      else send(res, 200, describeState(deps.root, options.now()))
    } else {
      try {
        send(res, 200, await checkNow(deps.root, options))
      } catch (e) {
        send(res, 502, { error: `The check did not finish and nothing was changed. ${String(e.message).slice(0, 200)}`, ...describeState(deps.root, options.now()) })
      }
    }
  } catch (e) {
    send(res, 500, { error: String(e.message).slice(0, 200) })
  }
  return true
}
