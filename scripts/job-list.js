/**
 * The Jobs list on the server (docs/redesign/JOBS_LIST_SERVER_PLAN.md, P2).
 *
 *   GET /api/jobs/list?mode=active|all&offset=0[&filters=JSON][&recent=1][&sort=JSON][&today=MS][&revision=R][&ids=1]
 *       -> { ok, revision, mode, offset, limit, total, rows[], nextOffset|null, counts, meta }   one page of slim rows, in the list's order;
 *          `counts` is null from the second page on (offset above 0): the first page's counts stand
 *       -> { ok, changed: true, revision }                  when `revision` is given and the data moved since: the client says "list changed, refresh"
 *       -> { ok, revision, total, ids[], selectableIds[] }  with ids=1: every matching ad, for select-all across pages
 *   POST /api/jobs/list   { mode, offset, filters, recent, sort, today, revision, ids, extraRows }
 *       -> the same answers, plus `extra: { sent, notOnServer }`. `extraRows` is the browser's own rows the server's list does not hold, sent as an
 *          ALLOWLIST (src/modules/jobs/extraRows.js): added to the stored rows for this request only, never stored, never logged. A BRIDGE to be removed in P5.
 *          A field outside the allowlist, a bad id or a repeated id is a 400 that names the place; a body over the limit is a 413 that says so.
 *   POST /api/jobs/list { ..., countsOnly: true }        -> { ok, revision, mode, total, counts }: the numbers with no rows (the Dashboard's cards, the AI context's totals)
 *   POST /api/jobs/list/rows { jobIds: [...] }          -> { ok, revision, meta, rows[], missing[] }: the scored rows of these ads (with the text, without the facts), and the ids the scored list does not hold
 *       (the browser brings the rows it HOLDS up to date with the last scoring without loading the whole list)
 *   POST /api/jobs/list/context {}                      -> { ok, revision, topJobs[], skillGap[] }: what the AI context reads of the whole list (the ten best-scored open
 *       ads in full, and the missing skills of the hundred best-scored), worked out where the whole list is
 *   GET /api/jobs/list/ad?jobId=ID
 *       -> { ok, revision, row }                            the full row (description, facts) of one scored ad, opened from the list
 *
 * The rules are not here. They are `queryJobList` and the modules under it in src/modules/jobs, the same files the Jobs screen runs: this file only
 * builds the input from the server's files, checks the request and slims the rows. Nothing is written by any route here (the one thing that can write is
 * the check every job route makes first, `ensureViewCurrent`, which rebuilds a view that is behind the ledger).
 *
 * Page size and Active period: the Settings fields `jobsPageSize` and `activeWindowDays` (the AI budget settings file, read through the gate), never a number here and
 * never a request parameter. The period decides which ads the latest search did not return stay in Active; each answer says which period it used.
 * Offset and limit with a revision check, not a cursor (owner decision 2026-11-24): the revision names the files the list was made from, so a page of a list
 * that has since changed is refused instead of showing a row twice or skipping one.
 *
 * The index (the stored rows, the route's rows, the statuses, the applications) is held in memory and rebuilt when the revision changes. The revision is
 * the size and modification time of the files, so asking for it reads nothing.
 */

import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAiUsage } from './ai-gate.js'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { readAll } from './job-all-read.js'
import { loadState, stateStamp } from './job-state-store.js'
import { ownerStamp } from './ad-owner-store.js'
import { candidateStamps } from './candidate-store.js'
import { jobsFileExists, masterStamp, readJobsFile } from './master-store.js'
import { mutesFile, readMutedKeys } from './company-mutes.js'
import { BodyTooLargeError, MAX_JSON_BODY_BYTES, readJsonBody } from './read-body.js'
import { ViewUnrecoverable, ensureViewCurrent, viewUnrecoverableAnswer } from './view-guard.js'
import { overlayTracking } from '../src/modules/applications/trackingView.js'
import { validWindowDays } from '../src/modules/jobs/allAds.js'
import { validMinFitScore } from '../src/modules/jobs/fitTier.js'
import { rankingConfigOf } from '../src/modules/jobs/rankingLayer.js'
import { withServerState } from '../src/modules/jobs/jobStateClient.js'
import { ExtraRowsError, applyExtraRows, checkExtraRows } from '../src/modules/jobs/extraRows.js'
import { LIST_MODES, clearListBases, queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { FILTER_TYPES, filterValueOk } from '../src/modules/jobs/listFilters.js'
import { importJobsFromFile, slimJob } from '../src/modules/jobs/jobStorage.js'
import { isActionable } from '../src/modules/jobs/jobHistory.js'
import { normalizeTerms, onListJobs } from '../src/modules/jobs/jobFilters.js'
import { forgetClearRemoteText } from '../src/modules/jobs/workAuthorization.js'
import { readScoredTextMatchesSplit, readScoredTexts, readSlimScored } from './db/scored-slim.js'
import { SORT_COLUMNS } from '../src/modules/jobs/jobTableModel.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const LIST_ROUTE = '/api/jobs/list'
export const AD_ROUTE = '/api/jobs/list/ad'
export const ROWS_ROUTE = '/api/jobs/list/rows'
export const CONTEXT_ROUTE = '/api/jobs/list/context'
const REVISIONS_ROUTE = '/api/jobs/revisions' // GET { ok, revisions: { list, state, applications, owner } }: one name per domain, read from stamps (no data file is read)
const CONTEXT_TOP_JOBS = 10 // the AI context's own sizes (aiContextBuilder.js), not a list's page size
const CONTEXT_SKILL_GAP_JOBS = 100
const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_FILTERS_CHARS = 4000

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function send(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

// --- the request ---------------------------------------------------------------------------------------------------------------------------------

function filtersFrom(text) {
  if (text === null) return {}
  if (text.length > MAX_FILTERS_CHARS) throw new HttpError(400, 'filters is too long')
  let filters
  try { filters = JSON.parse(text) } catch { throw new HttpError(400, 'filters is not JSON') }
  return checkFilters(filters)
}

function checkFilters(filters) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) throw new HttpError(400, 'filters must be an object')
  for (const [key, value] of Object.entries(filters)) {
    const kind = FILTER_TYPES[key]
    if (!Object.hasOwn(FILTER_TYPES, key) || !filterValueOk(kind, value)) throw new HttpError(400, kind === undefined ? `unknown filter: ${key}` : `filter ${key} has the wrong type`)
  }
  return filters
}

function sortFrom(text) {
  if (text === null) return null
  let sort
  try { sort = JSON.parse(text) } catch { throw new HttpError(400, 'sort is not JSON') }
  return checkSort(sort)
}

function checkSort(sort) {
  if (!sort || typeof sort !== 'object' || !Object.hasOwn(SORT_COLUMNS, sort.key) || (sort.dir !== 'asc' && sort.dir !== 'desc')) {
    throw new HttpError(400, 'sort must be { key, dir } with a known column and dir asc or desc')
  }
  return { key: sort.key, dir: sort.dir }
}

const wholeNumber = (text, name) => {
  if (!/^\d{1,15}$/.test(text)) throw new HttpError(400, `${name} must be a whole number, 0 or more`)
  return Number(text)
}

/** Test oracle only: with `off` the list is built from the whole scored document, which the slim index must answer the same as. */
export const slimIndex = { off: false }

/** The checked parameters of a list request. */
export function parseListRequest(params) {
  if (params.has('limit')) throw new HttpError(400, 'limit is not a parameter: the page size is the Settings field jobsPageSize')
  if (params.has('activeWindowDays')) throw new HttpError(400, 'activeWindowDays is not a parameter: the Active period is the Settings field activeWindowDays')
  if (params.has('minFitScore')) throw new HttpError(400, 'minFitScore is not a parameter: the recommended line is the Settings field minFitScore')
  const mode = params.get('mode')
  if (!LIST_MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${LIST_MODES.join(', ')}`)
  const sort = sortFrom(params.get('sort'))
  const today = params.has('today') ? wholeNumber(params.get('today'), 'today') : null
  if ((sort?.key === 'deadline' || sort?.key === 'date') && today === null) throw new HttpError(400, `today is required to sort by ${sort.key}: it is the browser's day, not the server's`)
  const flag = (name) => ['1', 'true'].includes(params.get(name) ?? '')
  return {
    mode, sort, today,
    offset: params.has('offset') ? wholeNumber(params.get('offset'), 'offset') : 0,
    filters: filtersFrom(params.get('filters')),
    recent: flag('recent'),
    ids: flag('ids'),
    revision: params.get('revision'),
  }
}

/** The checked parameters of a POST body: the same as `parseListRequest`, from JSON values, plus the browser's own rows. */
export function parseListBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'the request body must be an object')
  if (Object.hasOwn(body, 'limit')) throw new HttpError(400, 'limit is not a parameter: the page size is the Settings field jobsPageSize')
  if (Object.hasOwn(body, 'activeWindowDays')) throw new HttpError(400, 'activeWindowDays is not a parameter: the Active period is the Settings field activeWindowDays')
  if (Object.hasOwn(body, 'minFitScore')) throw new HttpError(400, 'minFitScore is not a parameter: the recommended line is the Settings field minFitScore')
  if (!LIST_MODES.includes(body.mode)) throw new HttpError(400, `mode must be one of ${LIST_MODES.join(', ')}`)
  const whole = (value, name) => {
    if (!Number.isInteger(value) || value < 0) throw new HttpError(400, `${name} must be a whole number, 0 or more`)
    return value
  }
  const sort = body.sort === undefined || body.sort === null ? null : checkSort(body.sort)
  const today = body.today === undefined || body.today === null ? null : whole(body.today, 'today')
  if ((sort?.key === 'deadline' || sort?.key === 'date') && today === null) throw new HttpError(400, `today is required to sort by ${sort.key}: it is the browser's day, not the server's`)
  for (const name of ['recent', 'ids', 'countsOnly']) if (body[name] !== undefined && typeof body[name] !== 'boolean') throw new HttpError(400, `${name} must be true or false`)
  if (body.revision !== undefined && body.revision !== null && typeof body.revision !== 'string') throw new HttpError(400, 'revision must be a string')
  let extraRows
  try { extraRows = checkExtraRows(body.extraRows) } catch (error) {
    if (error instanceof ExtraRowsError) throw new HttpError(400, error.message)
    throw error
  }
  return {
    mode: body.mode, sort, today, offset: body.offset === undefined ? 0 : whole(body.offset, 'offset'),
    filters: body.filters === undefined || body.filters === null ? {} : checkFilters(body.filters),
    recent: body.recent === true, ids: body.ids === true, countsOnly: body.countsOnly === true, revision: body.revision ?? null, extraRows,
  }
}

// --- the index -----------------------------------------------------------------------------------------------------------------------------------

/**
 * The files the list is made from, in two groups; a change to any of them is a new revision. HEAVY: the ad files and Settings, from which the slow reads are made (the Python read
 * of all ads, the scored file); `data/ai/settings.json` is here because the page size and the Active period are Settings and the Python read takes the repost window from it.
 * LIGHT: the owner's own state (statuses and Keep, the application store and its settings, the mutes), read again in Node in milliseconds.
 */
function heavyFiles(root) {
  const jobs = (name) => path.join(root, 'data/jobs', name)
  return [jobs('scored_jobs.json'), jobs('job_history.json'), jobs('discovered_jobs.json'), jobs('filtered_ads.json'), path.join(root, 'data/ai/settings.json')]
}
function lightFiles(root) {
  return [mutesFile(root)] // the tracker's change shows in masterStamps below // the owner's statuses are named by stateStamp (file or table)
}

/** A name for these files as they stand now. Reads no file: only the size and the modification time of each. */
function nameOf(files, extras = []) {
  const hash = crypto.createHash('sha1')
  for (const extra of extras) hash.update(`${extra};`)
  for (const file of files) {
    let part = 'absent'
    try {
      const stat = fs.statSync(file)
      part = `${stat.size}:${stat.mtimeMs}`
    } catch { /* a file that is not there yet is part of the name */ }
    hash.update(`${path.basename(file)}=${part};`)
  }
  return hash.digest('hex').slice(0, 20)
}

const masterStamps = (root) => [`filtered_ads=${masterStamp(root, 'filtered_ads')}`, `job_history=${masterStamp(root, 'job_history')}`, `scored_jobs=${masterStamp(root, 'scored_jobs')}`, `manual_jobs=${masterStamp(root, 'manual_jobs')}`, `applications=${masterStamp(root, 'applications')}`, `application_settings=${masterStamp(root, 'application_settings')}`] // a master store's file is frozen: its revision names the change

/** A name for the data as it stands now (all the files). */
export const revisionOf = (root) => nameOf([...heavyFiles(root), ...lightFiles(root)], [`state=${stateStamp(root)}`, ...masterStamps(root)])

/**
 * One revision per domain (owner brief 2026-12-16), so a change in one domain refreshes that domain and nothing else: `list` (the ads, Settings, the mutes), `state` (statuses
 * and Keep), `applications` (the tracker and its settings), `owner` (the owner's per-ad data: notes, links, outreach, AI answers), `profile` and `intelligence` (the candidate documents, scripts/candidate-store.js). A note changes `owner` and no other name.
 */
export function domainRevisions(root) {
  const stamps = (names) => names.map((n) => `${n}=${masterStamp(root, n)}`)
  return {
    list: nameOf([...heavyFiles(root), mutesFile(root)], stamps(['filtered_ads', 'job_history', 'scored_jobs', 'manual_jobs'])),
    state: nameOf([], [`state=${stateStamp(root)}`]),
    applications: nameOf([], stamps(['applications', 'application_settings'])),
    owner: ownerStamp(root),
    ...candidateStamps(root), // profile, intelligence: each moves with its own writes only
  }
}

/** The same for the slow reads alone: unchanged when only the owner's own state moved (a Save, Keep or Dismiss), so those reads are not made again. */
const heavyRevisionOf = (root) => nameOf(heavyFiles(root), masterStamps(root))

function readScored(root) {
  const file = path.join(root, 'data/jobs/scored_jobs.json')
  if (!jobsFileExists(file)) return { meta: null, jobs: [] }
  let scored
  try { scored = readJobsFile(file) } catch (e) { throw new HttpError(500, `scored_jobs.json is unreadable: ${e.message}`) }
  if (!scored || !Array.isArray(scored.jobs)) throw new HttpError(500, 'scored_jobs.json holds no job list')
  return scored
}

/**
 * The rows the browser would store after an import of the scored file. With no browser state every row is imported on its own, so a row object seen before keeps its imported
 * copy and only the new or changed rows go through the import (the slim read hands out the same object for a row that did not change).
 */
const importedRows = new WeakMap()
function importScored(scored) {
  const fresh = scored.jobs.filter((row) => !importedRows.has(row))
  if (fresh.length) {
    const made = importJobsFromFile({ meta: scored.meta, jobs: fresh }, null).jobs
    fresh.forEach((row, i) => importedRows.set(row, made[i]))
  }
  return scored.jobs.map((row) => importedRows.get(row))
}

async function buildIndex({ root, python, spawnFn, revision, previous = null }) {
  const heavy = heavyRevisionOf(root)
  // A Save, Keep or Dismiss changes only the owner's own state: the slow reads of the last index are still the ad data of now, so they are kept. The Python read alone took
  // about 9 s on the real data (measured 2026-12-11) and every click waited for it, because a state write made a new revision.
  let held = previous && previous.heavy === heavy ? previous : null
  if (!held) {
    const answer = JSON.parse(await readAll({ root, python, spawnFn }))
    if (answer?.ok !== true || !Array.isArray(answer.rows)) throw new HttpError(500, 'the list of all ads could not be read')
    const slim = slimIndex.off ? null : readSlimScored(path.join(root, 'data')) // the scored rows without the ad text, or null: then the whole document
    const scored = slim ?? readScored(root)
    held = {
      slim: slim !== null,
      // The rows the browser would store after an import of the scored file; the server holds no `offList` row (plan P5, orphans).
      stored: importScored(scored),
      server: answer.rows,
      meta: answer.meta ?? null,
      scoredMeta: scored.meta ?? null,
    }
  }
  return {
    revision,
    root,
    heavy,
    slim: held.slim,
    stored: held.stored,
    server: held.server,
    meta: held.meta,
    scoredMeta: held.scoredMeta,
    jobStateDoc: loadState(root).doc,
    mutedKeys: readMutedKeys(root), // the muted companies: hidden from Active unless protected (company-mutes.js)
    applications: { status: 'ready', store: loadStore(root), settings: loadApplicationSettings(root) },
  }
}

const caches = new Map() // root -> { revision, index, building }

async function indexFor(options) {
  const { root, ensureView, python } = options
  await ensureView({ root, python })
  const revision = revisionOf(root)
  const slot = caches.get(root) ?? {}
  if (slot.index?.revision === revision) return slot.index
  if (slot.building?.revision === revision) return slot.building.promise
  const promise = buildIndex({ ...options, revision, previous: slot.index ?? null }).then((index) => {
    forgetClearRemoteText() // the ad texts of the old index are not kept alive by the memo beside the new ones
    clearListBases() // nor the old index's rows by the work kept over them
    caches.set(root, { index })
    return index
  }, (error) => {
    caches.set(root, { index: slot.index })
    throw error
  })
  caches.set(root, { index: slot.index, building: { revision, promise } })
  return promise
}

/** For the tests: forget what is held in memory. */
export function clearListIndex() {
  caches.clear()
  clearListBases()
}

/**
 * The Recommended view as the list itself works it out (`queryJobList`), as rows: { settings, rows: the window plus the Saved and Keep ads, active: every Active row or
 * null when not asked for }. `null` when the list cannot be read. For the figures that count the window (Source performance, scripts/audit-top-list.js).
 */
export async function recommendedListRows({
  root = ROOT, python = path.join(root, '.venv/bin/python'), spawnFn = spawn, ensureView = ensureViewCurrent, readSettings = null, now = Date.now, withActive = false,
} = {}) {
  try {
    const settings = readSettings ? await readSettings() : await gateSettings()
    const index = await indexFor({ root, python, spawnFn, ensureView })
    const view = (fitView) => queryJobList({
      stored: index.stored, server: index.server, applications: index.applications, jobStateDoc: index.jobStateDoc, mutedKeys: index.mutedKeys ?? null,
      reference: now(), mode: 'active', filters: { fitView }, recent: false, sort: null, offset: 0, limit: 100000, withIds: false, withCounts: false,
      activeWindowDays: windowDaysOf(settings), minFitScore: minFitScoreOf(settings), ranking: rankingConfigOf(settings),
    }).rows
    return { settings, rows: view('recommended'), active: withActive ? view('all') : null }
  } catch {
    return null
  }
}

/**
 * The ids in the Recommended window right now, by the list's own code (owner brief 2026-12-14, Source performance "In the Recommended window"): the window the route holds
 * (`windowFor`), without the Saved and Keep ads, which are always shown and take no place. `null` when the list cannot be read: a caller says so and counts nothing.
 */
export async function recommendedWindowMembers(options = {}) {
  const found = await recommendedListRows(options)
  return found && found.rows.filter((row) => row.protectedAd !== true).map((row) => row.jobId)
}

/**
 * The numbers of one Jobs filter, for a notification: { ids, total, waiting }, or null when the list cannot be read. The same index, the same request check and the
 * same `listAnswer` as the route, so the ids are the ones the screen would show for this mode and these filters (the browser's own hand-entered rows apart: the
 * server holds no copy of them). `waiting` is the list's own "Not matched yet" figure over the filtered Active rows; History has none.
 */
export async function listMatches(query, {
  root = ROOT, python = path.join(root, '.venv/bin/python'), spawnFn = spawn, ensureView = ensureViewCurrent, readSettings = null, now = Date.now,
} = {}) {
  try {
    const request = parseListBody({ mode: query.mode, filters: query.filters, recent: query.recent, ids: true })
    const settings = readSettings ? await readSettings() : await gateSettings()
    const index = await indexFor({ root, python, spawnFn, ensureView })
    const answer = (wanted) => listAnswer(index, wanted, 1, now(), windowDaysOf(settings), minFitScoreOf(settings), rankingConfigOf(settings))
    const listed = await answer(request)
    const counted = request.mode === 'active' ? await answer({ ...request, ids: false, countsOnly: true }) : null
    return { ids: listed.ids, total: listed.total, waiting: counted?.counts?.figures?.filtered?.notMatched ?? null }
  } catch {
    return null
  }
}

/** The page size, from Settings through the gate. Refuses to guess when it is not a whole number of ads. */
const gateSettings = async () => (await readAiUsage())?.settings

function pageSizeOf(settings) {
  const size = settings?.jobsPageSize
  if (!Number.isInteger(size) || size < 1) throw new HttpError(500, 'The Settings field jobsPageSize is not a whole number of ads, so the list has no page size.')
  return size
}

/** The Active period, from Settings. Refuses to guess when it is not a whole number of days (1 to 365). */
function windowDaysOf(settings) {
  const days = validWindowDays(settings?.activeWindowDays)
  if (days === null) throw new HttpError(500, 'The Settings field activeWindowDays is not a whole number of days from 1 to 365, so the Active list has no period.')
  return days
}

/** The recommended line, from Settings; null when it is not a whole number 0..100 (the list then shows every ad and says the view was not applied). */
const minFitScoreOf = (settings) => validMinFitScore(settings?.minFitScore)

/** The body of a POST. Over the limit it answers 413 itself, in words, and returns null: a list that would be cut short is never made. */
async function readBody(req, res) {
  try {
    return await readJsonBody(req, res, {
      limit: MAX_JSON_BODY_BYTES,
      tooLarge: {
        ok: false,
        limitBytes: MAX_JSON_BODY_BYTES,
        error: `The browser's own ads are too many to send with one list request (the limit is ${MAX_JSON_BODY_BYTES} bytes). Nothing was cut: no list was made.`,
      },
    })
  } catch (error) {
    if (error instanceof BodyTooLargeError) return null
    if (error instanceof SyntaxError) throw new HttpError(400, 'the request body is not JSON')
    throw error
  }
}

// --- the routes ----------------------------------------------------------------------------------------------------------------------------------

/** The answer to a checked request over an index (the route, and the screen tests' stand-in server, use this one function). */
/** A row as the browser gets it: without the slim index's own hint, and (slim index only) with the ad text read for the ads that need it. */
function outRow(index, row, texts = null) {
  if (!index.slim) return row
  const rest = { ...row }
  delete rest._clearRemote
  const text = texts?.get(row.jobId)
  return text === undefined ? rest : { ...rest, description: text }
}
const textsOf = (index, ids) => (index.slim ? readScoredTexts(dataDirOf(index.root), ids) : null)
const dataDirOf = (root) => path.join(root, 'data')
async function matchedTerms(index, terms) {
  const kept = (index.termMatches ??= new Map())
  const missing = terms.filter((term) => !kept.has(term))
  if (missing.length) for (const [term, ids] of await readScoredTextMatchesSplit(dataDirOf(index.root), missing)) kept.set(term, ids)
  const byId = new Map()
  for (const term of terms) for (const id of kept.get(term)) byId.set(id, byId.has(id) ? `${byId.get(id)} ${term}` : term)
  return byId
}
const searchTermsOf = (request) => normalizeTerms(request.filters?.searchText).map((term) => term.toLowerCase())
const wantsText = (request) => { const term = request.filters?.searchText; return Array.isArray(term) ? term.length > 0 : Boolean(term) } // the Search filter, a list of terms or an older client's one string

/**
 * The time the list is worked out at: the request time cut to the minute (stage 4b, own proposal, owner may veto). Nothing on the list changes inside a minute that matters (ages and
 * the Active period count days, a deadline passes at a date), and a fixed reference lets the filter-independent part of the list be kept between clicks (`jobListQuery.js`).
 */
export const listReference = (now) => Math.floor(Number(now) / 60000) * 60000

export async function listAnswer(index, request, limit, now, activeWindowDays, minFitScore = null, ranking = null) {
  const held = new Set(index.stored.map((row) => row.jobId))
  // The slim index holds no ad text: the Search filter reads it. A search whose terms hold no white space needs only the texts that hold a term (read from the database, laid over the
  // rows for the filter alone: the kept base never holds a text); any other search reads every text for this request, as before.
  const terms = wantsText(request) ? searchTermsOf(request) : []
  const narrow = index.slim && terms.length > 0 && terms.every((term) => !/\s/.test(term))
  // For a term with no white space the ad text matters to Search only as "holds the term": the row carries the matched terms in place of its text (the filter reads the same answer),
  // and the matches of a term are kept for the index (the texts do not change inside one index).
  const descriptions = narrow ? await matchedTerms(index, terms) : null
  const texts = index.slim && wantsText(request) && !narrow ? textsOf(index, null) : null
  const stored = texts ? index.stored.map((row) => (texts.has(row.jobId) ? { ...row, description: texts.get(row.jobId) } : row)) : index.stored
  const result = queryJobList({
    stored: applyExtraRows(stored, request.extraRows), descriptions, server: index.server, applications: index.applications, jobStateDoc: index.jobStateDoc, mutedKeys: index.mutedKeys ?? null,
    reference: listReference(now), mode: request.mode, filters: request.filters, recent: request.recent, sort: request.sort,
    offset: request.ids || request.countsOnly ? 0 : request.offset, limit: request.ids || request.countsOnly ? 1 : limit, today: request.today ?? undefined, withIds: request.ids,
    withCounts: request.ids || request.countsOnly || request.offset === 0, // a "Show more" page (offset above 0) is rows only: the first page's counts stand
    activeWindowDays,
    minFitScore, ranking,
  })
  const fitView = result.fitView
  const extra = request.extraRows.length ? { extra: { sent: request.extraRows.length, notOnServer: request.extraRows.filter((row) => !held.has(row.jobId)).length } } : {}
  if (request.countsOnly) return { ok: true, revision: index.revision, mode: request.mode, total: result.total, counts: result.counts, activeWindowDays, fitView, ...extra }
  if (request.ids) return { ok: true, revision: index.revision, mode: request.mode, total: result.total, ids: result.ids, selectableIds: result.selectableIds, keys: result.keys, activeWindowDays, fitView, ...extra }
  const next = request.offset + result.rows.length
  return {
    ok: true, revision: index.revision, mode: request.mode, offset: request.offset, limit, activeWindowDays, fitView, total: result.total,
    rows: result.rows.map((row) => outRow(index, slimJob(row))), nextOffset: next < result.total ? next : null, counts: result.counts, meta: index.meta, ...extra,
  }
}

function adAnswer(index, jobId) {
  if (!JOB_ID.test(jobId ?? '')) throw new HttpError(400, 'jobId is not valid')
  const stored = index.stored.find((row) => row.jobId === jobId)
  if (!stored) throw new HttpError(404, 'This ad has no scored row. Its text is in the job history: GET /api/jobs/history/<jobId>.')
  const [row] = overlayTracking(withServerState([outRow(index, stored, textsOf(index, [jobId]))], index.jobStateDoc), index.applications.store, index.applications.settings)
  return { ok: true, revision: index.revision, row }
}

/**
 * @returns {Promise<boolean>} true when the request was for these routes. `python`, `spawnFn`, `ensureView`, `readPageSize`, `now` and `demoMode` are
 * for the tests and the server wiring.
 */
/** The scored rows of the named ads, slim, and the ids the scored list does not hold. */
function rowsAnswer(index, jobIds) {
  if (!Array.isArray(jobIds) || jobIds.some((id) => typeof id !== 'string' || !JOB_ID.test(id))) throw new HttpError(400, 'jobIds must be a list of ad ids')
  if (new Set(jobIds).size !== jobIds.length) throw new HttpError(400, 'jobIds repeats an id')
  const byId = new Map(index.stored.map((row) => [row.jobId, row]))
  // The ad's text stays (a stored row of a kept or off-list ad has no other copy but the ledger's); the facts and the engine's answer, which are large, do not.
  const texts = textsOf(index, jobIds.filter((id) => byId.has(id)))
  const forStorage = (stored) => {
    const rest = { ...outRow(index, stored, texts) }
    delete rest.llmFacts
    delete rest.engineShadow
    delete rest.requirementMarks
    return rest
  }
  return {
    ok: true, revision: index.revision, meta: index.scoredMeta ?? null,
    rows: jobIds.filter((id) => byId.has(id)).map((id) => forStorage(byId.get(id))),
    missing: jobIds.filter((id) => !byId.has(id)),
  }
}

/** What the AI context reads of the whole list (aiContextBuilder.js): the best-scored open ads in full, and the best-scored ads' missing skills. */
function contextAnswer(index) {
  const scored = onListJobs(index.stored).filter((job) => typeof job.matchScore === 'number')
  const best = [...scored].sort((a, b) => b.matchScore - a.matchScore)
  return {
    ok: true, revision: index.revision,
    topJobs: ((jobs) => { const texts = textsOf(index, jobs.map((job) => job.jobId)); return jobs.map((job) => outRow(index, job, texts)) })(best.filter((job) => isActionable(job)).slice(0, CONTEXT_TOP_JOBS)),
    skillGap: best.slice(0, CONTEXT_SKILL_GAP_JOBS).map((job) => ({ jobId: job.jobId, matchScore: job.matchScore, missingSkills: job.missingSkills ?? [] })),
  }
}

export async function handleJobsListRequest(req, res, url, {
  root = ROOT, python = path.join(root, '.venv/bin/python'), spawnFn = spawn, ensureView = ensureViewCurrent, readPageSize = null, readWindowDays = null, readMinFitScore = null, readSettings = null,
  now = Date.now, demoMode = () => false,
} = {}) {
  if (![LIST_ROUTE, AD_ROUTE, ROWS_ROUTE, CONTEXT_ROUTE, REVISIONS_ROUTE].includes(url)) return false
  const allowed = url === LIST_ROUTE ? ['GET', 'POST'] : url === ROWS_ROUTE || url === CONTEXT_ROUTE ? ['POST'] : ['GET']
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.join(', '))
    send(res, 405, { error: 'Method not allowed' })
    return true
  }
  try {
    if (demoMode()) throw new HttpError(404, 'The server list is not available in demo mode.')
    if (url === REVISIONS_ROUTE) {
      send(res, 200, { ok: true, revisions: domainRevisions(root) })
      return true
    }
    if (url === ROWS_ROUTE || url === CONTEXT_ROUTE) {
      const body = await readBody(req, res)
      if (body === null) return true // over the limit: already answered with a 413 in words
      const index = await indexFor({ root, python, spawnFn, ensureView })
      send(res, 200, url === ROWS_ROUTE ? rowsAnswer(index, body?.jobIds) : contextAnswer(index))
      return true
    }
    const params = new URL(req.url, 'http://local').searchParams
    if (url === AD_ROUTE) {
      send(res, 200, adAnswer(await indexFor({ root, python, spawnFn, ensureView }), params.get('jobId')))
      return true
    }
    let request
    if (req.method === 'POST') {
      const body = await readBody(req, res)
      if (body === null) return true // over the limit: already answered with a 413 in words
      request = parseListBody(body)
    } else {
      request = { ...parseListRequest(params), extraRows: [] }
    }
    // The gate's settings are read once for a request: the page size and the Active period are Settings, and the tests give either by hand.
    let gate = null
    const settings = async () => { gate ??= readSettings ? await readSettings() : await gateSettings(); return gate }
    const limit = request.ids || request.countsOnly ? null : readPageSize ? await readPageSize() : pageSizeOf(await settings())
    const windowDays = readWindowDays ? await readWindowDays() : windowDaysOf(await settings())
    // The recommended line is a view, not the list: when Settings cannot be read it is null, and the answer says the view was not applied.
    const minFitScore = readMinFitScore ? await readMinFitScore() : await settings().then(minFitScoreOf, () => null)
    // The ranking layer's settings (weights, closed exclusion, percentile): all off when Settings cannot be read, so the list is then the plain one.
    const ranking = await settings().then(rankingConfigOf, () => null)
    const index = await indexFor({ root, python, spawnFn, ensureView })
    if (request.revision !== null && request.revision !== index.revision) {
      send(res, 200, { ok: true, changed: true, revision: index.revision })
      return true
    }
    send(res, 200, await listAnswer(index, request, limit, now(), windowDays, minFitScore, ranking))
  } catch (error) {
    if (error instanceof ViewUnrecoverable) send(res, 503, viewUnrecoverableAnswer(error))
    else if (error instanceof HttpError) send(res, error.status, { ok: false, error: error.message })
    else send(res, typeof error?.status === 'number' ? error.status : 500, { ok: false, error: error.message })
  }
  return true
}
